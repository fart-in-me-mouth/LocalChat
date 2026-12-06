import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../../mcp/McpInvocationContext.ts";
import { localChatTool } from "../core/tools.ts";

const SourceSearchHitSchema = Schema.Struct({
  ref: Schema.String,
  fileId: Schema.String,
  fileName: Schema.String,
  page: Schema.NullOr(Schema.Number),
  heading: Schema.NullOr(Schema.String),
  excerpt: Schema.String,
});

const SourcesSearchTool = Tool.make("lc_sources_search", {
  ...localChatTool,
  description:
    "Search readable project and chat source documents by keyword or phrase. Returns ranked matching passages with citation references (e.g. S1) and page numbers.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
    fileId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  }),
  success: Schema.Struct({
    hits: Schema.Array(SourceSearchHitSchema),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SourceChunkSchema = Schema.Struct({
  seq: Schema.Number,
  page: Schema.NullOr(Schema.Number),
  heading: Schema.NullOr(Schema.String),
  body: Schema.String,
});

const SourcesReadTool = Tool.make("lc_sources_read", {
  ...localChatTool,
  description:
    "Read sequential text chunks from a readable project or chat source document. Use nextSeq to paginate through long files.",
  parameters: Schema.Struct({
    fileId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    startSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    count: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  }),
  success: Schema.Struct({
    fileId: Schema.String,
    fileName: Schema.String,
    pages: Schema.NullOr(Schema.Number),
    chunks: Schema.Array(SourceChunkSchema),
    nextSeq: Schema.NullOr(Schema.Number),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SourcesToolkit = Toolkit.make(SourcesSearchTool, SourcesReadTool);
