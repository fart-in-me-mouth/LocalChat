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
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { HttpBody, HttpClient, HttpRouter, HttpServer } from "effect/http";
import { beforeEach, vi } from "vite-plus/test";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerHttp from "../../http.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import { setPluginEnabled, updatePluginConfig } from "../../persistence/LocalChatPlugins.ts";
import { ingestSource } from "../../persistence/LocalChatSources.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as LocalChatConfirm from "../LocalChatConfirm.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import * as LocalChatSecrets from "../LocalChatSecrets.ts";
import {
  MAX_RESEARCH_PROGRESS_STEPS,
  checkDeepResearchReadiness,
  clearDeepResearchProgress,
  deepResearchHttpLayer,
  deepResearchMcpLayer,
  getDeepResearchProgress,
} from "./deepResearch.ts";
import {
  buildDeepResearchContext,
  buildDeepResearchInstruction,
} from "./deepResearchInstruction.ts";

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

const makeHarness = () => {
  const database = Layer.effectDiscard(
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES('thread-normal','proj-open','Open Research','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES('thread-isolated','proj-iso','Isolated Research','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
      yield* sql`INSERT INTO lc_projects(id,isolated) VALUES('proj-iso',1)`;
    }),
  ).pipe(Layer.provideMerge(Db.layer({ filename: ":memory:" })));

  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "lc-research-test-" }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const secretsLayer = LocalChatSecrets.layerTest("b2".repeat(32)).pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(configLayer),
  );

  const authMock = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    authenticateHttpRequest: () =>
      Effect.succeed({
        sessionId: "sess-research" as never,
        subject: "owner",
        role: "owner",
        scopes: ["settings:write", "orchestration:read", "orchestration:operate"],
      } as never),
  });

  const routerLayer = Layer.mergeAll(
    deepResearchHttpLayer,
    McpHttpServer.layerLocalChat(deepResearchMcpLayer.pipe(Layer.provide(ToolFailures.layer))),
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
              "io.modelcontextprotocol/clientInfo": { name: "research-test", version: "1.0.0" },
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

beforeEach(() => {
  clearDeepResearchProgress();
});

it.live("checkDeepResearchReadiness handles all 4 readiness states accurately", () => {
  const { shared } = makeHarness();

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;

    // 1. Default built-in keyless fallback
    const builtinState = yield* checkDeepResearchReadiness(sql, secrets, {
      isolated: false,
      scope: "proj-open",
    });
    expect(builtinState.ready).toBe(true);
    expect(builtinState.mode).toBe("builtin-web");
    expect(builtinState.searchProvider).toBe("builtin");
    expect(builtinState.sourceCount).toBe(0);
    expect(builtinState.warning).toMatch(/Brave or Tavily/i);

    // 2. Dedicated search key configured (Tavily + secret) -> web-and-sources with no warning
    yield* updatePluginConfig(sql, secrets, "web-search", {
      config: { provider: "tavily" },
      secretValue: "tvly-test-key-12345",
      enabled: true,
    });
    const dedicatedState = yield* checkDeepResearchReadiness(sql, secrets, {
      isolated: false,
      scope: "proj-open",
    });
    expect(dedicatedState.ready).toBe(true);
    expect(dedicatedState.mode).toBe("web-and-sources");
    expect(dedicatedState.searchProvider).toBe("tavily");
    expect(dedicatedState.warning).toBeUndefined();

    // SearXNG with URL is also treated as dedicated web-and-sources
    yield* updatePluginConfig(sql, secrets, "web-search", {
      config: { provider: "searxng", searxngUrl: "https://search.example.org" },
      clearSecret: true,
      enabled: true,
    });
    const searxngState = yield* checkDeepResearchReadiness(sql, secrets, {
      isolated: false,
      scope: "proj-open",
    });
    expect(searxngState.ready).toBe(true);
    expect(searxngState.mode).toBe("web-and-sources");
    expect(searxngState.searchProvider).toBe("searxng");
    expect(searxngState.warning).toBeUndefined();

    // 3. Isolated project: strictly sources-only (never leaks personal "" sources)
    yield* ingestSource(sql, {
      scope: "",
      name: "personal-note.md",
      mime: "text/markdown",
      origin: "upload",
      text: "Personal library note outside isolated project.",
    });
    const isolatedEmpty = yield* checkDeepResearchReadiness(sql, secrets, {
      isolated: true,
      scope: "proj-iso",
    });
    expect(isolatedEmpty.ready).toBe(false);
    expect(isolatedEmpty.mode).toBe("sources-only");
    expect(isolatedEmpty.searchProvider).toBe("none");
    expect(isolatedEmpty.sourceCount).toBe(0);
    expect(isolatedEmpty.warning).toMatch(/isolated|no internet/i);

    yield* ingestSource(sql, {
      scope: "proj-iso",
      name: "project-brief.md",
      mime: "text/markdown",
      origin: "upload",
      text: "Confidential isolated project brief for deep analysis.",
    });
    const isolatedWithSources = yield* checkDeepResearchReadiness(sql, secrets, {
      isolated: true,
      scope: "proj-iso",
    });
    expect(isolatedWithSources.ready).toBe(true);
    expect(isolatedWithSources.mode).toBe("sources-only");
    expect(isolatedWithSources.searchProvider).toBe("none");
    expect(isolatedWithSources.sourceCount).toBe(1);
    expect(isolatedWithSources.warning).toMatch(/strictly inside your project sources/i);

    // 4. Web Search disabled + 0 sources -> ready: false with clear guidance
    yield* setPluginEnabled(sql, "web-search", false);
    // Remove the personal source so non-isolated scope has 0 ready sources
    yield* sql`UPDATE lc_source_files SET removed = 1 WHERE scope = ''`;
    const disabledEmpty = yield* checkDeepResearchReadiness(sql, secrets, {
      isolated: false,
      scope: "proj-open",
    });
    expect(disabledEmpty.ready).toBe(false);
    expect(disabledEmpty.mode).toBe("sources-only");
    expect(disabledEmpty.searchProvider).toBe("none");
    expect(disabledEmpty.sourceCount).toBe(0);
    expect(disabledEmpty.warning).toMatch(/Enable Web Search|upload project sources/i);
  }).pipe(Effect.provide(shared));
});

