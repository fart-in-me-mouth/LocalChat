import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { ArtifactError, createArtifact } from "../../persistence/LocalChatArtifacts.ts";
import { requestUrl } from "../../requestUrl.ts";
import {
  buildProjectExportBundle,
  ProjectExportError,
  type ProjectExportFormat,
} from "../exports/projectExport.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { localChatRoute, readBody } from "./guard.ts";

const SpaceTargetBody = Schema.Struct({
  title: Schema.String,
  initialBody: Schema.optional(Schema.String),
});

const isArtifactError = Schema.is(ArtifactError);
const isProjectExportError = Schema.is(ProjectExportError);

const defaultBriefingBody = (title: string) =>
  [
    `# ${title}`,
    "",
    "_Living Space page automatically maintained by a scheduled task._",
    "",
    "## Latest Update",
    "",
    "_Awaiting the first scheduled run._",
    "",
  ].join("\n");

const createSpaceTargetRoute = localChatRoute(
  "POST",
  "/api/localchat/scheduled/space-target",
  Effect.gen(function* () {
    const bodyResult = yield* Effect.result(readBody(SpaceTargetBody));
    if (bodyResult._tag === "Failure") return bodyResult.failure;

    const title = bodyResult.success.title.trim();
    if (!title) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Provide a title for the Space page." },
        { status: 400 },
      );
    }

    const initialBody =
      bodyResult.success.initialBody !== undefined && bodyResult.success.initialBody.trim() !== ""
        ? bodyResult.success.initialBody
        : defaultBriefingBody(title);

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const created = yield* Effect.result(
      createArtifact(sql, {
        scope: "",
        kind: "page",
        title,
        language: "markdown",
        body: initialBody,
        author: "user",
      }),
    );

    if (created._tag === "Failure") {
      if (isArtifactError(created.failure)) {
        const status =
          created.failure.code === "invalid_input"
            ? 400
            : created.failure.code === "conflict"
              ? 409
              : 413;
        return HttpServerResponse.jsonUnsafe(
          { error: created.failure.message, code: created.failure.code },
          { status },
        );
      }
      return HttpServerResponse.jsonUnsafe({ error: "Database error." }, { status: 500 });
    }

    yield* events.publish({ topic: "artifacts", id: created.success.artifact.id });

    return HttpServerResponse.jsonUnsafe({
      artifactId: created.success.artifact.id,
      title: created.success.artifact.title,
    });
  }),
);

const exportProjectRoute = localChatRoute(
  "GET",
  "/api/localchat/scheduled/export-project",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const scope = url?.searchParams.get("scope")?.trim() ?? "";
    const formatParam = (url?.searchParams.get("format") ?? "markdown").trim().toLowerCase();

    if (!scope) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Missing required project scope." },
        { status: 400 },
      );
    }

    if (formatParam !== "markdown" && formatParam !== "zip") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Invalid export format. Use 'markdown' or 'zip'." },
        { status: 400 },
      );
    }
    const format: ProjectExportFormat = formatParam;

    const sql = yield* SqlClient.SqlClient;
    const bundleResult = yield* Effect.result(buildProjectExportBundle(sql, { scope, format }));

    if (bundleResult._tag === "Failure") {
      if (isProjectExportError(bundleResult.failure)) {
        const status = bundleResult.failure.code === "not_found" ? 404 : 400;
        return HttpServerResponse.jsonUnsafe({ error: bundleResult.failure.message }, { status });
      }
      return HttpServerResponse.jsonUnsafe({ error: "Failed to export project." }, { status: 500 });
    }

    const bundle = bundleResult.success;
    const safeFilename = bundle.filename.replace(/[^a-zA-Z0-9._-]/g, "-");

    return HttpServerResponse.uint8Array(bundle.content, {
      status: 200,
      headers: {
        "content-type": bundle.mimeType,
        "content-disposition": `attachment; filename="${safeFilename}"`,
      },
    });
  }),
);

export const layer = Layer.mergeAll(createSpaceTargetRoute, exportProjectRoute);
