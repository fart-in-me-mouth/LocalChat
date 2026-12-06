import * as Layer from "effect/Layer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import * as ArtifactTools from "./toolkits/artifacts/handlers.ts";
import * as CoreTools from "./toolkits/core/handlers.ts";
import * as PluginTools from "./toolkits/plugins/handlers.ts";
import * as SourceTools from "./toolkits/sources/handlers.ts";

/** Every tool LocalChat offers a provider, served at `/mcp/lc`. */
export const layer = McpHttpServer.layerLocalChat(
  Layer.mergeAll(CoreTools.layer, SourceTools.layer, ArtifactTools.layer, PluginTools.layer).pipe(
    Layer.provide(ToolFailures.layer),
  ),
);