it.live(
  "lc_research_progress records steps, publishes SSE research events, bounds buffer, works in isolated projects, and exposes HTTP routes",
  () => {
    const { shared, serve } = makeHarness();

    return Effect.gen(function* () {
      yield* serve;
      const events = yield* LocalChatEvents.LocalChatEvents;
      const server = yield* HttpServer.HttpServer;
      const host = HttpServer.formatAddress(server.address).replace(/^http:\/\//, "");
      const client = yield* HttpClient.HttpClient;

      // Subscribe to the next "research" SSE event before invoking the tool
      const nextEventFiber = yield* events.stream.pipe(
        Stream.filter((event) => event.topic === "research"),
        Stream.runHead,
        Effect.forkChild,
      );

      // Call lc_research_progress on a normal thread
      const normalResult = yield* callMcpTool("lc-normal", "lc_research_progress", {
        phase: "searching",
        summary: "Searching primary benchmarks for local LLM quantization",
        queries: ["GGUF Q4_K_M perplexity benchmark", "llama.cpp quantization tradeoffs"],
        sourcesRead: 3,
      });

      expect(normalResult.isError).not.toBe(true);
      expect(normalResult.structuredContent).toEqual({ recorded: true, stepCount: 1 });
      expect(
        Buffer.byteLength(JSON.stringify(normalResult.structuredContent), "utf8"),
      ).toBeLessThanOrEqual(256);

      const captured = yield* Fiber.join(nextEventFiber);
      expect(Option.isSome(captured)).toBe(true);
      if (Option.isSome(captured)) {
        expect(captured.value.topic).toBe("research");
        expect(captured.value.thread).toBe("thread-normal");
        const payload = captured.value.data as Record<string, unknown>;
        expect(payload.phase).toBe("searching");
        expect(payload.summary).toBe("Searching primary benchmarks for local LLM quantization");
        expect(payload.queries).toEqual([
          "GGUF Q4_K_M perplexity benchmark",
          "llama.cpp quantization tradeoffs",
        ]);
        expect(payload.sourcesRead).toBe(3);
        expect(typeof payload.at).toBe("string");
      }

      // Works in isolated projects without confirmation or capability denial
      const isolatedResult = yield* callMcpTool("lc-isolated", "lc_research_progress", {
        phase: "reading",
        summary: "Reading internal financial filings in project sources",
        sourcesRead: 2,
      });
      expect(isolatedResult.isError).not.toBe(true);
      expect(isolatedResult.structuredContent).toEqual({ recorded: true, stepCount: 1 });
      expect(getDeepResearchProgress("thread-isolated")).toHaveLength(1);

      // Bounds ring buffer size at MAX_RESEARCH_PROGRESS_STEPS
      for (let i = 0; i < MAX_RESEARCH_PROGRESS_STEPS + 10; i++) {
        const res = yield* callMcpTool("lc-normal", "lc_research_progress", {
          phase: i === MAX_RESEARCH_PROGRESS_STEPS + 9 ? "complete" : "reading",
          summary: `Step #${i + 1}`,
          sourcesRead: i + 1,
        });
        expect(res.isError).not.toBe(true);
      }

      const buffered = getDeepResearchProgress("thread-normal");
      expect(buffered).toHaveLength(MAX_RESEARCH_PROGRESS_STEPS);
      expect(buffered.at(-1)?.phase).toBe("complete");
      expect(buffered.at(-1)?.summary).toBe(`Step #${MAX_RESEARCH_PROGRESS_STEPS + 10}`);
      // Oldest step should have been evicted
      expect(buffered[0]?.summary).not.toBe(
        "Searching primary benchmarks for local LLM quantization",
      );

      // HTTP route: GET /api/localchat/research/progress
      const progressRes = yield* client.get(
        "/api/localchat/research/progress?threadId=thread-normal",
        {
          headers: {
            host,
            "x-local-chat": "api",
          },
        },
      );
      expect(progressRes.status).toBe(200);
      const progressBody = (yield* progressRes.json) as {
        steps: ReadonlyArray<{ summary: string }>;
      };
      expect(progressBody.steps).toHaveLength(MAX_RESEARCH_PROGRESS_STEPS);
      expect(progressBody.steps.at(-1)?.summary).toBe(`Step #${MAX_RESEARCH_PROGRESS_STEPS + 10}`);

      // HTTP route: GET /api/localchat/research/readiness
      const readinessRes = yield* client.get(
        "/api/localchat/research/readiness?scope=proj-iso&isolated=1",
        {
          headers: {
            host,
            "x-local-chat": "api",
          },
        },
      );
      expect(readinessRes.status).toBe(200);
      const readinessBody = (yield* readinessRes.json) as {
        ready: boolean;
        mode: string;
        searchProvider: string;
        sourceCount: number;
      };
      expect(readinessBody.ready).toBe(false);
      expect(readinessBody.mode).toBe("sources-only");
      expect(readinessBody.searchProvider).toBe("none");
      expect(readinessBody.sourceCount).toBe(0);
    }).pipe(Effect.provide(shared));
  },
);

it("buildDeepResearchInstruction includes/omits web tools cleanly based on isolated and availability", () => {
  const fullWebAndSources = buildDeepResearchInstruction({
    isolated: false,
    hasWebSearch: true,
    hasSources: true,
  });
  expect(fullWebAndSources).toContain("lc_research_progress");
  expect(fullWebAndSources).toContain("lc_web_search");
  expect(fullWebAndSources).toContain("lc_web_fetch");
  expect(fullWebAndSources).toContain("lc_sources_search");
  expect(fullWebAndSources).toContain("lc_sources_read");
  expect(fullWebAndSources).toContain(
    '```markdown artifact kind="page" title="Research: <short title>"',
  );
  expect(fullWebAndSources).toContain("[1]");
  expect(fullWebAndSources).toContain("[S1 p.1]");
  expect(fullWebAndSources).toContain("References");

  // Isolated project MUST omit web search/fetch tools even if hasWebSearch is passed true
  const isolatedSourcesOnly = buildDeepResearchInstruction({
    isolated: true,
    hasWebSearch: true,
    hasSources: true,
  });
  expect(isolatedSourcesOnly).toContain("lc_research_progress");
  expect(isolatedSourcesOnly).toContain("lc_sources_search");
  expect(isolatedSourcesOnly).toContain("lc_sources_read");
  expect(isolatedSourcesOnly).not.toContain("lc_web_search");
  expect(isolatedSourcesOnly).not.toContain("lc_web_fetch");
  expect(isolatedSourcesOnly).toMatch(/isolated|NO internet/i);

  // Neither web nor sources available -> honest fallback instruction
  const unavailable = buildDeepResearchInstruction({
    isolated: false,
    hasWebSearch: false,
    hasSources: false,
  });
  expect(unavailable).not.toContain("lc_web_search");
  expect(unavailable).not.toContain("lc_sources_search");
  expect(unavailable).toMatch(/Web Search is turned off/i);

  // Context wrapper respects tools: false
  const toolsOff = buildDeepResearchContext({
    isolated: false,
    hasWebSearch: true,
    hasSources: true,
    tools: false,
  });
  expect(toolsOff).toMatch(/tools are disabled/i);
  expect(toolsOff).not.toContain("lc_web_search");
});
