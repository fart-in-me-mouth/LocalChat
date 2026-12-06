import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as McpHttpServer from "../../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../../mcp/McpToolAccess.ts";
import {
  ArtifactError,
  getArtifact,
  listArtifacts,
  patchArtifact,
} from "../../../../persistence/LocalChatArtifacts.ts";
import * as LocalChatEvents from "../../../LocalChatEvents.ts";
import * as LocalChatToolContext from "../../LocalChatToolContext.ts";
import { ArtifactsToolkit } from "./tools.ts";

const MAX_READ_CHARS = 7500;
const MAX_READ_BYTES = 7500;
const MAX_LIST_BYTES = 7500;

const isArtifactError = Schema.is(ArtifactError);

const entryByteLength = (entry: unknown) => Buffer.byteLength(JSON.stringify(entry), "utf8") + 1;

const toMcpFailure = (error: ArtifactError | SqlError.SqlError): OrchestratorMcpFailure => {
  if (isArtifactError(error)) {
    const code = error.code === "forbidden" ? "capability_denied" : "invalid_request";
    return new OrchestratorMcpFailure({ code, message: error.message });
  }
  return new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "LocalChat could not access artifacts right now. Try again.",
  });
};

const sliceByUtf8Budget = (
  text: string,
  offset: number,
  maxChars: number,
  maxBytes: number,
): { readonly content: string; readonly nextOffset: number | null } => {
  const start = Math.max(0, Math.min(offset, text.length));
  const initialEnd = Math.min(text.length, start + Math.max(1, Math.min(maxChars, MAX_READ_CHARS)));
  let end = initialEnd;
  let content = text.slice(start, end);
  while (end > start && Buffer.byteLength(content, "utf8") > maxBytes) {
    end = Math.max(start + 1, Math.floor(start + (end - start) * 0.75));
    content = text.slice(start, end);
  }
  return {
    content,
    nextOffset: end < text.length ? end : null,
  };
};

const handlers = McpToolAccess.toLayer(ArtifactsToolkit, {
  lc_artifact_list: McpToolAccess.localChat(({ kind, query, limit }) =>
    Effect.gen(function* () {
      const ctx = yield* LocalChatToolContext.current;
      const sql = yield* SqlClient.SqlClient;
      const scopes = LocalChatToolContext.readableArtifactScopes(ctx);
      const rows = yield* listArtifacts(sql, {
        scopes,
        kind,
        query,
        trashed: false,
        limit: limit ?? 20,
      }).pipe(Effect.mapError(toMcpFailure));

      const artifacts: Array<{
        id: string;
        kind: (typeof rows)[number]["kind"];
        title: string;
        language: string | null;
        head: number;
        bytes: number;
        updatedAt: string;
      }> = [];
      let totalBytes = 20;
      for (const row of rows) {
        const entry = {
          id: row.id,
          kind: row.kind,
          title: row.title,
          language: row.language,
          head: row.head,
          bytes: row.bytes,
          updatedAt: row.updatedAt,
        };
        const entryBytes = entryByteLength(entry);
        if (totalBytes + entryBytes > MAX_LIST_BYTES) break;
        totalBytes += entryBytes;
        artifacts.push(entry);
      }

      return { artifacts };
    }),
  ),

  lc_artifact_read: McpToolAccess.localChat(({ artifactId, offset, maxChars }) =>
    Effect.gen(function* () {
      const ctx = yield* LocalChatToolContext.current;
      const sql = yield* SqlClient.SqlClient;
      const scopes = LocalChatToolContext.readableArtifactScopes(ctx);
      const detail = yield* getArtifact(sql, { id: artifactId, scopes }).pipe(
        Effect.mapError(toMcpFailure),
      );

      if (detail.artifact.trashedAt !== null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Artifact is in Trash and cannot be read.",
        });
      }

      const body = detail.version.body ?? "";
      const start = Math.max(0, Math.min(offset ?? 0, body.length));
      const { content, nextOffset } = sliceByUtf8Budget(
        body,
        start,
        maxChars ?? 6000,
        MAX_READ_BYTES,
      );

      return {
        artifactId: detail.artifact.id,
        title: detail.artifact.title,
        kind: detail.artifact.kind,
        language: detail.artifact.language,
        seq: detail.version.seq,
        totalChars: body.length,
        offset: start,
        content,
        nextOffset,
      };
    }),
  ),

  lc_artifact_patch: McpToolAccess.localChat(({ artifactId, oldString, newString }) =>
    Effect.gen(function* () {
      const ctx = yield* LocalChatToolContext.current;
      const sql = yield* SqlClient.SqlClient;
      const events = yield* LocalChatEvents.LocalChatEvents;
      const scopes = LocalChatToolContext.readableArtifactScopes(ctx);

      const patched = yield* patchArtifact(sql, {
        id: artifactId,
        scopes,
        oldString,
        newString,
        author: "model",
        thread: ctx.threadId,
      }).pipe(Effect.mapError(toMcpFailure));

      yield* events.publish({
        topic: "artifacts",
        id: artifactId,
        thread: ctx.threadId,
      });

      return {
        artifactId: patched.artifact.id,
        seq: patched.version.seq,
        bytes: patched.version.bytes,
      };
    }),
  ),
});

export const layer = McpHttpServer.toolkitRegistration(ArtifactsToolkit, handlers);
