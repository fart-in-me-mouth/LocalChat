import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import * as ServerConfig from "../../config.ts";
import {
  getProjectFolderMeta,
  ingestSource,
  listSources,
  readSourcePreview,
  removeSources,
  retrieveSourcesForTurn,
  searchSourceChunks,
  SourceInputError,
  updateProjectMeta,
} from "../../persistence/LocalChatSources.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import * as LocalChatToolContext from "../mcp/LocalChatToolContext.ts";
import { localChatRoute, readBody } from "./guard.ts";

const MAX_UPLOAD_BODY_BYTES = 25 * 1024 * 1024;
const isSourceInputError = Schema.is(SourceInputError);

const UploadBody = Schema.Struct({
  scope: Schema.String,
  name: Schema.String,
  mime: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.Literals(["upload", "attachment", "url", "drive", "artifact"])),
  originRef: Schema.optional(Schema.NullOr(Schema.String)),
  text: Schema.optional(Schema.String),
  dataBase64: Schema.optional(Schema.String),
  extractedPages: Schema.optional(
    Schema.Array(
      Schema.Struct({
        page: Schema.NullOr(Schema.Number),
        text: Schema.String,
      }),
    ),
  ),
});

const DeleteBody = Schema.Struct({
  ids: Schema.Array(Schema.String),
});

const SearchBody = Schema.Struct({
  scope: Schema.String,
  query: Schema.String,
  fileId: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number),
});

const ProjectMetaBody = Schema.Struct({
  scope: Schema.String,
  title: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  isolated: Schema.optional(Schema.Boolean),
  spaceAccess: Schema.optional(Schema.Literals(["own", "all"])),
});

const parseOptionalInt = (raw: string | null): number | undefined => {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const listRoute = localChatRoute(
  "GET",
  "/api/localchat/sources",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const scope = url?.searchParams.get("scope") ?? "";
    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(listSources(sql, [scope]));
    if (result._tag === "Failure") return HttpServerResponse.empty({ status: 500 });
    return HttpServerResponse.jsonUnsafe({ files: result.success });
  }),
);

const uploadRoute = localChatRoute(
  "POST",
  "/api/localchat/sources/upload",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(UploadBody));
    if (body._tag === "Failure") return body.failure;

    const sql = yield* SqlClient.SqlClient;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const events = yield* LocalChatEvents.LocalChatEvents;
    const documentText = yield* Effect.serviceOption(DocumentText.DocumentText);

    const data =
      body.success.dataBase64 !== undefined
        ? Uint8Array.from(Buffer.from(body.success.dataBase64, "base64"))
        : undefined;

    const extractDocumentText = Option.isSome(documentText)
      ? (filePath: string) =>
          documentText.value
            .ensure(filePath)
            .pipe(
              Effect.flatMap((sidecar) =>
                sidecar === undefined
                  ? Effect.undefined
                  : fs.readFileString(sidecar).pipe(Effect.orElseSucceed(() => undefined)),
              ),
            )
      : undefined;

    const result = yield* Effect.result(
      ingestSource(sql, {
        scope: body.success.scope,
        name: body.success.name,
        mime: body.success.mime ?? "application/octet-stream",
        origin: body.success.origin ?? "upload",
        originRef: body.success.originRef ?? null,
        text: body.success.text,
        data,
        extractedPages: body.success.extractedPages,
        storageDir: path.join(config.stateDir, "localchat-sources"),
        fs,
        pathService: path,
        extractDocumentText,
      }),
    );

    if (result._tag === "Failure") {
      if (isSourceInputError(result.failure)) {
        return HttpServerResponse.jsonUnsafe({ error: result.failure.message }, { status: 400 });
      }
      return HttpServerResponse.empty({ status: 500 });
    }

    const file = result.success;
    yield* events.publish({
      topic: "sources",
      id: file.id,
      data: { scope: file.scope },
    });
    return HttpServerResponse.jsonUnsafe({ file });
  }),
  { maxBodyBytes: MAX_UPLOAD_BODY_BYTES },
);

