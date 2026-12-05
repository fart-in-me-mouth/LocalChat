import { ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { makeClaudeQueryOptions } from "./ClaudeAdapterV2.ts";

vi.mock("@t3tools/provider-core/server/localChatMode", () => ({
  localChatDesktop: true,
  localChatVault: false,
}));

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
