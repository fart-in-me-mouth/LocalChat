import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatTool } from "../../mcp/toolkits/core/tools.ts";

const customMcpToolDeps = [...localChatTool.dependencies, LocalChatSecrets.LocalChatSecrets];

const DiscoveredToolSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
});

const CustomListTool = Tool.make("lcx_custom_list", {
  ...localChatTool,
  dependencies: customMcpToolDeps,
  description:
    "List enabled user-added Personal MCP plugins and their discovered tools, descriptions, and input schemas.",
  // An empty Struct serializes as anyOf [object, array] which MCP rejects; keep an optional filter.
  parameters: Schema.Struct({
    pluginId: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    ),
  }),
  success: Schema.Struct({
    plugins: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        description: Schema.String,
        status: Schema.String,
        tools: Schema.Array(DiscoveredToolSchema),
      }),
    ),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CustomCallTool = Tool.make("lcx_custom_call", {
  ...localChatTool,
  dependencies: customMcpToolDeps,
  description:
    "Invoke a tool on an enabled Personal MCP plugin. Always requests user confirmation (or uses a saved Always Allow grant) before calling the external MCP server.",
  parameters: Schema.Struct({
    pluginId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    toolName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    argumentsJson: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
  }),
  success: Schema.Struct({
    confirmed: Schema.Boolean,
    decision: Schema.String,
    pluginId: Schema.String,
    toolName: Schema.String,
    isError: Schema.optionalKey(Schema.Boolean),
    contentText: Schema.optionalKey(Schema.String),
    truncated: Schema.optionalKey(Schema.Boolean),
    message: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CustomMcpToolkit = Toolkit.make(CustomListTool, CustomCallTool);
