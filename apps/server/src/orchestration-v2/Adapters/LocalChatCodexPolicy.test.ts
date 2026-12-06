import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as LocalChatToolContext from "../../localchat/mcp/LocalChatToolContext.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import { buildCodexTurnStartParams, codexThreadRuntimeParams } from "./CodexAdapterV2.ts";

const mode = vi.hoisted(() => ({ vault: false }));
vi.mock("@t3tools/provider-core/server/localChatMode", () => ({
  localChatDesktop: true,
  get localChatVault() {
    return mode.vault;
  },
  localChatSmoke: false,
}));

const session = (audience: "t3" | "lc") => ({
  environmentId: EnvironmentId.make("environment-local"),
  threadId: ThreadId.make("thread-1"),
  providerSessionId: "session-1",
  providerInstanceId: ProviderInstanceId.make("codex"),
  endpoint: audience === "lc" ? "http://127.0.0.1:4000/mcp/lc" : "http://127.0.0.1:4000/mcp",
  authorizationHeader: "Bearer secret",
  browserToolsAvailable: false,
  audience,
});
const config = (mcpSession: ReturnType<typeof session> | undefined) =>
  codexThreadRuntimeParams({
    threadId: ThreadId.make("thread-1"),
    mcpSession: mcpSession as never,
    // Everything the user's own Codex config declares, including a server squatting on our name.
    stdioMcpServers: ["users-own", "t3-code", "localchat"],
    modelSelection: { model: "gpt-5.4" },
    runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: "/managed-work" },
  }).config;

const LOCKED = {
  model_provider: "openai",
  sandbox_mode: "read-only",
  approval_policy: "never",
  web_search: "disabled",
  "features.memories": false,
  "features.shell_tool": false,
  "features.apps": false,
  "features.multi_agent": false,
  "tools.apply_patch.enabled": false,
  "mcp_servers.users-own.enabled": false,
  "mcp_servers.t3-code.enabled": false,
};

it("local chat on Codex is read-only, memory-free, search-free and reaches only its own tool server", () => {
  mode.vault = false;
  const withSession = config(session("lc"));
  assert.deepInclude(withSession, LOCKED);
  assert.deepEqual(withSession["mcp_servers.localchat"], {
    url: "http://127.0.0.1:4000/mcp/lc",
    tool_timeout_sec: 180,
    http_headers: { Authorization: "Bearer secret" },
  });
  assert.notProperty(withSession, "mcp_servers.localchat.enabled");
  assert.deepEqual(
    Object.keys(withSession).filter((key) => key.startsWith("mcp_servers.")),
    ["mcp_servers.users-own.enabled", "mcp_servers.t3-code.enabled", "mcp_servers.localchat"],
  );

  // Full access asked for above is ignored, and a T3 session never becomes a tool server.
  for (const without of [config(undefined), config(session("t3"))]) {
    assert.deepInclude(without, LOCKED);
    assert.notProperty(without, "mcp_servers.localchat");
    assert.isFalse(without["mcp_servers.localchat.enabled"]);
    assert.notInclude(JSON.stringify(without), "127.0.0.1");
  }
});

it("an encrypted workspace stays tool-free on Codex even with a LocalChat session", () => {
  mode.vault = true;
  try {
    const vault = config(session("lc"));
    assert.deepInclude(vault, LOCKED);
    assert.notProperty(vault, "mcp_servers.localchat");
    assert.isFalse(vault["mcp_servers.localchat.enabled"]);
    assert.notInclude(JSON.stringify(vault), "Bearer");
  } finally {
    mode.vault = false;
  }
});

it.effect(
  "every Codex turn is read-only, never asks, and carries no T3 workspace instructions",
  () =>
    Effect.gen(function* () {
      const params = yield* buildCodexTurnStartParams({
        nativeThreadId: "native-local-chat",
        codexInput: [{ type: "text", text: "hello" }],
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/managed-work",
          workspace: { extraRoots: ["/somewhere/else"] },
        } as never,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        hasT3Mcp: true,
        browserToolsAvailable: true,
        deviceToolsAvailable: true,
      });
      assert.deepEqual(params.sandboxPolicy, { type: "readOnly", networkAccess: false });
      assert.equal(params.approvalPolicy, "never");
      assert.isUndefined(params.additionalContext);
      assert.notInclude(JSON.stringify(params), "t3_code_workspace");
      assert.notInclude(JSON.stringify(params), "/somewhere/else");
    }),
);

const scope = (threadId: string): McpInvocationContext.McpThreadInvocationScope => ({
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
const database = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO lc_projects(id,isolated) VALUES('proj-iso',1),('proj-open',0)`;
    for (const [thread, project] of [
      ["thread-iso", "proj-iso"],
      ["thread-open", "proj-open"],
    ])
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${thread},${project},'Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
  }),
).pipe(Layer.provideMerge(Db.layer({ filename: ":memory:" })));

it.effect("a Codex chat in a project-only space cannot use a tool that reaches the network", () =>
  Effect.gen(function* () {
    const as = (threadId: string) =>
      LocalChatToolContext.requireNetwork.pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope(threadId)),
        Effect.result,
      );
    const isolated = yield* as("thread-iso");
    assert.equal(isolated._tag, "Failure");
    if (isolated._tag === "Failure") assert.equal(isolated.failure.code, "capability_denied");
    const open = yield* as("thread-open");
    assert.equal(open._tag, "Success");
    if (open._tag === "Success") assert.isFalse(open.success.isolated);
    // What an isolated chat may read never widens to personal sources or the shared Space.
    const context = yield* LocalChatToolContext.forThread("thread-iso");
    assert.deepEqual(LocalChatToolContext.readableSourceScopes(context), [
      "proj-iso",
      "thread:thread-iso",
    ]);
    assert.deepEqual(LocalChatToolContext.readableArtifactScopes(context), ["proj-iso"]);
  }).pipe(Effect.provide(database)),
);
