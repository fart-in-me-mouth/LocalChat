import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { searchableThreadCondition } from "../../orchestration-v2/messageSearchIndex.ts";
import type { ArtifactKind } from "../../persistence/LocalChatArtifacts.ts";
import { hiddenVariantThreads } from "../../persistence/LocalChatVariants.ts";
import { requestUrl } from "../../requestUrl.ts";
import { localChatRoute } from "../http/guard.ts";

type Db = SqlClient.SqlClient;

export interface GlobalSearchOptions {
  readonly query: string;
  readonly limit?: number | undefined;
  readonly scope?: string | undefined;
}

export interface GlobalSearchChatHit {
  readonly id: string;
  readonly threadId: string;
  readonly title: string;
  readonly projectId: string;
  readonly scope: string;
  readonly snippet: string;
  readonly updatedAt: string;
}

export interface GlobalSearchSourceHit {
  readonly id: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly scope: string;
  readonly page: number | null;
  readonly seq: number;
  readonly snippet: string;
}

export interface GlobalSearchArtifactHit {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly scope: string;
  readonly snippet: string;
  readonly updatedAt: string;
}

export interface GlobalSearchMemoryHit {
  readonly id: string;
  readonly scope: string;
  readonly body: string;
}

export interface GlobalSearchResults {
  readonly chats: ReadonlyArray<GlobalSearchChatHit>;
  readonly sources: ReadonlyArray<GlobalSearchSourceHit>;
  readonly artifacts: ReadonlyArray<GlobalSearchArtifactHit>;
  readonly memories: ReadonlyArray<GlobalSearchMemoryHit>;
}

export interface ContextUsageItem {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly scope?: string | undefined;
  readonly removed?: boolean | undefined;
}

export interface RunContextUsage {
  readonly runId: string;
  readonly memoriesCount: number;
  readonly sourcesCount: number;
  readonly pastMessagesCount: number;
  readonly items: ReadonlyArray<ContextUsageItem>;
}

const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 50;

const tableExists = (sql: Db, name: string) =>
  sql<{
    present: number;
  }>`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ${name}`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

const encodeJson = (values: ReadonlyArray<string>): string => JSON.stringify(values);

const buildTrigramFtsQuery = (query: string): string | null => {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  // SQLite FTS5 trigram tokenizer only matches tokens of length >= 3.
  if (tokens.some((token) => [...token].length < 3)) return null;
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" AND ");
};

const buildSnippet = (body: string | null | undefined, query: string, maxLen = 200): string => {
  if (!body) return "";
  const compact = body.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  const lower = compact.toLowerCase();
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  let bestIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
    }
  }
  if (bestIdx <= 40) {
    return `${compact.slice(0, maxLen - 1).trimEnd()}…`;
  }
  const start = Math.max(0, bestIdx - 50);
  const end = Math.min(compact.length, start + maxLen - 2);
  return `${start > 0 ? "…" : ""}${compact.slice(start, end).trim()}${end < compact.length ? "…" : ""}`;
};

