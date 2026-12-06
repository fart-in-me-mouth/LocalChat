// @effect-diagnostics nodeBuiltinImport:off -- local mock HTTP MCP server and inline node stdio MCP script for tests.
import * as NodeHttp from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
import { addCustomPlugin, getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { makeCustomMcpMcpLayer } from "./handlers.ts";
import { makeCustomMcpHttpLayer } from "./http.ts";
import { MAX_CUSTOM_MCP_TOOL_JSON_BYTES } from "./proxy.ts";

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

// Real inline Node.js stdio MCP server script run with process.execPath -e
const MOCK_STDIO_MCP_SCRIPT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-stdio", version: "1.0.0" } }
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          { name: "echo_stdio", description: "Echo input plus env token", inputSchema: { type: "object", properties: { msg: { type: "string" } } } },
          { name: "huge_stdio", description: "Returns huge payload", inputSchema: { type: "object", properties: {} } }
        ]
      }
    }) + "\\n");
  } else if (msg.method === "tools/call") {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name === "huge_stdio") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: "X".repeat(25000) }] }
      }) + "\\n");
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: "stdio:" + (args.msg || "") + "|env=" + (process.env.MCP_AUTH_TOKEN || "") }] }
      }) + "\\n");
    }
  }
});
`;

interface MockHttpMcpHandle {
  readonly url: string;
  readonly callCounts: { list: number; call: number };
  readonly seenAuthHeaders: Array<string | undefined>;
  readonly close: () => Promise<void>;
}

async function startMockHttpMcpServer(): Promise<MockHttpMcpHandle> {
  const callCounts = { list: 0, call: 0 };
  const seenAuthHeaders: Array<string | undefined> = [];

  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seenAuthHeaders.push(req.headers.authorization);
      let msg: { id?: number; method?: string; params?: Record<string, unknown> } = {};
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof msg;
      } catch {
        res.statusCode = 400;
        res.end("bad json");
        return;
      }

      if (msg.method === "notifications/initialized") {
        res.statusCode = 202;
        res.end();
        return;
      }

      res.setHeader("content-type", "application/json");
      res.setHeader("mcp-session-id", "mock-sess-1");

      if (msg.method === "initialize") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-http", version: "1.0.0" },
            },
          }),
        );
        return;
      }

      if (msg.method === "tools/list") {
        callCounts.list += 1;
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "http_ping",
                  description: "Ping remote HTTP MCP",
                  inputSchema: { type: "object", properties: { text: { type: "string" } } },
                },
                {
                  name: "http_huge",
                  description: "Returns a huge HTTP MCP payload",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          }),
        );
        return;
      }

      if (msg.method === "tools/call") {
        callCounts.call += 1;
        const name = String(msg.params?.name ?? "");
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        if (name === "http_huge") {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { content: [{ type: "text", text: "H".repeat(25_000) }] },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [{ type: "text", text: `http:${String(args.text ?? "")}` }],
            },
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: "unknown method" }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Could not bind mock HTTP MCP server.");
  }

  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    callCounts,
    seenAuthHeaders,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const makeHarness = () => {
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

  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "lc-custommcp-test-" }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const secretsLayer = LocalChatSecrets.layerTest("c3".repeat(32)).pipe(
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
    makeCustomMcpHttpLayer(),
    McpHttpServer.layerLocalChat(makeCustomMcpMcpLayer().pipe(Layer.provide(ToolFailures.layer))),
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
              "io.modelcontextprotocol/clientInfo": { name: "custommcp-test", version: "1.0.0" },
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

it.live("discovers and invokes stdio + HTTP MCP tools with confirm cards and 7.5 KB cap", () => {
  const { shared, serve } = makeHarness();

  return Effect.acquireUseRelease(
    Effect.promise(() => startMockHttpMcpServer()),
    (mockHttp) =>
      Effect.gen(function* () {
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
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;
        const confirm = yield* LocalChatConfirm.LocalChatConfirm;
        const events = yield* LocalChatEvents.LocalChatEvents;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const pathSvc = yield* Path.Path;

        const stdioScriptPath = pathSvc.join(config.stateDir, "mock-stdio-mcp.cjs");
        yield* fs.writeFileString(stdioScriptPath, MOCK_STDIO_MCP_SCRIPT);

        const callWithConfirm = (
          args: Record<string, unknown>,
          decision: "accepted" | "declined",
          always = false,
        ) =>
          Effect.gen(function* () {
            const pendingFiber = yield* Effect.forkChild(
              events.stream.pipe(
                Stream.filter(
                  (event) =>
                    event.topic === "confirm" &&
                    typeof event.data === "object" &&
                    event.data !== null &&
                    (event.data as { state?: unknown }).state === "pending",
                ),
                Stream.runHead,
              ),
            );
            yield* Effect.yieldNow;
            const callFiber = yield* Effect.forkChild(
              callMcpTool("lc-normal", "lcx_custom_call", args),
            );
            const pendingEvent = yield* Fiber.join(pendingFiber);
            expect(pendingEvent._tag).toBe("Some");
            if (pendingEvent._tag === "Some") {
              const data = pendingEvent.value.data as {
                id: string;
                plugin: string;
                tool: string;
              };
              expect(data.plugin).toBe(args.pluginId);
              expect(data.tool).toBe(args.toolName);
              yield* confirm.decide({ id: data.id, decision, always });
            }
            return yield* Fiber.join(callFiber);
          });

        // 1. Add stdio custom MCP plugin (real node stdio script)
        const stdioPlugin = yield* addCustomPlugin(sql, secrets, {
          name: "Local Stdio MCP",
          description: "Local node stdio mock",
          transport: "stdio",
          command: process.execPath,
          args: [stdioScriptPath],
          secretValue: "secret-stdio-token",
          enabled: true,
        });

        // 2. Add HTTP custom MCP plugin (loopback initially disallowed!)
        const httpPlugin = yield* addCustomPlugin(sql, secrets, {
          name: "Local HTTP MCP",
          description: "Mock HTTP MCP server",
          transport: "http",
          url: mockHttp.url,
          secretValue: "http-bearer-xyz",
          enabled: true,
        });

        // Loopback refused unless allowLocalhost: true
        const blockedRes = yield* localPost("/api/localchat/plugins/custom/discover", {
          id: httpPlugin.id,
        });
        expect(blockedRes.status).toBe(400);
        expect(mockHttp.callCounts.list).toBe(0);

        // Explicitly opt in allowLocalhost: true for the HTTP plugin
        const existingCfg = { ...httpPlugin.config, allowLocalhost: true };
        yield* sql`UPDATE lc_plugins SET config=${JSON.stringify(existingCfg)} WHERE id=${httpPlugin.id}`;

        // Discover HTTP MCP tools
        const httpDiscoverRes = yield* localPost("/api/localchat/plugins/custom/discover", {
          id: httpPlugin.id,
        });
        expect(httpDiscoverRes.status).toBe(200);
        const httpDiscoverBody = (yield* httpDiscoverRes.json) as {
          tools: Array<{ name: string }>;
        };
        expect(httpDiscoverBody.tools.map((t) => t.name)).toEqual(["http_ping", "http_huge"]);
        expect(mockHttp.seenAuthHeaders).toContain("Bearer http-bearer-xyz");

        // Discover stdio MCP tools
        const stdioDiscoverRes = yield* localPost("/api/localchat/plugins/custom/discover", {
          id: stdioPlugin.id,
        });
        expect(stdioDiscoverRes.status).toBe(200);
        const stdioDiscoverBody = (yield* stdioDiscoverRes.json) as {
          tools: Array<{ name: string }>;
        };
        expect(stdioDiscoverBody.tools.map((t) => t.name)).toEqual(["echo_stdio", "huge_stdio"]);

        const refreshedStdio = yield* getPlugin(sql, secrets, stdioPlugin.id);
        expect(refreshedStdio.status).toBe("ready");
        expect(Array.isArray(refreshedStdio.config.discoveredTools)).toBe(true);

        // lcx_custom_list lists both enabled custom MCP plugins & their tools
        const listed = yield* callMcpTool("lc-normal", "lcx_custom_list", {});
        expect(listed.isError).not.toBe(true);
        const listedPlugins = listed.structuredContent?.plugins as Array<{
          id: string;
          tools: Array<{ name: string }>;
        }>;
        expect(listedPlugins).toHaveLength(2);
        expect(
          Buffer.byteLength(JSON.stringify(listed.structuredContent), "utf8"),
        ).toBeLessThanOrEqual(MAX_CUSTOM_MCP_TOOL_JSON_BYTES);

        // Confirm-card DENY on HTTP MCP -> server is NEVER called!
        const callsBeforeDeny = mockHttp.callCounts.call;
        const denyResult = yield* callWithConfirm(
          {
            pluginId: httpPlugin.id,
            toolName: "http_ping",
            argumentsJson: JSON.stringify({ text: "should-not-run" }),
          },
          "declined",
        );
        expect(denyResult.structuredContent).toMatchObject({
          confirmed: false,
          decision: "declined",
        });
        expect(mockHttp.callCounts.call).toBe(callsBeforeDeny);

        // Confirm-card ALLOW (with always: true) on HTTP MCP
        const allowHttpResult = yield* callWithConfirm(
          {
            pluginId: httpPlugin.id,
            toolName: "http_ping",
            argumentsJson: JSON.stringify({ text: "hello-http" }),
          },
          "accepted",
          true,
        );
        expect(allowHttpResult.structuredContent).toMatchObject({
          confirmed: true,
          decision: "accepted",
          contentText: "http:hello-http",
          truncated: false,
        });
        expect(mockHttp.callCounts.call).toBe(callsBeforeDeny + 1);

        // Subsequent call to same plugin+tool runs immediately via lc_plugin_grants!
        const grantedResult = yield* callMcpTool("lc-normal", "lcx_custom_call", {
          pluginId: httpPlugin.id,
          toolName: "http_ping",
          argumentsJson: JSON.stringify({ text: "second-call" }),
        });
        expect(grantedResult.structuredContent).toMatchObject({
          confirmed: true,
          contentText: "http:second-call",
        });

        // Confirm-card ALLOW on stdio MCP -> passes secret env & returns output
        const allowStdioResult = yield* callWithConfirm(
          {
            pluginId: stdioPlugin.id,
            toolName: "echo_stdio",
            argumentsJson: JSON.stringify({ msg: "hi-stdio" }),
          },
          "accepted",
        );
        expect(allowStdioResult.structuredContent).toMatchObject({
          confirmed: true,
          contentText: "stdio:hi-stdio|env=secret-stdio-token",
          truncated: false,
        });

        // 7.5 KB output truncation check on stdio MCP huge payload
        const hugeResult = yield* callWithConfirm(
          {
            pluginId: stdioPlugin.id,
            toolName: "huge_stdio",
          },
          "accepted",
        );
        expect(hugeResult.isError).not.toBe(true);
        expect(hugeResult.structuredContent?.truncated).toBe(true);
        expect(
          Buffer.byteLength(JSON.stringify(hugeResult.structuredContent), "utf8"),
        ).toBeLessThanOrEqual(MAX_CUSTOM_MCP_TOOL_JSON_BYTES);

        // Isolated project blocked from calling external MCP
        const isoRes = yield* callMcpTool("lc-isolated", "lcx_custom_call", {
          pluginId: httpPlugin.id,
          toolName: "http_ping",
        });
        expect(isoRes.isError).toBe(true);
      }),
    (mockHttp) => Effect.promise(() => mockHttp.close()).pipe(Effect.ignore),
  ).pipe(Effect.provide(shared));
});
