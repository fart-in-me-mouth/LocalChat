import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { claudeMcpQueryOverrides, makeClaudeQueryOptions } from "./ClaudeAdapterV2.ts";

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
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  endpoint: audience === "lc" ? "http://127.0.0.1:4000/mcp/lc" : "http://127.0.0.1:4000/mcp",
  authorizationHeader: "Bearer secret",
  browserToolsAvailable: false,
  audience,
  tools: {
    servers: [
      {
        name: "users-own",
        transport: { type: "http" as const, url: "https://example.invalid/mcp", headers: {} },
      },
    ],
    disabledSkills: ["some-skill"],
    fingerprint: "f",
  },
});
const policy = (mcpSession: ReturnType<typeof session> | undefined) => {
  const overrides = claudeMcpQueryOverrides({
    mcpSession: mcpSession as never,
    readOnlySandbox: false,
    allowedTools: ["Read", "Bash"],
  });
  return makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    },
    nativeThreadId: "private-policy-example",
    resume: false,
    cwd: "/managed-work",
    permissionMode: "bypassPermissions",
    ...(overrides.allowedTools === undefined ? {} : { allowedTools: overrides.allowedTools }),
    ...(overrides.mcpServers === undefined ? {} : { mcpServers: overrides.mcpServers }),
  });
};

it("local chat reaches only its own tool server, and only when it has a LocalChat session", () => {
  mode.vault = false;
  const withSession = policy(session("lc"));
  assert.deepEqual(withSession.mcpServers, {
    localchat: {
      type: "http",
      url: "http://127.0.0.1:4000/mcp/lc",
      headers: { Authorization: "Bearer secret" },
      timeout: 180_000,
    },
  });
  assert.deepEqual(withSession.allowedTools, ["mcp__localchat"]);
  assert.deepEqual(withSession.tools, []);
  assert.isTrue(withSession.strictMcpConfig);
  assert.equal(withSession.permissionMode, "dontAsk");
  assert.include(String(withSession.systemPrompt), "localchat tool");

  for (const without of [policy(undefined), policy(session("t3"))]) {
    assert.deepEqual(without.mcpServers, {});
    assert.deepEqual(without.allowedTools, []);
    assert.deepEqual(without.tools, []);
    assert.notInclude(String(without.systemPrompt), "localchat");
  }
});

it("an encrypted workspace stays tool-free even with a LocalChat session", () => {
  mode.vault = true;
  try {
    const vault = policy(session("lc"));
    assert.deepEqual(vault.mcpServers, {});
    assert.deepEqual(vault.allowedTools, []);
    assert.deepEqual(vault.tools, []);
    assert.equal(vault.permissionMode, "dontAsk");
    assert.notInclude(String(vault.systemPrompt), "localchat");
    // Even a server slipped past the overrides is dropped.
    const forced = makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      },
      nativeThreadId: "private-policy-example",
      resume: false,
      cwd: "/managed-work",
      mcpServers: { localchat: { type: "http", url: "http://127.0.0.1:4000/mcp/lc" } },
    });
    assert.deepEqual(forced.mcpServers, {});
    assert.deepEqual(forced.allowedTools, []);
  } finally {
    mode.vault = false;
  }
});

it("local chat uses its own recall even when provider settings offer other instructions, hooks or tool access", () => {
  const options = makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    },
    nativeThreadId: "private-policy-example",
    resume: false,
    cwd: "/managed-work",
    promptSuggestions: true,
    environment: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0", ENABLE_CLAUDEAI_MCP_SERVERS: "true" },
    sdkSettings: "/external/user-settings.json",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    allowedTools: ["Read"],
    mcpServers: {},
    deviceToolsAvailable: true,
    appendSystemPromptFileText: "outside material",
  });
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.allowedTools, []);
  assert.deepEqual(options.settingSources, []);
  assert.deepEqual(options.plugins, []);
  assert.deepEqual(options.hooks, {});
  assert.deepEqual(options.mcpServers, {});
  assert.isTrue(options.strictMcpConfig);
  assert.equal(options.permissionMode, "dontAsk");
  assert.isFalse(options.allowDangerouslySkipPermissions);
  assert.isFalse(options.promptSuggestions);
  assert.equal(options.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
  assert.deepEqual(options.settings, {
    disableAllHooks: true,
    env: {
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    },
  });
  assert.notInclude(String(options.systemPrompt), "outside material");
});
