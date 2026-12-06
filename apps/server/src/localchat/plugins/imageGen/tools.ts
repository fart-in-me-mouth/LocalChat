import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatTool } from "../../mcp/toolkits/core/tools.ts";
import { IMAGE_GEN_SIZES } from "./service.ts";

const CreateImageTool = Tool.make("lc_create_image", {
  ...localChatTool,
  dependencies: [
    ...localChatTool.dependencies,
    LocalChatSecrets.LocalChatSecrets,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
  description:
    "Generate a PNG image from a text prompt, save it to Space -> Images, and return the local image URL and markdown snippet to embed in your reply.",
  parameters: Schema.Struct({
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    size: Schema.optionalKey(Schema.Literals(IMAGE_GEN_SIZES)),
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  }),
  success: Schema.Struct({
    artifactId: Schema.String,
    title: Schema.String,
    imageUrl: Schema.String,
    markdown: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ImageGenToolkit = Toolkit.make(CreateImageTool);
