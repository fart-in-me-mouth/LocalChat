import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { HttpBody, HttpClient, HttpRouter, HttpServer } from "effect/http";
import { vi } from "vite-plus/test";

import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerHttp from "../../../http.ts";
import * as McpHttpServer from "../../../mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../../mcp/McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../../mcp/McpToolAccess.testkit.ts";
import * as ToolFailures from "../../../mcp/ToolFailures.ts";
import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import {
  GITHUB_PAT_SECRET_NAME,
  GITHUB_PLUGIN_ID,
  resolveGitHubToken,
  saveGitHubPluginRow,
} from "./client.ts";
import { makeGitHubMcpLayer } from "./handlers.ts";
import { makeGitHubHttpLayer } from "./http.ts";

const mode = vi.hoisted(() => ({ desktop: true, vault: false }));
vi.mock("@t3tools/provider-core/server/localChatMode", () => ({
  get localChatDesktop() {
    return mode.desktop;
  },
  get localChatVault() {
    return mode.vault;
  },
  localChatSmoke: false,
}));

const scopeFor = (threadId: string): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment-local"),
  requestNamespace: `session-${threadId}`,
  thread: {
    threadId: ThreadId.make(threadId),
    providerSessionId: `session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  audience: "lc",
  capabilities: new Set(["localchat"] as const),
  issuedAt: 1,
});

const tokens: Record<string, McpInvocationContext.McpThreadInvocationScope> = {
  "lc-normal": scopeFor("thread-normal"),
  "lc-isolated": scopeFor("thread-isolated"),
};

const makeHarness = (
  mockFetch: typeof globalThis.fetch,
  readGhToken: () => Effect.Effect<string>,
) => {
  const database = Layer.effectDiscard(
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES('thread-normal','general','Normal Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES('thread-isolated','proj-iso','Isolated Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
      yield* sql`INSERT INTO lc_projects(id,isolated) VALUES('proj-iso',1)`;
    }),
  ).pipe(Layer.provideMerge(Db.layer({ filename: ":memory:" })));

  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "lc-github-test-" }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const secretsLayer = LocalChatSecrets.layerTest("a1".repeat(32)).pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(configLayer),
  );

  const authMock = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    authenticateHttpRequest: () =>
      Effect.succeed({
        sessionId: "sess-1" as never,
        subject: "owner",
        role: "owner",
        scopes: ["settings:write", "orchestration:read", "orchestration:operate"],
      } as never),
  });

  const deps = { fetchFn: mockFetch, readGhToken };
  const routerLayer = Layer.mergeAll(
    makeGitHubHttpLayer(deps),
    McpHttpServer.layerLocalChat(makeGitHubMcpLayer(deps).pipe(Layer.provide(ToolFailures.layer))),
  ).pipe(
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(
      Layer.mock(McpSessionRegistry.McpSessionRegistry)({
        resolve: (token) => Effect.succeed(tokens[token]),
      }),
    ),
    Layer.provide(ServerHttp.layerBrowserApiCors),
    Layer.provide(configLayer),
  );

  const shared = Layer.mergeAll(
    LocalChatConfirm.layer,
    McpToolAccessTestkit.liveThreadsLayer,
    secretsLayer,
    authMock,
  ).pipe(
    Layer.provideMerge(LocalChatEvents.layer),
    Layer.provideMerge(database),
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeHttpServer.layerTest),
  );

  const serve = HttpRouter.serve(routerLayer, { disableListenLog: true, disableLogger: true }).pipe(
    Layer.build,
  );

  return { shared, serve };
};

const callMcpTool = (token: string, name: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.post("/mcp/lc", {
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-method": "tools/call",
        "mcp-name": name,
        "mcp-protocol-version": "2026-07-28",
        authorization: `Bearer ${token}`,
      },
      body: HttpBody.text(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name,
            arguments: args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "gh-test", version: "1.0.0" },
            },
          },
        }),
        "application/json",
      ),
    });
    const body = (yield* response.json) as {
      result: {
        structuredContent?: Record<string, unknown>;
        isError?: boolean;
        content?: Array<{ text?: string }>;
      };
    };
    return body.result;
  });

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

const awaitNextPendingConfirm = (events: LocalChatEvents.LocalChatEvents["Service"]) =>
  events.stream.pipe(
    Stream.filter(
      (event) =>
        event.topic === "confirm" &&
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as { state?: unknown }).state === "pending",
    ),
    Stream.runHead,
  );

it.live(
  "resolves GitHub token from gh-cli or encrypted PAT and supports HTTP connect/disconnect",
  () => {
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
      });
      if (url.endsWith("/user")) {
        return jsonResponse({ login: "octocat", name: "The Octocat" });
      }
      return jsonResponse({ message: "not found" }, 404);
    }) as unknown as typeof globalThis.fetch;

    const { shared, serve } = makeHarness(mockFetch, () => Effect.succeed("gho_cli_token_123"));

    return Effect.gen(function* () {
      yield* serve;
      const server = yield* HttpServer.HttpServer;
      const baseUrl = HttpServer.formatAddress(server.address)
        .replace("localhost", "127.0.0.1")
        .replace("[::]", "127.0.0.1")
        .replace("0.0.0.0", "127.0.0.1");
      const client = yield* HttpClient.HttpClient;
      const localPost = (path: string, body?: unknown) =>
        client.post(path, {
          headers: { origin: baseUrl, "x-local-chat": "api" },
          ...(body !== undefined
            ? { body: HttpBody.text(JSON.stringify(body), "application/json") }
            : {}),
        });
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      // Unconfigured fails cleanly.
      const unconfigured = yield* Effect.result(resolveGitHubToken(sql, secrets));
      expect(unconfigured._tag).toBe("Failure");

      const seenEvents = yield* events.stream.pipe(
        Stream.filter((e) => e.topic === "plugins" && e.id === GITHUB_PLUGIN_ID),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;

      // 1. Connect via gh CLI
      const ghRes = yield* localPost("/api/localchat/plugins/github/connect-gh");
      expect(ghRes.status).toBe(200);
      const ghBody = (yield* ghRes.json) as {
        ok: boolean;
        account: string;
        authMode: string;
      };
      expect(ghBody).toMatchObject({ ok: true, account: "octocat", authMode: "gh-cli" });

      const resolvedGh = yield* resolveGitHubToken(sql, secrets, {
        readGhToken: () => Effect.succeed("gho_cli_token_123"),
      });
      expect(resolvedGh.authMode).toBe("gh-cli");
      expect(Redacted.value(resolvedGh.token)).toBe("gho_cli_token_123");

      // 2. Connect via PAT
      const patRes = yield* localPost("/api/localchat/plugins/github/connect-pat", {
        token: "github_pat_secret_456",
      });
      expect(patRes.status).toBe(200);
      const patBody = (yield* patRes.json) as {
        ok: boolean;
        account: string;
        authMode: string;
      };
      expect(patBody).toMatchObject({ ok: true, account: "octocat", authMode: "pat" });

      const resolvedPat = yield* resolveGitHubToken(sql, secrets);
      expect(resolvedPat.authMode).toBe("pat");
      expect(Redacted.value(resolvedPat.token)).toBe("github_pat_secret_456");

      // 3. Disconnect clears PAT secret and resets row to setup/disabled
      const discRes = yield* localPost("/api/localchat/plugins/github/disconnect");
      expect(discRes.status).toBe(200);
      expect(Option.isNone(yield* secrets.get(GITHUB_PAT_SECRET_NAME))).toBe(true);
      const afterPlugin = yield* getPlugin(sql, secrets, GITHUB_PLUGIN_ID);
      expect(afterPlugin.status).toBe("setup");
      expect(afterPlugin.enabled).toBe(false);
      expect(afterPlugin.account).toBeNull();

      const collected = Array.from(yield* Fiber.join(seenEvents));
      expect(collected).toHaveLength(3);
      expect(calls.some((c) => c.auth === "Bearer gho_cli_token_123")).toBe(true);
      expect(calls.some((c) => c.auth === "Bearer github_pat_secret_456")).toBe(true);
    }).pipe(Effect.provide(shared));
  },
);

it.live(
  "runs read tools, enforces confirm cards on write tools, and blocks isolated projects",
  () => {
    const apiCalls: Array<{ url: string; method: string }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      apiCalls.push({ url, method });

      if (url.includes("/pulls?")) {
        return jsonResponse([
          {
            number: 42,
            title: "Add GitHub plugin",
            state: "open",
            draft: false,
            user: { login: "alice" },
            head: { ref: "feat/gh" },
            base: { ref: "main" },
            updated_at: "2026-12-01T00:00:00Z",
            html_url: "https://github.com/acme/app/pull/42",
          },
        ]);
      }
      if (url.endsWith("/pulls/42")) {
        return jsonResponse({
          number: 42,
          title: "Add GitHub plugin",
          state: "open",
          draft: false,
          merged: false,
          user: { login: "alice" },
          head: { ref: "feat/gh" },
          base: { ref: "main" },
          mergeable: true,
          mergeable_state: "clean",
          additions: 120,
          deletions: 10,
          changed_files: 5,
          commits: 2,
          html_url: "https://github.com/acme/app/pull/42",
          body: "Summary of PR changes",
        });
      }
      if (url.includes("/issues/42/comments") && method === "GET") {
        return jsonResponse([
          {
            id: 99,
            user: { login: "bob" },
            created_at: "2026-12-02T00:00:00Z",
            body: "Looks good!",
          },
        ]);
      }
      if (url.includes("/issues?")) {
        return jsonResponse([
          {
            number: 10,
            title: "Real issue",
            state: "open",
            user: { login: "carol" },
            labels: [{ name: "bug" }],
            comments: 1,
            updated_at: "2026-12-01T00:00:00Z",
            html_url: "https://github.com/acme/app/issues/10",
          },
          {
            number: 42,
            title: "PR disguised as issue",
            state: "open",
            user: { login: "alice" },
            pull_request: { url: "https://api.github.com/repos/acme/app/pulls/42" },
          },
        ]);
      }
      if (url.includes("/check-runs")) {
        return jsonResponse({
          check_runs: [
            {
              name: "typecheck",
              status: "completed",
              conclusion: "success",
              details_url: "https://github.com/acme/app/runs/1",
            },
          ],
        });
      }
      if (url.endsWith("/status")) {
        return jsonResponse({
          state: "success",
          statuses: [
            {
              context: "ci/build",
              state: "success",
              description: "Build passed",
              target_url: "https://ci.example/1",
            },
          ],
        });
      }
      if (url.includes("/search/code")) {
        return jsonResponse({
          total_count: 1,
          items: [
            {
              name: "client.ts",
              path: "src/client.ts",
              sha: "abcdef1234567890",
              html_url: "https://github.com/acme/app/blob/main/src/client.ts",
              repository: { full_name: "acme/app" },
            },
          ],
        });
      }
      if (url.endsWith("/issues") && method === "POST") {
        return jsonResponse(
          {
            number: 101,
            title: "Created issue",
            state: "open",
            html_url: "https://github.com/acme/app/issues/101",
          },
          201,
        );
      }
      if (url.endsWith("/issues/42/comments") && method === "POST") {
        return jsonResponse(
          {
            id: 555,
            html_url: "https://github.com/acme/app/pull/42#issuecomment-555",
            body: "Ship it!",
          },
          201,
        );
      }
      return jsonResponse({ message: "unexpected" }, 404);
    }) as unknown as typeof globalThis.fetch;

    const { shared, serve } = makeHarness(mockFetch, () => Effect.succeed("gho_unused"));

    return Effect.gen(function* () {
      yield* serve;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const runWithConfirmDecision = (
        toolName: string,
        args: Record<string, unknown>,
        decision: "accepted" | "declined",
      ) =>
        Effect.gen(function* () {
          const nextPendingFiber = yield* Effect.forkChild(awaitNextPendingConfirm(events));
          yield* Effect.yieldNow;
          const toolFiber = yield* Effect.forkChild(callMcpTool("lc-normal", toolName, args));
          const pendingEvent = yield* Fiber.join(nextPendingFiber);
          expect(pendingEvent._tag).toBe("Some");
          if (pendingEvent._tag === "Some") {
            const data = pendingEvent.value.data as { id: string; tool: string };
            expect(data.tool).toBe(toolName);
            yield* confirm.decide({ id: data.id, decision });
          }
          return yield* Fiber.join(toolFiber);
        });

      yield* secrets.set(GITHUB_PAT_SECRET_NAME, Redacted.make("pat_live_token"));
      yield* saveGitHubPluginRow(sql, {
        enabled: true,
        status: "ready",
        config: { authMode: "pat" },
        secretName: GITHUB_PAT_SECRET_NAME,
        account: "alice",
        error: null,
      });

      // Read tools work without confirm card
      const prs = yield* callMcpTool("lc-normal", "lc_github_list_prs", {
        owner: "acme",
        repo: "app",
      });
      expect(prs.isError).not.toBe(true);
      expect(prs.structuredContent?.pullRequests).toHaveLength(1);

      const prDetail = yield* callMcpTool("lc-normal", "lc_github_get_pr", {
        owner: "acme",
        repo: "app",
        number: 42,
      });
      expect(prDetail.isError).not.toBe(true);
      expect(prDetail.structuredContent).toMatchObject({
        number: 42,
        additions: 120,
        mergeable: true,
      });

      const issues = yield* callMcpTool("lc-normal", "lc_github_list_issues", {
        owner: "acme",
        repo: "app",
      });
      expect(issues.isError).not.toBe(true);
      // PR #42 filtered out
      expect(issues.structuredContent?.issues).toHaveLength(1);

      const ci = yield* callMcpTool("lc-normal", "lc_github_ci_status", {
        owner: "acme",
        repo: "app",
        ref: "main",
      });
      expect(ci.isError).not.toBe(true);
      expect(ci.structuredContent?.combinedState).toBe("success");
      expect(ci.structuredContent?.checkRuns).toHaveLength(1);

      const code = yield* callMcpTool("lc-normal", "lc_github_search_code", {
        query: "repo:acme/app client",
      });
      expect(code.isError).not.toBe(true);
      expect(code.structuredContent?.totalCount).toBe(1);

      // Declined create_issue -> ZERO outbound API calls!
      const callsBeforeDecline = apiCalls.length;
      const declinedIssue = yield* runWithConfirmDecision(
        "lc_github_create_issue",
        { owner: "acme", repo: "app", title: "Do not create" },
        "declined",
      );
      expect(declinedIssue.isError).not.toBe(true);
      expect(declinedIssue.structuredContent).toMatchObject({
        confirmed: false,
        decision: "declined",
      });
      expect(apiCalls.length).toBe(callsBeforeDecline);

      // Declined comment -> ZERO outbound API calls!
      const declinedComment = yield* runWithConfirmDecision(
        "lc_github_comment",
        { owner: "acme", repo: "app", number: 42, body: "Do not post" },
        "declined",
      );
      expect(declinedComment.structuredContent).toMatchObject({
        confirmed: false,
        decision: "declined",
      });
      expect(apiCalls.length).toBe(callsBeforeDecline);

      // Accepted create_issue -> posts to GitHub API
      const acceptedIssue = yield* runWithConfirmDecision(
        "lc_github_create_issue",
        {
          owner: "acme",
          repo: "app",
          title: "Created issue",
          body: "Details",
          labels: ["enhancement"],
        },
        "accepted",
      );
      expect(acceptedIssue.structuredContent).toMatchObject({
        confirmed: true,
        decision: "accepted",
        issue: { number: 101 },
      });
      expect(apiCalls.length).toBe(callsBeforeDecline + 1);

      // Accepted comment -> posts to GitHub API
      const acceptedComment = yield* runWithConfirmDecision(
        "lc_github_comment",
        { owner: "acme", repo: "app", number: 42, body: "Ship it!" },
        "accepted",
      );
      expect(acceptedComment.structuredContent).toMatchObject({
        confirmed: true,
        decision: "accepted",
        comment: { id: 555 },
      });

      // Isolated project denied -> ZERO outbound API calls!
      const callsBeforeIso = apiCalls.length;
      const isolatedResult = yield* callMcpTool("lc-isolated", "lc_github_list_prs", {
        owner: "acme",
        repo: "app",
      });
      expect(isolatedResult.isError).toBe(true);
      expect(apiCalls.length).toBe(callsBeforeIso);
    }).pipe(Effect.provide(shared));
  },
);