const compactLabel = (text: string, maxLen = 120): string => {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1).trimEnd()}…`;
};

const searchChats = Effect.fn("LocalChatGlobalSearch.searchChats")(function* (
  sql: Db,
  needle: string,
  ftsQuery: string | null,
  limit: number,
) {
  const hidden = yield* hiddenVariantThreads(sql);
  const hiddenJson = encodeJson(hidden);
  const lowerNeedle = needle.toLowerCase();

  interface ThreadTitleRow {
    readonly thread_id: string;
    readonly project_id: string;
    readonly title: string;
    readonly scope: string | null;
    readonly updated_at: string;
  }

  interface ThreadMessageRow {
    readonly thread_id: string;
    readonly project_id: string;
    readonly title: string;
    readonly scope: string | null;
    readonly updated_at: string;
    readonly text: string | null;
  }

  const titleRows = yield* sql<ThreadTitleRow>`
    SELECT t.thread_id, t.project_id, t.title, ts.scope, t.updated_at
    FROM orchestration_v2_projection_threads t
    LEFT JOIN lc_thread_scope ts ON ts.thread_id = t.thread_id
    WHERE ${searchableThreadCondition(sql, "t")}
      AND t.thread_id NOT IN (SELECT value FROM json_each(${hiddenJson}))
      AND instr(lower(t.title), ${lowerNeedle}) > 0
    ORDER BY t.updated_at DESC
    LIMIT ${limit}
  `;

  const hasMessageFts = yield* tableExists(sql, "orchestration_v2_message_search");
  const msgLimit = Math.min(limit * 3, 150);

  const messageRows =
    hasMessageFts && ftsQuery !== null
      ? yield* sql<ThreadMessageRow>`
          SELECT t.thread_id, t.project_id, t.title, ts.scope, t.updated_at,
                 COALESCE(m.search_text, json_extract(m.payload_json, '$.text')) AS text
          FROM orchestration_v2_message_search f
          JOIN orchestration_v2_projection_messages m ON m.rowid = f.rowid
          JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
          LEFT JOIN lc_thread_scope ts ON ts.thread_id = t.thread_id
          WHERE orchestration_v2_message_search MATCH ${ftsQuery}
            AND ${searchableThreadCondition(sql, "t")}
            AND t.thread_id NOT IN (SELECT value FROM json_each(${hiddenJson}))
            AND m.streaming = 0
            AND m.role IN ('user', 'assistant')
          ORDER BY f.rank, m.created_at DESC
          LIMIT ${msgLimit}
        `
      : yield* sql<ThreadMessageRow>`
          SELECT t.thread_id, t.project_id, t.title, ts.scope, t.updated_at,
                 COALESCE(m.search_text, json_extract(m.payload_json, '$.text')) AS text
          FROM orchestration_v2_projection_messages m
          JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
          LEFT JOIN lc_thread_scope ts ON ts.thread_id = t.thread_id
          WHERE ${searchableThreadCondition(sql, "t")}
            AND t.thread_id NOT IN (SELECT value FROM json_each(${hiddenJson}))
            AND m.streaming = 0
            AND m.role IN ('user', 'assistant')
            AND instr(lower(COALESCE(m.search_text, json_extract(m.payload_json, '$.text'), '')), ${lowerNeedle}) > 0
          ORDER BY m.created_at DESC
          LIMIT ${msgLimit}
        `;

  const byThread = new Map<string, GlobalSearchChatHit>();

  for (const row of titleRows) {
    byThread.set(row.thread_id, {
      id: row.thread_id,
      threadId: row.thread_id,
      title: row.title,
      projectId: row.project_id,
      scope: row.scope ?? row.project_id,
      snippet: "",
      updatedAt: row.updated_at,
    });
  }

  for (const row of messageRows) {
    const existing = byThread.get(row.thread_id);
    const snippet = buildSnippet(row.text, needle);
    if (existing !== undefined) {
      if (!existing.snippet && snippet) {
        byThread.set(row.thread_id, { ...existing, snippet });
      }
      continue;
    }
    if (byThread.size >= limit) continue;
    byThread.set(row.thread_id, {
      id: row.thread_id,
      threadId: row.thread_id,
      title: row.title,
      projectId: row.project_id,
      scope: row.scope ?? row.project_id,
      snippet,
      updatedAt: row.updated_at,
    });
  }

  return [...byThread.values()].slice(0, limit);
});

const searchSources = Effect.fn("LocalChatGlobalSearch.searchSources")(function* (
  sql: Db,
  needle: string,
  ftsQuery: string | null,
  requestedScope: string,
  limit: number,
) {
  const lowerNeedle = needle.toLowerCase();
  const hasSourceFts = yield* tableExists(sql, "lc_source_fts");
  const chunkLimit = Math.min(limit * 3, 150);

  interface SourceChunkHitRow {
    readonly file_id: string;
    readonly file_name: string;
    readonly scope: string;
    readonly page: number | null;
    readonly seq: number;
    readonly body: string;
  }

  interface SourceFileHitRow {
    readonly file_id: string;
    readonly file_name: string;
    readonly scope: string;
    readonly page: number | null;
    readonly seq: number | null;
    readonly body: string | null;
  }

  const chunkRows =
    hasSourceFts && ftsQuery !== null
      ? yield* sql<SourceChunkHitRow>`
          SELECT f.id AS file_id, f.name AS file_name, f.scope, c.page, c.seq, c.body
          FROM lc_source_fts sfts
          JOIN lc_source_chunks c ON c.rowid = sfts.rowid
          JOIN lc_source_files f ON f.id = c.file
          WHERE lc_source_fts MATCH ${ftsQuery}
            AND f.removed = 0
            AND f.status = 'ready'
            AND (
              (${requestedScope} <> '' AND f.scope = ${requestedScope})
              OR (
                f.scope NOT LIKE 'thread:%'
                AND NOT EXISTS (SELECT 1 FROM lc_projects p WHERE p.id = f.scope AND p.isolated = 1)
              )
              OR (
                f.scope LIKE 'thread:%'
                AND EXISTS (
                  SELECT 1
                  FROM orchestration_v2_projection_threads st
                  LEFT JOIN lc_thread_scope sts ON sts.thread_id = st.thread_id
                  WHERE st.thread_id = substr(f.scope, 8)
                    AND st.deleted_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id = st.thread_id)
                    AND (
                      (${requestedScope} <> '' AND sts.scope = ${requestedScope})
                      OR NOT EXISTS (SELECT 1 FROM lc_projects sp WHERE sp.id = sts.scope AND sp.isolated = 1)
                    )
                )
              )
            )
          ORDER BY bm25(lc_source_fts), f.created_at DESC, c.seq ASC
          LIMIT ${chunkLimit}
        `
      : yield* sql<SourceChunkHitRow>`
          SELECT f.id AS file_id, f.name AS file_name, f.scope, c.page, c.seq, c.body
          FROM lc_source_chunks c
          JOIN lc_source_files f ON f.id = c.file
          WHERE f.removed = 0
            AND f.status = 'ready'
            AND instr(lower(c.body), ${lowerNeedle}) > 0
            AND (
              (${requestedScope} <> '' AND f.scope = ${requestedScope})
              OR (
                f.scope NOT LIKE 'thread:%'
                AND NOT EXISTS (SELECT 1 FROM lc_projects p WHERE p.id = f.scope AND p.isolated = 1)
              )
              OR (
                f.scope LIKE 'thread:%'
                AND EXISTS (
                  SELECT 1
                  FROM orchestration_v2_projection_threads st
                  LEFT JOIN lc_thread_scope sts ON sts.thread_id = st.thread_id
                  WHERE st.thread_id = substr(f.scope, 8)
                    AND st.deleted_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id = st.thread_id)
                    AND (
                      (${requestedScope} <> '' AND sts.scope = ${requestedScope})
                      OR NOT EXISTS (SELECT 1 FROM lc_projects sp WHERE sp.id = sts.scope AND sp.isolated = 1)
                    )
                )
              )
            )
          ORDER BY f.created_at DESC, c.seq ASC
          LIMIT ${chunkLimit}
        `;

  const fileRows = yield* sql<SourceFileHitRow>`
    SELECT f.id AS file_id, f.name AS file_name, f.scope,
           c.page, c.seq, c.body
    FROM lc_source_files f
    LEFT JOIN lc_source_chunks c ON c.file = f.id AND c.seq = 0
    WHERE f.removed = 0
      AND instr(lower(f.name), ${lowerNeedle}) > 0
      AND (
        (${requestedScope} <> '' AND f.scope = ${requestedScope})
        OR (
          f.scope NOT LIKE 'thread:%'
          AND NOT EXISTS (SELECT 1 FROM lc_projects p WHERE p.id = f.scope AND p.isolated = 1)
        )
        OR (
          f.scope LIKE 'thread:%'
          AND EXISTS (
            SELECT 1
            FROM orchestration_v2_projection_threads st
            LEFT JOIN lc_thread_scope sts ON sts.thread_id = st.thread_id
            WHERE st.thread_id = substr(f.scope, 8)
              AND st.deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id = st.thread_id)
              AND (
                (${requestedScope} <> '' AND sts.scope = ${requestedScope})
                OR NOT EXISTS (SELECT 1 FROM lc_projects sp WHERE sp.id = sts.scope AND sp.isolated = 1)
              )
          )
        )
      )
    ORDER BY f.created_at DESC
    LIMIT ${limit}
  `;

  const byFile = new Map<string, GlobalSearchSourceHit>();

  for (const row of chunkRows) {
    if (byFile.has(row.file_id)) continue;
    byFile.set(row.file_id, {
      id: `${row.file_id}:${row.seq}`,
      fileId: row.file_id,
      fileName: row.file_name,
      scope: row.scope,
      page: row.page,
      seq: row.seq,
      snippet: buildSnippet(row.body, needle),
    });
    if (byFile.size >= limit) break;
  }

  for (const row of fileRows) {
    if (byFile.has(row.file_id) || byFile.size >= limit) continue;
    const seq = row.seq ?? 0;
    byFile.set(row.file_id, {
      id: `${row.file_id}:${seq}`,
      fileId: row.file_id,
      fileName: row.file_name,
      scope: row.scope,
      page: row.page,
      seq,
      snippet: buildSnippet(row.body, needle),
    });
  }

  return [...byFile.values()].slice(0, limit);
});

const searchArtifacts = Effect.fn("LocalChatGlobalSearch.searchArtifacts")(function* (
  sql: Db,
  needle: string,
  ftsQuery: string | null,
  requestedScope: string,
  limit: number,
) {
  const lowerNeedle = needle.toLowerCase();
  const hasArtifactFts = yield* tableExists(sql, "lc_artifact_fts");

  interface ArtifactHitRow {
    readonly id: string;
    readonly kind: ArtifactKind;
    readonly title: string;
    readonly scope: string;
    readonly body: string | null;
    readonly updated_at: string;
  }

  const rows =
    hasArtifactFts && ftsQuery !== null
      ? yield* sql<ArtifactHitRow>`
          SELECT a.id, a.kind, a.title, a.scope, v.body, a.updated_at
          FROM lc_artifact_fts f
          JOIN lc_artifacts a ON a.n = f.rowid
          LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
          WHERE lc_artifact_fts MATCH ${ftsQuery}
            AND a.trashed_at IS NULL
            AND (
              a.scope = ''
              OR (${requestedScope} <> '' AND a.scope = ${requestedScope})
              OR NOT EXISTS (SELECT 1 FROM lc_projects p WHERE p.id = a.scope AND p.isolated = 1)
            )
          ORDER BY a.pinned DESC, f.rank, a.updated_at DESC
          LIMIT ${limit}
        `
      : yield* sql<ArtifactHitRow>`
          SELECT a.id, a.kind, a.title, a.scope, v.body, a.updated_at
          FROM lc_artifacts a
          LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
          WHERE a.trashed_at IS NULL
            AND (
              a.scope = ''
              OR (${requestedScope} <> '' AND a.scope = ${requestedScope})
              OR NOT EXISTS (SELECT 1 FROM lc_projects p WHERE p.id = a.scope AND p.isolated = 1)
            )
            AND (
              instr(lower(a.title), ${lowerNeedle}) > 0
              OR instr(lower(COALESCE(v.body, '')), ${lowerNeedle}) > 0
            )
          ORDER BY a.pinned DESC, a.updated_at DESC
          LIMIT ${limit}
        `;

  return rows.map((row): GlobalSearchArtifactHit => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    scope: row.scope,
    snippet: buildSnippet(row.body, needle),
    updatedAt: row.updated_at,
  }));
});

const searchMemories = Effect.fn("LocalChatGlobalSearch.searchMemories")(function* (
  sql: Db,
  needle: string,
  requestedScope: string,
  limit: number,
) {
  const lowerNeedle = needle.toLowerCase();

  interface MemoryHitRow {
    readonly id: string;
    readonly scope: string;
    readonly body: string;
  }

  const rows = yield* sql<MemoryHitRow>`
    SELECT e.id, e.scope, e.body
    FROM lc_entries e
    WHERE e.kind = 'memory'
      AND e.removed = 0
      AND (
        e.scope = ''
        OR (${requestedScope} <> '' AND e.scope = ${requestedScope})
        OR NOT EXISTS (SELECT 1 FROM lc_projects p WHERE p.id = e.scope AND p.isolated = 1)
      )
      AND instr(lower(e.body), ${lowerNeedle}) > 0
    ORDER BY e.rowid DESC
    LIMIT ${limit}
  `;

  return rows.map((row): GlobalSearchMemoryHit => ({
    id: row.id,
    scope: row.scope,
    body: row.body,
  }));
});

/**
 * Searches across all 4 LocalChat stores (chats, project sources, Space artifacts, memories) in one
 * call while strictly excluding deleted/temporary/hidden-variant chats, removed sources, trashed
 * artifacts, and isolated-project data unless matching the requested scope.
 */
export const runGlobalSearch = Effect.fn("LocalChatGlobalSearch.runGlobalSearch")(function* (
  sql: Db,
  options: GlobalSearchOptions,
) {
  const needle = options.query.trim();
  if (!needle) {
    return { chats: [], sources: [], artifacts: [], memories: [] };
  }
  const limit = Math.max(
    1,
    Math.min(MAX_SEARCH_LIMIT, Math.floor(options.limit ?? DEFAULT_SEARCH_LIMIT)),
  );
  const requestedScope = options.scope?.trim() ?? "";
  const ftsQuery = buildTrigramFtsQuery(needle);

  const [chats, sources, artifacts, memories] = yield* Effect.all([
    searchChats(sql, needle, ftsQuery, limit),
    searchSources(sql, needle, ftsQuery, requestedScope, limit),
    searchArtifacts(sql, needle, ftsQuery, requestedScope, limit),
    searchMemories(sql, needle, requestedScope, limit),
  ]);

  return { chats, sources, artifacts, memories };
});

interface RawContextRow {
  readonly run_id: string;
  readonly sources: string;
}

interface ParsedContextRef {
  readonly id: string;
  readonly kind: string;
}

const parseSourcesJson = (raw: string): ReadonlyArray<ParsedContextRef> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const refs: ParsedContextRef[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      const kind = typeof record.kind === "string" ? record.kind.trim() : "";
      if (!id || !kind) continue;
      const key = `${kind}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ id, kind });
    }
    return refs;
  } catch {
    return [];
  }
};