const deleteRoute = localChatRoute(
  "POST",
  "/api/localchat/sources/delete",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(DeleteBody));
    if (body._tag === "Failure") return body.failure;

    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const result = yield* Effect.result(removeSources(sql, body.success.ids));
    if (result._tag === "Failure") return HttpServerResponse.empty({ status: 500 });

    for (const storedPath of result.success.paths) {
      yield* fs.remove(storedPath, { force: true }).pipe(Effect.ignore);
      yield* fs.remove(`${storedPath}.txt`, { force: true }).pipe(Effect.ignore);
    }

    yield* events.publish({ topic: "sources" });
    return HttpServerResponse.jsonUnsafe({ removed: result.success.removed });
  }),
);

const searchRoute = localChatRoute(
  "POST",
  "/api/localchat/sources/search",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(SearchBody));
    if (body._tag === "Failure") return body.failure;

    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(
      searchSourceChunks(sql, {
        scopes: [body.success.scope],
        query: body.success.query,
        fileId: body.success.fileId,
        limit: body.success.limit,
      }),
    );
    if (result._tag === "Failure") return HttpServerResponse.empty({ status: 500 });
    return HttpServerResponse.jsonUnsafe({ hits: result.success });
  }),
);

const readRoute = localChatRoute(
  "GET",
  "/api/localchat/sources/read",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const fileId = url?.searchParams.get("fileId")?.trim() ?? "";
    if (!fileId) return HttpServerResponse.empty({ status: 400 });

    const page = parseOptionalInt(url?.searchParams.get("page") ?? null);
    const seq = parseOptionalInt(url?.searchParams.get("seq") ?? null);
    const count = parseOptionalInt(url?.searchParams.get("count") ?? null);

    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(readSourcePreview(sql, { fileId, page, seq, count }));
    if (result._tag === "Failure") return HttpServerResponse.empty({ status: 500 });
    if (result.success === null) return HttpServerResponse.empty({ status: 404 });
    return HttpServerResponse.jsonUnsafe(result.success);
  }),
);

// The `[S#]` numbering a chat's model was given, so a citation in its reply opens the right file.
const refsRoute = localChatRoute(
  "GET",
  "/api/localchat/sources/refs",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const threadId =
      Option.getOrUndefined(requestUrl(request))?.searchParams.get("threadId")?.trim() ?? "";
    if (!threadId) return HttpServerResponse.empty({ status: 400 });
    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(
      LocalChatToolContext.forThread(threadId).pipe(
        Effect.flatMap((context) =>
          retrieveSourcesForTurn(sql, {
            scopes: LocalChatToolContext.readableSourceScopes(context),
            query: "",
          }),
        ),
      ),
    );
    return HttpServerResponse.jsonUnsafe({
      files: result._tag === "Success" ? result.success.files : [],
    });
  }),
);

const getProjectMetaRoute = localChatRoute(
  "GET",
  "/api/localchat/sources/project-meta",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const scope = url?.searchParams.get("scope")?.trim() ?? "";
    if (!scope) return HttpServerResponse.empty({ status: 400 });

    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(getProjectFolderMeta(sql, scope));
    if (result._tag === "Failure") return HttpServerResponse.empty({ status: 500 });
    return HttpServerResponse.jsonUnsafe(result.success);
  }),
);

const updateProjectMetaRoute = localChatRoute(
  "POST",
  "/api/localchat/sources/project-meta",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(ProjectMetaBody));
    if (body._tag === "Failure") return body.failure;

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const result = yield* Effect.result(updateProjectMeta(sql, body.success));
    if (result._tag === "Failure") {
      if (isSourceInputError(result.failure)) {
        return HttpServerResponse.jsonUnsafe({ error: result.failure.message }, { status: 400 });
      }
      return HttpServerResponse.empty({ status: 500 });
    }

    yield* events.publish({ topic: "library", id: body.success.scope });
    return HttpServerResponse.jsonUnsafe({ meta: result.success });
  }),
);

export const layer = Layer.mergeAll(
  listRoute,
  uploadRoute,
  deleteRoute,
  searchRoute,
  readRoute,
  refsRoute,
  getProjectMetaRoute,
  updateProjectMetaRoute,
);
