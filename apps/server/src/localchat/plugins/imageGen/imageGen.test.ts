// @effect-diagnostics nodeBuiltinImport:off -- sha256 verification of stored PNG artifact bytes.
import * as NodeCrypto from "node:crypto";

import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
import { getArtifact } from "../../../persistence/LocalChatArtifacts.ts";
import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { makeImageGenMcpLayer } from "./handlers.ts";
import { makeImageGenHttpLayer } from "./http.ts";
import {
  IMAGE_ARTIFACTS_DIR_NAME,
  IMAGE_GEN_PLUGIN_ID,
  IMAGE_GEN_SECRET_NAME,
  type ImageGenRuntimeDeps,
  resolveSafeImageBlobPath,
  saveImageGenPluginRow,
} from "./service.ts";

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

// Minimal valid PNG signature + payload bytes for exact round-trip verification.
const SAMPLE_PNG_OPENAI = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x01, 0x02, 0x03, 0x04,
]);
const SAMPLE_PNG_GEMINI = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x09, 0x08, 0x07, 0x06,
]);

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

const makeHarness = (deps: ImageGenRuntimeDeps = {}) => {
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

  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "lc-imggen-test-" }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  );
  const secretsLayer = LocalChatSecrets.layerTest("b2".repeat(32)).pipe(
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

  const routerLayer = Layer.mergeAll(
    makeImageGenHttpLayer(),
    McpHttpServer.layerLocalChat(
      makeImageGenMcpLayer(deps).pipe(Layer.provide(ToolFailures.layer)),
    ),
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
              "io.modelcontextprotocol/clientInfo": { name: "imggen-test", version: "1.0.0" },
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

it.live(
  "generates PNG via OpenAI and Gemini, creates image artifact, and serves exact blob bytes",
  () => {
    const fetchCalls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      if (url.includes("openai.com")) {
        return new Response(
          JSON.stringify({
            data: [{ b64_json: Buffer.from(SAMPLE_PNG_OPENAI).toString("base64") }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            predictions: [
              { bytesBase64Encoded: Buffer.from(SAMPLE_PNG_GEMINI).toString("base64") },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof globalThis.fetch;

    const { shared, serve } = makeHarness({ fetchFn: mockFetch });

    return Effect.gen(function* () {
      yield* serve;
      const server = yield* HttpServer.HttpServer;
      const baseUrl = HttpServer.formatAddress(server.address)
        .replace("localhost", "127.0.0.1")
        .replace("[::]", "127.0.0.1")
        .replace("0.0.0.0", "127.0.0.1");
      const client = yield* HttpClient.HttpClient;
      const localPost = (path: string, body: unknown) =>
        client.post(path, {
          headers: { origin: baseUrl, "x-local-chat": "api" },
          body: HttpBody.text(JSON.stringify(body), "application/json"),
        });
      const localGet = (path: string) =>
        client.get(path, {
          headers: { "x-local-chat": "api" },
        });
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const pathSvc = yield* Path.Path;
      const events = yield* LocalChatEvents.LocalChatEvents;

      // 1. Configure OpenAI backend via HTTP route
      const cfgRes = yield* localPost("/api/localchat/plugins/image-gen/config", {
        backend: "openai",
        apiKey: "sk-openai-test",
      });
      expect(cfgRes.status).toBe(200);
      const pluginAfter = yield* getPlugin(sql, secrets, IMAGE_GEN_PLUGIN_ID);
      expect(pluginAfter.status).toBe("ready");
      expect(pluginAfter.enabled).toBe(true);

      const artifactEventFiber = yield* events.stream.pipe(
        Stream.filter((e) => e.topic === "artifacts"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;

      // 2. Call lc_create_image (OpenAI)
      const openAiRes = yield* callMcpTool("lc-normal", "lc_create_image", {
        prompt: "A sunny mountain cabin",
        size: "1024x1024",
        title: "Mountain Cabin",
      });
      expect(openAiRes.isError).not.toBe(true);
      const artifactId = String(openAiRes.structuredContent?.artifactId ?? "");
      expect(artifactId.length).toBeGreaterThan(0);
      expect(openAiRes.structuredContent?.imageUrl).toBe(
        `/api/localchat/plugins/image-blob?id=${encodeURIComponent(artifactId)}`,
      );
      expect(openAiRes.structuredContent?.markdown).toBe(
        `![Mountain Cabin](/api/localchat/plugins/image-blob?id=${encodeURIComponent(artifactId)})`,
      );

      // Verify file on disk + artifact row + exact sha256 & bytes
      const diskPath = pathSvc.join(config.stateDir, IMAGE_ARTIFACTS_DIR_NAME, `${artifactId}.png`);
      const diskBytes = yield* fs.readFile(diskPath);
      expect(Buffer.from(diskBytes).equals(Buffer.from(SAMPLE_PNG_OPENAI))).toBe(true);

      const detail = yield* getArtifact(sql, { id: artifactId });
      expect(detail.artifact.kind).toBe("image");
      expect(detail.version.bytes).toBe(SAMPLE_PNG_OPENAI.byteLength);
      expect(detail.version.sha256).toBe(
        NodeCrypto.createHash("sha256").update(SAMPLE_PNG_OPENAI).digest("hex"),
      );

      // Verify artifacts SSE event was published
      const ev = yield* Fiber.join(artifactEventFiber);
      expect(ev._tag).toBe("Some");
      if (ev._tag === "Some") {
        expect(ev.value.id).toBe(artifactId);
      }

      // 3. Verify GET /api/localchat/plugins/image-blob serves exact PNG bytes
      const blobRes = yield* localGet(
        `/api/localchat/plugins/image-blob?id=${encodeURIComponent(artifactId)}`,
      );
      expect(blobRes.status).toBe(200);
      expect(blobRes.headers["content-type"]).toContain("image/png");
      const servedBytes = new Uint8Array(yield* blobRes.arrayBuffer);
      expect(Buffer.from(servedBytes).equals(Buffer.from(SAMPLE_PNG_OPENAI))).toBe(true);

      // 4. Switch to Gemini backend and verify generation
      const gemCfg = yield* localPost("/api/localchat/plugins/image-gen/config", {
        backend: "gemini",
        apiKey: "AIza-test-key",
      });
      expect(gemCfg.status).toBe(200);

      const geminiRes = yield* callMcpTool("lc-normal", "lc_create_image", {
        prompt: "Watercolor lighthouse",
        size: "1536x1024",
      });
      expect(geminiRes.isError).not.toBe(true);
      const geminiId = String(geminiRes.structuredContent?.artifactId ?? "");
      const geminiBlob = yield* localGet(
        `/api/localchat/plugins/image-blob?id=${encodeURIComponent(geminiId)}`,
      );
      expect(geminiBlob.status).toBe(200);
      expect(
        Buffer.from(new Uint8Array(yield* geminiBlob.arrayBuffer)).equals(
          Buffer.from(SAMPLE_PNG_GEMINI),
        ),
      ).toBe(true);
      expect(fetchCalls.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
    }).pipe(Effect.provide(shared));
  },
);

it.live(
  "rejects path traversal, blocks isolated projects, and reports clear unconfigured error",
  () => {
    const mockFetch = vi.fn(
      async () => new Response("should not be called", { status: 500 }),
    ) as unknown as typeof globalThis.fetch;
    const { shared, serve } = makeHarness({ fetchFn: mockFetch });

    return Effect.gen(function* () {
      yield* serve;
      const server = yield* HttpServer.HttpServer;
      const baseUrl = HttpServer.formatAddress(server.address)
        .replace("localhost", "127.0.0.1")
        .replace("[::]", "127.0.0.1")
        .replace("0.0.0.0", "127.0.0.1");
      const client = yield* HttpClient.HttpClient;
      const localPost = (path: string, body: unknown) =>
        client.post(path, {
          headers: { origin: baseUrl, "x-local-chat": "api" },
          body: HttpBody.text(JSON.stringify(body), "application/json"),
        });
      const localGet = (path: string) =>
        client.get(path, {
          headers: { "x-local-chat": "api" },
        });
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const config = yield* ServerConfig.ServerConfig;
      const pathSvc = yield* Path.Path;

      // Path traversal helper checks
      expect(resolveSafeImageBlobPath(pathSvc, config.stateDir, "../secret", null)).toBeNull();
      expect(resolveSafeImageBlobPath(pathSvc, config.stateDir, "a/b", null)).toBeNull();
      expect(
        resolveSafeImageBlobPath(pathSvc, config.stateDir, "safe-id", "../../etc/passwd"),
      ).toBeNull();

      // Path traversal HTTP checks
      const travRes = yield* localGet("/api/localchat/plugins/image-blob?id=..%2Fsecret");
      expect(travRes.status).toBe(400);

      // Unconfigured error when enabled without API key
      yield* saveImageGenPluginRow(sql, {
        enabled: true,
        status: "setup",
        config: { backend: "openai", provider: "openai" },
        error: null,
      });
      const unconfRes = yield* callMcpTool("lc-normal", "lc_create_image", {
        prompt: "Test unconfigured",
      });
      expect(unconfRes.isError).toBe(true);
      const errText = unconfRes.content?.map((c) => c.text ?? "").join(" ") ?? "";
      expect(errText).toContain("not configured");

      // Isolated project denied even with valid key
      yield* secrets.set(IMAGE_GEN_SECRET_NAME, Redacted.make("sk-valid"));
      const isoRes = yield* callMcpTool("lc-isolated", "lc_create_image", {
        prompt: "Secret diagram",
      });
      expect(isoRes.isError).toBe(true);
      expect(mockFetch).not.toHaveBeenCalled();

      // Codex subscription requires opt-in confirmation
      const badCodexCfg = yield* localPost("/api/localchat/plugins/image-gen/config", {
        backend: "codex-subscription",
        optInConfirmed: false,
      });
      expect(badCodexCfg.status).toBe(400);
    }).pipe(Effect.provide(shared));
  },
);
