import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../config.ts";
import * as McpHttpServer from "../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { getPlugin, isPluginEnabled } from "../../../persistence/LocalChatPlugins.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import * as LocalChatToolContext from "../../mcp/LocalChatToolContext.ts";
import {
  IMAGE_GEN_PLUGIN_ID,
  type ImageGenError,
  type ImageGenRuntimeDeps,
  generateImage,
  normalizeImageGenBackend,
} from "./service.ts";
import { ImageGenToolkit } from "./tools.ts";

const mapImageGenError = (error: ImageGenError): OrchestratorMcpFailure =>
  new OrchestratorMcpFailure({
    code:
      error.code === "not_configured" ||
      error.code === "opt_in_required" ||
      error.code === "vault_denied" ||
      error.code === "isolated_denied"
        ? "capability_denied"
        : "orchestration_error",
    message: error.message,
  });

const makeImageGenHandlers = (deps: ImageGenRuntimeDeps = {}) =>
  McpToolAccess.toLayer(ImageGenToolkit, {
    lc_create_image: McpToolAccess.localChat(({ prompt, size, title }) =>
      Effect.gen(function* () {
        const context = yield* LocalChatToolContext.requireNetwork;
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;
        const events = yield* LocalChatEvents.LocalChatEvents;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const enabled = yield* isPluginEnabled(sql, IMAGE_GEN_PLUGIN_ID).pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not check whether Image Generation plugin is enabled.",
              }),
          ),
        );
        if (!enabled) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Image Generation plugin is turned off. Ask the user to enable and configure it in Plugins.",
          });
        }

        // This backend hands the prompt to a Codex agent on this computer rather than to an image
        // API, and the prompt is written by a model that may have read untrusted text. The user
        // sees it first, every time unless they chose "Always allow".
        const plugin = yield* getPlugin(sql, secrets, IMAGE_GEN_PLUGIN_ID).pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not read the Image Generation settings.",
              }),
          ),
        );
        if (
          normalizeImageGenBackend(plugin.config.backend ?? plugin.config.provider) ===
          "codex-subscription"
        ) {
          const confirm = yield* LocalChatConfirm.LocalChatConfirm;
          const decision = yield* confirm.request({
            threadId: context.threadId,
            plugin: IMAGE_GEN_PLUGIN_ID,
            tool: "lc_create_image",
            title: "Create this image with your ChatGPT subscription?",
            summary: prompt.slice(0, 160),
            details: { prompt, ...(size !== undefined ? { size } : {}) },
          });
          if (decision !== "accepted")
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                decision === "declined"
                  ? "The user declined creating this image. No image was created."
                  : "Confirmation expired before creating this image. No image was created.",
            });
        }

        const result = yield* generateImage(
          { sql, secrets, events, config, fs, path },
          {
            prompt,
            ...(size !== undefined ? { size } : {}),
            ...(title !== undefined ? { title } : {}),
            threadId: context.threadId,
            scope: context.scope,
            isolated: context.isolated,
          },
          deps,
        ).pipe(Effect.mapError(mapImageGenError));

        return {
          artifactId: result.artifactId,
          title: result.title,
          imageUrl: result.imageUrl,
          markdown: result.markdown,
        };
      }),
    ),
  });

export const makeImageGenMcpLayer = (deps: ImageGenRuntimeDeps = {}) =>
  McpHttpServer.toolkitRegistration(ImageGenToolkit, makeImageGenHandlers(deps));

export const imageGenMcpLayer = makeImageGenMcpLayer();
