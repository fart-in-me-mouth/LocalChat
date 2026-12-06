import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../../mcp/McpInvocationContext.ts";
import * as LocalChatSecrets from "../../../LocalChatSecrets.ts";
import { localChatTool } from "../core/tools.ts";

export const WebSearchResultItemSchema = Schema.Struct({
  index: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  domain: Schema.String,
  snippet: Schema.String,
});

const WebSearchTool = Tool.make("lc_web_search", {
  ...localChatTool,
  dependencies: [...localChatTool.dependencies, LocalChatSecrets.LocalChatSecrets],
  description:
    "Search the web for real-time news, documentation, and web pages when Web search is enabled for this chat and current/external info is needed. Returns indexed results you can cite inline as [1], [2], etc.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
    maxResults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
  }),
  success: Schema.Struct({
    provider: Schema.String,
    warning: Schema.optionalKey(Schema.String),
    results: Schema.Array(WebSearchResultItemSchema),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WebFetchTool = Tool.make("lc_web_fetch", {
  ...localChatTool,
  dependencies: [...localChatTool.dependencies, LocalChatSecrets.LocalChatSecrets],
  description:
    "Fetch and extract readable text from a public http(s) web page when Web search is enabled for this chat. Use offset to paginate through long pages.",
  parameters: Schema.Struct({
    url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    maxChars: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 6500 })),
    ),
  }),
  success: Schema.Struct({
    url: Schema.String,
    title: Schema.String,
    excerpt: Schema.String,
    totalChars: Schema.Int,
    nextOffset: Schema.NullOr(Schema.Int),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DataDescribeTool = Tool.make("lc_data_describe", {
  ...localChatTool,
  dependencies: [...localChatTool.dependencies, FileSystem.FileSystem],
  description:
    "List available CSV/JSON tabular source files in scope (when fileId is omitted), or inspect a dataset's columns, inferred SQLite types, row count, and sample rows.",
  parameters: Schema.Struct({
    fileId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  }),
  success: Schema.Struct({
    files: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          mime: Schema.String,
          bytes: Schema.Number,
          scope: Schema.String,
          createdAt: Schema.String,
        }),
      ),
    ),
    file: Schema.optionalKey(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        mime: Schema.String,
        bytes: Schema.Number,
      }),
    ),
    table: Schema.optionalKey(Schema.String),
    columns: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          name: Schema.String,
          type: Schema.String,
        }),
      ),
    ),
    rowCount: Schema.optionalKey(Schema.Int),
    sampleRows: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
    hint: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DataQueryTool = Tool.make("lc_data_query", {
  ...localChatTool,
  dependencies: [...localChatTool.dependencies, FileSystem.FileSystem],
  description:
    'Run a read-only SQLite SELECT or WITH query against table "data" loaded from a CSV or JSON source file in scope.',
  parameters: Schema.Struct({
    fileId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    sql: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
    maxRows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    fileId: Schema.String,
    columns: Schema.Array(Schema.String),
    rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    rowCount: Schema.Int,
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PluginsToolkit = Toolkit.make(
  WebSearchTool,
  WebFetchTool,
  DataDescribeTool,
  DataQueryTool,
);