const isSourceFileKind = (kind: string): boolean =>
  kind === "source file" || kind === "source_file";

/**
 * Reads `lc_context` joined with `orchestration_v2_projection_runs` for `threadId`, resolves
 * human-readable labels from `lc_entries`, `lc_source_files`, and past messages, and returns
 * per-run summaries for the Context Inspector UI.
 */
export const getThreadContextUsage = Effect.fn("LocalChatGlobalSearch.getThreadContextUsage")(
  function* (sql: Db, threadId: string) {
    const trimmedThreadId = threadId.trim();
    if (!trimmedThreadId) return [] as ReadonlyArray<RunContextUsage>;

    const rows = yield* sql<RawContextRow>`
      SELECT c.run_id, c.sources
      FROM lc_context c
      JOIN orchestration_v2_projection_runs r ON r.run_id = c.run_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
      WHERE r.thread_id = ${trimmedThreadId}
        AND t.deleted_at IS NULL
      ORDER BY r.ordinal ASC, c.rowid ASC
    `;

    if (rows.length === 0) return [] as ReadonlyArray<RunContextUsage>;

    const parsedRuns = rows.map((row) => ({
      runId: row.run_id,
      refs: parseSourcesJson(row.sources),
    }));

    const entryIds = new Set<string>();
    const sourceFileIds = new Set<string>();
    const pastMessageIds = new Set<string>();

    for (const run of parsedRuns) {
      for (const ref of run.refs) {
        if (ref.kind === "memory" || ref.kind === "source") {
          entryIds.add(ref.id);
        } else if (isSourceFileKind(ref.kind)) {
          sourceFileIds.add(ref.id);
        } else if (ref.kind === "past message") {
          pastMessageIds.add(ref.id);
        }
      }
    }

    const entryMap = new Map<string, { readonly body: string; readonly scope: string }>();
    if (entryIds.size > 0) {
      const idsJson = encodeJson([...entryIds]);
      const entries = yield* sql<{
        readonly id: string;
        readonly scope: string;
        readonly body: string;
      }>`
        SELECT id, scope, body
        FROM lc_entries
        WHERE removed = 0
          AND id IN (SELECT value FROM json_each(${idsJson}))
      `;
      for (const entry of entries) {
        entryMap.set(entry.id, { body: entry.body, scope: entry.scope });
      }
    }

    const sourceFileMap = new Map<string, { readonly name: string; readonly scope: string }>();
    if (sourceFileIds.size > 0) {
      const idsJson = encodeJson([...sourceFileIds]);
      const files = yield* sql<{
        readonly id: string;
        readonly name: string;
        readonly scope: string;
      }>`
        SELECT id, name, scope
        FROM lc_source_files
        WHERE removed = 0
          AND id IN (SELECT value FROM json_each(${idsJson}))
      `;
      for (const file of files) {
        sourceFileMap.set(file.id, { name: file.name, scope: file.scope });
      }
    }

    const pastMessageMap = new Map<string, { readonly text: string; readonly title: string }>();
    if (pastMessageIds.size > 0) {
      const idsJson = encodeJson([...pastMessageIds]);
      const messages = yield* sql<{
        readonly message_id: string;
        readonly text: string | null;
        readonly title: string;
      }>`
        SELECT m.message_id,
               COALESCE(m.search_text, json_extract(m.payload_json, '$.text')) AS text,
               t.title
        FROM orchestration_v2_projection_messages m
        JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
        WHERE m.message_id IN (SELECT value FROM json_each(${idsJson}))
          AND t.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id = t.thread_id)
      `;
      for (const msg of messages) {
        pastMessageMap.set(msg.message_id, { text: msg.text ?? "", title: msg.title });
      }
    }

    return parsedRuns.map((run): RunContextUsage => {
      let memoriesCount = 0;
      let sourcesCount = 0;
      let pastMessagesCount = 0;
      const items: ContextUsageItem[] = [];

      for (const ref of run.refs) {
        if (ref.kind === "memory") {
          memoriesCount += 1;
          const entry = entryMap.get(ref.id);
          items.push(
            entry !== undefined
              ? {
                  id: ref.id,
                  kind: "memory",
                  label: compactLabel(entry.body),
                  scope: entry.scope,
                }
              : {
                  id: ref.id,
                  kind: "memory",
                  label: "Removed memory",
                  removed: true,
                },
          );
        } else if (ref.kind === "source") {
          sourcesCount += 1;
          const entry = entryMap.get(ref.id);
          items.push(
            entry !== undefined
              ? {
                  id: ref.id,
                  kind: "source",
                  label: compactLabel(entry.body),
                  scope: entry.scope,
                }
              : {
                  id: ref.id,
                  kind: "source",
                  label: "Removed note",
                  removed: true,
                },
          );
        } else if (isSourceFileKind(ref.kind)) {
          sourcesCount += 1;
          const file = sourceFileMap.get(ref.id);
          items.push(
            file !== undefined
              ? {
                  id: ref.id,
                  kind: "source file",
                  label: file.name,
                  scope: file.scope,
                }
              : {
                  id: ref.id,
                  kind: "source file",
                  label: "Removed source",
                  removed: true,
                },
          );
        } else if (ref.kind === "past message") {
          pastMessagesCount += 1;
          const message = pastMessageMap.get(ref.id);
          items.push(
            message !== undefined
              ? {
                  id: ref.id,
                  kind: "past message",
                  label: message.text ? compactLabel(message.text) : message.title,
                }
              : {
                  id: ref.id,
                  kind: "past message",
                  label: "Past message",
                  removed: true,
                },
          );
        } else {
          items.push({
            id: ref.id,
            kind: ref.kind,
            label: ref.id,
          });
        }
      }

      return {
        runId: run.runId,
        memoriesCount,
        sourcesCount,
        pastMessagesCount,
        items,
      };
    });
  },
);

const parseOptionalLimit = (raw: string | null): number | undefined => {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const globalSearchRoute = localChatRoute(
  "GET",
  "/api/localchat/search",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const query = url?.searchParams.get("q") ?? "";
    const limit = parseOptionalLimit(url?.searchParams.get("limit") ?? null);
    const scope = url?.searchParams.get("scope") ?? undefined;
    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(runGlobalSearch(sql, { query, limit, scope }));
    if (result._tag === "Failure") {
      return HttpServerResponse.empty({ status: 500 });
    }
    return HttpServerResponse.jsonUnsafe(result.success);
  }),
);

const contextInspectorRoute = localChatRoute(
  "GET",
  "/api/localchat/context-inspector",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const threadId = url?.searchParams.get("threadId")?.trim() ?? "";
    if (!threadId) return HttpServerResponse.empty({ status: 400 });
    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(getThreadContextUsage(sql, threadId));
    if (result._tag === "Failure") {
      return HttpServerResponse.empty({ status: 500 });
    }
    return HttpServerResponse.jsonUnsafe({ runs: result.success });
  }),
);

export const globalSearchHttpLayer = Layer.mergeAll(globalSearchRoute, contextInspectorRoute);
