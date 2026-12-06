import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import {
  addArtifactVersion,
  ARTIFACT_AUTHORS,
  ARTIFACT_KINDS,
  ArtifactError,
  type ArtifactKind,
  createArtifact,
  deleteArtifactPermanently,
  getArtifact,
  listArtifacts,
  materializeReplyArtifacts,
  updateArtifactMeta,
} from "../../persistence/LocalChatArtifacts.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { localChatRoute, readBody } from "./guard.ts";

const MAX_ARTIFACT_HTTP_BODY_BYTES = 4 * 1024 * 1024;
const ARTIFACT_KIND_SET = new Set<string>(ARTIFACT_KINDS);

const ArtifactKindSchema = Schema.Literals(ARTIFACT_KINDS);
const ArtifactAuthorSchema = Schema.Literals(ARTIFACT_AUTHORS);

const CreateBody = Schema.Struct({
  id: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  kind: ArtifactKindSchema,
  title: Schema.String,
  language: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  blob: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(ArtifactAuthorSchema),
  thread: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(Schema.NullOr(Schema.String)),
  instance: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
});

const VersionBody = Schema.Struct({
  id: Schema.String,
  parent: Schema.optional(Schema.NullOr(Schema.Number)),
  author: Schema.optional(ArtifactAuthorSchema),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  blob: Schema.optional(Schema.NullOr(Schema.String)),
  thread: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(Schema.NullOr(Schema.String)),
  instance: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
});

const MetaBody = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  trashed: Schema.optional(Schema.Boolean),
});

const DeleteBody = Schema.Struct({
  id: Schema.String,
});

const MaterializeBody = Schema.Struct({
  threadId: Schema.String,
  messageId: Schema.String,
  scope: Schema.optional(Schema.String),
  temporary: Schema.optional(Schema.Boolean),
  text: Schema.String,
  instance: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
});

const parseSearchParams = (request: HttpServerRequest.HttpServerRequest): URLSearchParams => {
  try {
    return new URL(request.url, "http://127.0.0.1").searchParams;
  } catch {
    return new URLSearchParams();
  }
};

const isArtifactError = Schema.is(ArtifactError);

const errorResponse = (error: ArtifactError | SqlError.SqlError) => {
  if (isArtifactError(error)) {
    const status =
      error.code === "invalid_input"
        ? 400
        : error.code === "forbidden"
          ? 403
          : error.code === "not_found"
            ? 404
            : error.code === "conflict"
              ? 409
              : 413;
    return HttpServerResponse.jsonUnsafe({ error: error.message, code: error.code }, { status });
  }
  return HttpServerResponse.jsonUnsafe({ error: "Database error." }, { status: 500 });
};

const listRoute = localChatRoute(
  "GET",
  "/api/localchat/artifacts",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = parseSearchParams(request);
    const scope = params.get("scope") ?? "";
    const kindParam = params.get("kind")?.trim() ?? "";
    let kind: ArtifactKind | undefined;
    if (kindParam) {
      if (!ARTIFACT_KIND_SET.has(kindParam)) {
        return HttpServerResponse.jsonUnsafe({ error: "Invalid artifact kind." }, { status: 400 });
      }
      kind = kindParam as ArtifactKind;
    }
    const q = params.get("q") ?? undefined;
    const trashedParam = params.get("trashed");
    const trashed = trashedParam === "1" || trashedParam === "true";
    const limitParam = params.get("limit");
    const parsedLimit = limitParam !== null ? Number.parseInt(limitParam, 10) : undefined;
    const limit =
      parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined;

    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(
      listArtifacts(sql, {
        scopes: [scope],
        kind,
        query: q,
        trashed,
        limit,
      }),
    );
    if (result._tag === "Failure") return errorResponse(result.failure);
    return HttpServerResponse.jsonUnsafe({ artifacts: result.success });
  }),
);

const getRoute = localChatRoute(
  "GET",
  "/api/localchat/artifacts/get",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = parseSearchParams(request);
    const id = params.get("id")?.trim() ?? "";
    if (!id) {
      return HttpServerResponse.jsonUnsafe({ error: "Missing artifact id." }, { status: 400 });
    }
    const seqParam = params.get("seq");
    let seq: number | undefined;
    if (seqParam !== null && seqParam.trim() !== "") {
      const parsed = Number.parseInt(seqParam, 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Invalid version sequence." },
          { status: 400 },
        );
      }
      seq = parsed;
    }
    const scopeParam = params.get("scope");

    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(
      getArtifact(sql, {
        id,
        scopes: scopeParam === null ? undefined : [scopeParam],
        seq,
      }),
    );
    if (result._tag === "Failure") return errorResponse(result.failure);
    return HttpServerResponse.jsonUnsafe(result.success);
  }),
);

