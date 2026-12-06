import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../../mcp/McpToolAccess.ts";
import {
  listSources,
  readSourceChunks,
  searchSourceChunks,
} from "../../../../persistence/LocalChatSources.ts";
import * as LocalChatToolContext from "../../LocalChatToolContext.ts";
import { SourcesToolkit } from "./tools.ts";

const MAX_TOOL_JSON_BYTES = 8_000;
const MAX_READ_CHUNK_BYTES = 7_000;

const estimateJsonBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

const sourceDbFailure = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "LocalChat could not read project sources right now. Try again.",
  });

const handlers = McpToolAccess.toLayer(SourcesToolkit, {
  lc_sources_search: McpToolAccess.localChat(({ query, fileId, limit }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.current;
      const scopes = LocalChatToolContext.readableSourceScopes(context);
      const sql = yield* SqlClient.SqlClient;

      const files = yield* listSources(sql, scopes).pipe(Effect.mapError(sourceDbFailure));
      const readySorted = [...files]
        .filter((file) => file.status === "ready")
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      const refByFileId = new Map<string, string>();
      for (let i = 0; i < readySorted.length; i++) {
        refByFileId.set(readySorted[i]!.id, `S${i + 1}`);
      }

      const rawHits = yield* searchSourceChunks(sql, {
        scopes,
        query,
        fileId,
        limit: limit ?? 8,
      }).pipe(Effect.mapError(sourceDbFailure));

      const hits: Array<{
        readonly ref: string;
        readonly fileId: string;
        readonly fileName: string;
        readonly page: number | null;
        readonly heading: string | null;
        readonly excerpt: string;
      }> = [];

      let usedBytes = 16; // {"hits":[]}
      for (const hit of rawHits) {
        const entry = {
          ref: refByFileId.get(hit.fileId) ?? "S?",
          fileId: hit.fileId,
          fileName: hit.fileName,
          page: hit.page,
          heading: hit.heading,
          excerpt: hit.excerpt,
        };
        const entryBytes = estimateJsonBytes(entry) + 1;
        if (hits.length > 0 && usedBytes + entryBytes > MAX_TOOL_JSON_BYTES) break;
        usedBytes += entryBytes;
        hits.push(entry);
      }

      return { hits };
    }),
  ),

  lc_sources_read: McpToolAccess.localChat(({ fileId, startSeq, count }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.current;
      const scopes = LocalChatToolContext.readableSourceScopes(context);
      const sql = yield* SqlClient.SqlClient;

      const result = yield* readSourceChunks(sql, {
        scopes,
        fileId,
        startSeq: startSeq ?? 0,
        count: count ?? 8,
        maxBytes: MAX_READ_CHUNK_BYTES,
      }).pipe(Effect.mapError(sourceDbFailure));

      if (result === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Source file was not found in this chat's readable scopes.",
        });
      }

      return {
        fileId: result.file.id,
        fileName: result.file.name,
        pages: result.file.pages,
        chunks: result.chunks,
        nextSeq: result.nextSeq,
      };
    }),
  ),
});

export const layer = McpHttpServer.toolkitRegistration(SourcesToolkit, handlers);
