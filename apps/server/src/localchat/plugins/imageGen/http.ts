import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import * as ServerConfig from "../../../config.ts";
import { getArtifact } from "../../../persistence/LocalChatArtifacts.ts";
import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatRoute, readBody } from "../../http/guard.ts";
import {
  IMAGE_BLOB_ROUTE_PATH,
  IMAGE_GEN_BACKENDS,
  IMAGE_GEN_PLUGIN_ID,
  IMAGE_GEN_SECRET_NAME,
  resolveSafeImageBlobPath,
  saveImageGenPluginRow,
} from "./service.ts";

const parseSearchParams = (request: HttpServerRequest.HttpServerRequest): URLSearchParams => {
  try {
    return new URL(request.url, "http://127.0.0.1").searchParams;
  } catch {
    return new URLSearchParams();
  }
};

const ImageGenConfigBody = Schema.Struct({
  backend: Schema.Literals(IMAGE_GEN_BACKENDS),
  apiKey: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))),
  clearKey: Schema.optionalKey(Schema.Boolean),
  optInConfirmed: Schema.optionalKey(Schema.Boolean),
});

export const makeImageGenHttpLayer = () => {
  const imageBlobRoute = localChatRoute(
    "GET",
    IMAGE_BLOB_ROUTE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = parseSearchParams(request);
      const rawId = params.get("id")?.trim() ?? "";

      const pathSvc = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;

      // Reject empty or path-traversal IDs before touching the database or disk.
      if (resolveSafeImageBlobPath(pathSvc, config.stateDir, rawId, null) === null) {
        return HttpServerResponse.jsonUnsafe({ error: "Invalid artifact id." }, { status: 400 });
      }

      const detailResult = yield* Effect.result(getArtifact(sql, { id: rawId }));
      if (detailResult._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { error: "Image artifact not found." },
          { status: 404 },
        );
      }
      const { artifact, version } = detailResult.success;
      if (artifact.kind !== "image" || artifact.trashedAt !== null || version.blob === null) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Artifact is not a stored image." },
          { status: 404 },
        );
      }

      const safePath = resolveSafeImageBlobPath(
        pathSvc,
        config.stateDir,
        artifact.id,
        version.blob,
      );
      if (safePath === null) {
        return HttpServerResponse.jsonUnsafe({ error: "Forbidden image path." }, { status: 403 });
      }

      const bytesResult = yield* Effect.result(fs.readFile(safePath));
      if (bytesResult._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { error: "Image file not found on disk." },
          { status: 404 },
        );
      }

      return HttpServerResponse.uint8Array(bytesResult.success, {
        status: 200,
        contentType: "image/png",
        headers: {
          "x-content-type-options": "nosniff",
        },
      });
    }),
  );

  const configRoute = localChatRoute(
    "POST",
    "/api/localchat/plugins/image-gen/config",
    Effect.gen(function* () {
      const body = yield* Effect.result(readBody(ImageGenConfigBody));
      if (body._tag === "Failure") return body.failure;

      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const { backend, apiKey, clearKey, optInConfirmed } = body.success;

      if (backend === "codex-subscription" && optInConfirmed !== true) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Confirm opt-in before enabling ChatGPT Subscription image generation." },
          { status: 400 },
        );
      }

      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          if (clearKey === true) {
            yield* secrets.remove(IMAGE_GEN_SECRET_NAME).pipe(Effect.ignore);
          } else if (apiKey !== undefined && apiKey.trim().length > 0) {
            yield* secrets.set(IMAGE_GEN_SECRET_NAME, Redacted.make(apiKey.trim()));
          }

          const hasKey = (yield* secrets.status(IMAGE_GEN_SECRET_NAME)) === "ok";
          const isReady = backend === "codex-subscription" ? optInConfirmed === true : hasKey;

          yield* saveImageGenPluginRow(sql, {
            enabled: isReady,
            status: isReady ? "ready" : "setup",
            config: {
              backend,
              provider: backend,
              optInConfirmed: backend === "codex-subscription" ? optInConfirmed === true : false,
            },
            error: null,
          });

          return yield* getPlugin(sql, secrets, IMAGE_GEN_PLUGIN_ID);
        }),
      );

      if (outcome._tag === "Failure") {
        const message =
          outcome.failure instanceof Error
            ? outcome.failure.message
            : "Could not save configuration.";
        return HttpServerResponse.jsonUnsafe({ error: message }, { status: 500 });
      }

      yield* events.publish({ topic: "plugins", id: IMAGE_GEN_PLUGIN_ID });
      return HttpServerResponse.jsonUnsafe({ ok: true, plugin: outcome.success });
    }),
    { vault: "refuse" },
  );

  return Layer.mergeAll(imageBlobRoute, configRoute);
};

export const imageGenHttpLayer = makeImageGenHttpLayer();