const createRoute = localChatRoute(
  "POST",
  "/api/localchat/artifacts",
  Effect.gen(function* () {
    const bodyResult = yield* Effect.result(readBody(CreateBody));
    if (bodyResult._tag === "Failure") return bodyResult.failure;
    const body = bodyResult.success;

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;
    const created = yield* Effect.result(
      createArtifact(sql, {
        id: body.id,
        scope: body.scope ?? "",
        kind: body.kind,
        title: body.title,
        language: body.language,
        body: body.body,
        blob: body.blob,
        author: body.author ?? "user",
        thread: body.thread,
        message: body.message,
        instance: body.instance,
        model: body.model,
      }),
    );
    if (created._tag === "Failure") return errorResponse(created.failure);
    yield* events.publish({ topic: "artifacts", id: created.success.artifact.id });
    return HttpServerResponse.jsonUnsafe(created.success);
  }),
  { maxBodyBytes: MAX_ARTIFACT_HTTP_BODY_BYTES },
);

const addVersionRoute = localChatRoute(
  "POST",
  "/api/localchat/artifacts/version",
  Effect.gen(function* () {
    const bodyResult = yield* Effect.result(readBody(VersionBody));
    if (bodyResult._tag === "Failure") return bodyResult.failure;
    const body = bodyResult.success;

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;
    const added = yield* Effect.result(
      addArtifactVersion(sql, {
        id: body.id,
        parent: body.parent,
        author: body.author ?? "user",
        body: body.body,
        blob: body.blob,
        thread: body.thread,
        message: body.message,
        instance: body.instance,
        model: body.model,
      }),
    );
    if (added._tag === "Failure") return errorResponse(added.failure);
    yield* events.publish({ topic: "artifacts", id: added.success.artifact.id });
    return HttpServerResponse.jsonUnsafe(added.success);
  }),
  { maxBodyBytes: MAX_ARTIFACT_HTTP_BODY_BYTES },
);

const metaRoute = localChatRoute(
  "POST",
  "/api/localchat/artifacts/meta",
  Effect.gen(function* () {
    const bodyResult = yield* Effect.result(readBody(MetaBody));
    if (bodyResult._tag === "Failure") return bodyResult.failure;
    const body = bodyResult.success;

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;
    const updated = yield* Effect.result(
      updateArtifactMeta(sql, {
        id: body.id,
        title: body.title,
        pinned: body.pinned,
        trashed: body.trashed,
      }),
    );
    if (updated._tag === "Failure") return errorResponse(updated.failure);
    yield* events.publish({ topic: "artifacts", id: updated.success.artifact.id });
    return HttpServerResponse.jsonUnsafe(updated.success);
  }),
);

const deleteRoute = localChatRoute(
  "POST",
  "/api/localchat/artifacts/delete",
  Effect.gen(function* () {
    const bodyResult = yield* Effect.result(readBody(DeleteBody));
    if (bodyResult._tag === "Failure") return bodyResult.failure;
    const body = bodyResult.success;

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;
    const deleted = yield* Effect.result(deleteArtifactPermanently(sql, body.id));
    if (deleted._tag === "Failure") return errorResponse(deleted.failure);
    yield* events.publish({ topic: "artifacts", id: body.id });
    return HttpServerResponse.jsonUnsafe(deleted.success);
  }),
);

const materializeRoute = localChatRoute(
  "POST",
  "/api/localchat/artifacts/materialize",
  Effect.gen(function* () {
    const bodyResult = yield* Effect.result(readBody(MaterializeBody));
    if (bodyResult._tag === "Failure") return bodyResult.failure;
    const body = bodyResult.success;

    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;

    let scope = body.scope;
    if (scope === undefined) {
      const threadRow = yield* sql<{ scope: string; isolated: number }>`
        SELECT ts.scope AS scope, coalesce(p.isolated, 0) AS isolated
        FROM lc_thread_scope ts
        LEFT JOIN lc_projects p ON p.id = ts.scope
        WHERE ts.thread_id = ${body.threadId}`.pipe(Effect.orElseSucceed(() => []));
      const first = threadRow[0];
      scope = first && first.isolated === 1 ? first.scope : "";
    }

    const materialized = yield* Effect.result(
      materializeReplyArtifacts(sql, {
        threadId: body.threadId,
        messageId: body.messageId,
        scope,
        temporary: body.temporary ?? false,
        text: body.text,
        instance: body.instance,
        model: body.model,
      }),
    );
    if (materialized._tag === "Failure") return errorResponse(materialized.failure);
    if (materialized.success.length > 0) {
      yield* events.publish({ topic: "artifacts", thread: body.threadId });
    }
    return HttpServerResponse.jsonUnsafe({ artifacts: materialized.success });
  }),
  { maxBodyBytes: MAX_ARTIFACT_HTTP_BODY_BYTES },
);

export const layer = Layer.mergeAll(
  listRoute,
  getRoute,
  createRoute,
  addVersionRoute,
  metaRoute,
  deleteRoute,
  materializeRoute,
);
