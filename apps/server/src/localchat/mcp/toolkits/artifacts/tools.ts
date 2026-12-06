import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../../mcp/McpInvocationContext.ts";
import { ARTIFACT_KINDS } from "../../../../persistence/LocalChatArtifacts.ts";
import { localChatTool } from "../core/tools.ts";

const ArtifactKindSchema = Schema.Literals(ARTIFACT_KINDS);

const ArtifactListItemSchema = Schema.Struct({
  id: Schema.String,
  kind: ArtifactKindSchema,
  title: Schema.String,
  language: Schema.NullOr(Schema.String),
  head: Schema.Number,
  bytes: Schema.Number,
  updatedAt: Schema.String,
});

const ArtifactListTool = Tool.make("lc_artifact_list", {
  ...localChatTool,
  description:
    "List artifacts in the current Space (or isolated project). Creation streams inline in fenced reply blocks; use this to find existing artifacts to read or patch.",
  parameters: Schema.Struct({
    kind: Schema.optionalKey(ArtifactKindSchema),
    query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
  }),
  success: Schema.Struct({
    artifacts: Schema.Array(ArtifactListItemSchema),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArtifactReadTool = Tool.make("lc_artifact_read", {
  ...localChatTool,
  description:
    "Read a slice of an existing artifact's current version (paginated up to 7,500 characters). Pass nextOffset to continue reading.",
  parameters: Schema.Struct({
    artifactId: Schema.String.check(Schema.isMaxLength(200)),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7500 }))),
  }),
  success: Schema.Struct({
    artifactId: Schema.String,
    title: Schema.String,
    kind: ArtifactKindSchema,
    language: Schema.NullOr(Schema.String),
    seq: Schema.Number,
    totalChars: Schema.Number,
    offset: Schema.Number,
    content: Schema.String,
    nextOffset: Schema.NullOr(Schema.Number),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArtifactPatchTool = Tool.make("lc_artifact_patch", {
  ...localChatTool,
  description:
    "Apply a targeted search-and-replace edit to an existing artifact, creating a new version revision.",
  parameters: Schema.Struct({
    artifactId: Schema.String.check(Schema.isMaxLength(200)),
    oldString: Schema.String.check(Schema.isMinLength(1)),
    newString: Schema.String,
  }),
  success: Schema.Struct({
    artifactId: Schema.String,
    seq: Schema.Number,
    bytes: Schema.Number,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ArtifactsToolkit = Toolkit.make(ArtifactListTool, ArtifactReadTool, ArtifactPatchTool);
