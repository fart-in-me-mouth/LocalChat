// @effect-diagnostics nodeBuiltinImport:off -- synchronous sha256 and UUID helpers for artifact versions.
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

export const ARTIFACT_KINDS = [
  "page",
  "slides",
  "sheet",
  "image",
  "site",
  "game",
  "code",
  "diagram",
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ARTIFACT_AUTHORS = ["model", "user", "selection"] as const;

export type ArtifactAuthor = (typeof ARTIFACT_AUTHORS)[number];

export const MAX_ARTIFACT_VERSION_BYTES = 2 * 1024 * 1024;
const MAX_ARTIFACT_VERSIONS = 200;

const ARTIFACT_KIND_SET = new Set<string>(ARTIFACT_KINDS);
const ARTIFACT_AUTHOR_SET = new Set<string>(ARTIFACT_AUTHORS);

export class ArtifactError extends Schema.TaggedError<ArtifactError>()("ArtifactError", {
  code: Schema.Literals(["invalid_input", "not_found", "forbidden", "conflict", "limit_exceeded"]),
  message: Schema.String,
}) {}

export interface ArtifactRecord {
  readonly id: string;
  readonly scope: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string | null;
  readonly head: number;
  readonly originThread: string | null;
  readonly originMessage: string | null;
  readonly pinned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly trashedAt: string | null;
  readonly bytes: number;
  readonly excerpt: string | null;
}

export interface ArtifactVersionRecord {
  readonly artifact: string;
  readonly seq: number;
  readonly parent: number | null;
  readonly author: ArtifactAuthor;
  readonly body: string | null;
  readonly blob: string | null;
  readonly bytes: number;
  readonly sha256: string;
  readonly thread: string | null;
  readonly message: string | null;
  readonly instance: string | null;
  readonly model: string | null;
  readonly createdAt: string;
}

export interface ArtifactVersionSummary {
  readonly seq: number;
  readonly parent: number | null;
  readonly author: ArtifactAuthor;
  readonly createdAt: string;
  readonly model: string | null;
  readonly bytes: number;
}

export interface ArtifactDetail {
  readonly artifact: ArtifactRecord;
  readonly version: ArtifactVersionRecord;
  readonly versions: ReadonlyArray<ArtifactVersionSummary>;
}

export interface ExtractedArtifactFence {
  readonly id?: string | undefined;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string;
  readonly body: string;
}

type Db = SqlClient.SqlClient;

interface ArtifactRow {
  n: number;
  id: string;
  scope: string;
  kind: string;
  title: string;
  language: string | null;
  head: number;
  origin_thread: string | null;
  origin_message: string | null;
  pinned: number;
  created_at: string;
  updated_at: string;
  trashed_at: string | null;
  bytes?: number | null;
  excerpt?: string | null;
}

interface VersionRow {
  artifact: string;
  seq: number;
  parent: number | null;
  author: string;
  body: string | null;
  blob: string | null;
  bytes: number;
  sha256: string;
  thread: string | null;
  message: string | null;
  instance: string | null;
  model: string | null;
  created_at: string;
}

interface VersionSummaryRow {
  seq: number;
  parent: number | null;
  author: string;
  created_at: string;
  model: string | null;
  bytes: number;
}

const fail = (
  code: "invalid_input" | "not_found" | "forbidden" | "conflict" | "limit_exceeded",
  message: string,
) => Effect.fail(new ArtifactError({ code, message }));

const isArtifactKind = (value: string): value is ArtifactKind => ARTIFACT_KIND_SET.has(value);
const isArtifactAuthor = (value: string): value is ArtifactAuthor => ARTIFACT_AUTHOR_SET.has(value);

const toArtifactRecord = (row: ArtifactRow): ArtifactRecord => ({
  id: row.id,
  scope: row.scope,
  kind: isArtifactKind(row.kind) ? row.kind : "code",
  title: row.title,
  language: row.language,
  head: row.head,
  originThread: row.origin_thread,
  originMessage: row.origin_message,
  pinned: row.pinned === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  trashedAt: row.trashed_at,
  bytes: row.bytes ?? 0,
  excerpt: row.excerpt ?? null,
});

const toVersionRecord = (row: VersionRow): ArtifactVersionRecord => ({
  artifact: row.artifact,
  seq: row.seq,
  parent: row.parent,
  author: isArtifactAuthor(row.author) ? row.author : "user",
  body: row.body,
  blob: row.blob,
  bytes: row.bytes,
  sha256: row.sha256,
  thread: row.thread,
  message: row.message,
  instance: row.instance,
  model: row.model,
  createdAt: row.created_at,
});

const toVersionSummary = (row: VersionSummaryRow): ArtifactVersionSummary => ({
  seq: row.seq,
  parent: row.parent,
  author: isArtifactAuthor(row.author) ? row.author : "user",
  createdAt: row.created_at,
  model: row.model,
  bytes: row.bytes,
});

const computePayloadMetrics = (body: string | null, blob: string | null) => {
  const bodyText = body ?? "";
  const blobText = blob ?? "";
  const bytes = Buffer.byteLength(bodyText, "utf8") + Buffer.byteLength(blobText, "utf8");
  const sha256 = NodeCrypto.createHash("sha256")
    .update(bodyText, "utf8")
    .update("\0", "utf8")
    .update(blobText, "utf8")
    .digest("hex");
  return { bytes, sha256 };
};

const makeExcerpt = (body: string | null): string | null => {
  if (!body) return null;
  const compact = body.replace(/\s+/g, " ").trim();
  if (!compact) return null;
  return compact.length > 180 ? `${compact.slice(0, 179)}…` : compact;
};

const hasArtifactFts = (sql: Db) =>
  sql<{
    present: number;
  }>`SELECT 1 AS present FROM sqlite_master WHERE name='lc_artifact_fts'`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

const encodeScopes = (scopes: ReadonlyArray<string>) => JSON.stringify([...new Set(scopes)]);

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const deleteArtifactFtsRow = Effect.fn("LocalChatArtifacts.deleteArtifactFtsRow")(function* (
  sql: Db,
  rowid: number,
) {
  if (!(yield* hasArtifactFts(sql))) return;
  yield* sql`DELETE FROM lc_artifact_fts WHERE rowid=${rowid}`;
});

const upsertArtifactFtsRow = Effect.fn("LocalChatArtifacts.upsertArtifactFtsRow")(function* (
  sql: Db,
  rowid: number,
  title: string,
  body: string,
) {
  if (!(yield* hasArtifactFts(sql))) return;
  yield* sql`DELETE FROM lc_artifact_fts WHERE rowid=${rowid}`;
  yield* sql`INSERT INTO lc_artifact_fts(rowid, title, body) VALUES(${rowid}, ${title}, ${body})`;
});

const buildTrigramFtsQuery = (query: string): string | null => {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  // Trigram tokenizer only matches terms of length >= 3.
  if (tokens.some((token) => [...token].length < 3)) return null;
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" AND ");
};

const sanitizeTitle = (title: string) => title.trim().slice(0, 200);

const validateScope = (scope: string) =>
  scope.length > 200 ? fail("invalid_input", "Scope identifier is too long.") : Effect.void;

const validateId = (id: string) =>
  !id.trim() || id.length > 200
    ? fail("invalid_input", "Artifact identifier must be 1-200 characters.")
    : Effect.void;

const validatePayloadSize = (bytes: number) =>
  bytes > MAX_ARTIFACT_VERSION_BYTES
    ? fail(
        "limit_exceeded",
        `Artifact version exceeds maximum size of ${MAX_ARTIFACT_VERSION_BYTES} bytes.`,
      )
    : Effect.void;

export interface ListArtifactsInput {
  readonly scopes: ReadonlyArray<string>;
  readonly kind?: ArtifactKind | undefined;
  readonly query?: string | undefined;
  readonly trashed?: boolean | undefined;
  readonly limit?: number | undefined;
}

export const listArtifacts = Effect.fn("LocalChatArtifacts.listArtifacts")(function* (
  sql: Db,
  input: ListArtifactsInput,
) {
  if (input.scopes.length === 0) return [] as ReadonlyArray<ArtifactRecord>;
  if (input.kind !== undefined && !isArtifactKind(input.kind)) {
    return yield* fail("invalid_input", "Invalid artifact kind.");
  }
  const scopesJson = encodeScopes(input.scopes);
  const trashed = input.trashed === true;
  const limit = Math.max(1, Math.min(500, Math.floor(input.limit ?? 100)));
  const trimmedQuery = input.query?.trim() ?? "";

  if (!trimmedQuery) {
    const rows =
      input.kind !== undefined
        ? trashed
          ? yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifacts a
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.kind = ${input.kind}
                AND a.trashed_at IS NOT NULL
              ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
              LIMIT ${limit}`
          : yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifacts a
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.kind = ${input.kind}
                AND a.trashed_at IS NULL
              ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
              LIMIT ${limit}`
        : trashed
          ? yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifacts a
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.trashed_at IS NOT NULL
              ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
              LIMIT ${limit}`
          : yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifacts a
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.trashed_at IS NULL
              ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
              LIMIT ${limit}`;
    return rows.map((row) => ({
      ...toArtifactRecord(row),
      excerpt: makeExcerpt(row.excerpt ?? null),
    }));
  }

  const ftsAvailable = yield* hasArtifactFts(sql);
  const ftsQuery = ftsAvailable ? buildTrigramFtsQuery(trimmedQuery) : null;

  if (ftsQuery !== null) {
    const rows =
      input.kind !== undefined
        ? trashed
          ? yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifact_fts f
              JOIN lc_artifacts a ON a.n = f.rowid
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE lc_artifact_fts MATCH ${ftsQuery}
                AND a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.kind = ${input.kind}
                AND a.trashed_at IS NOT NULL
              ORDER BY a.pinned DESC, f.rank, a.updated_at DESC
              LIMIT ${limit}`
          : yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifact_fts f
              JOIN lc_artifacts a ON a.n = f.rowid
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE lc_artifact_fts MATCH ${ftsQuery}
                AND a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.kind = ${input.kind}
                AND a.trashed_at IS NULL
              ORDER BY a.pinned DESC, f.rank, a.updated_at DESC
              LIMIT ${limit}`
        : trashed
          ? yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifact_fts f
              JOIN lc_artifacts a ON a.n = f.rowid
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE lc_artifact_fts MATCH ${ftsQuery}
                AND a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.trashed_at IS NOT NULL
              ORDER BY a.pinned DESC, f.rank, a.updated_at DESC
              LIMIT ${limit}`
          : yield* sql<ArtifactRow>`
              SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                     a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                     v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
              FROM lc_artifact_fts f
              JOIN lc_artifacts a ON a.n = f.rowid
              LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
              WHERE lc_artifact_fts MATCH ${ftsQuery}
                AND a.scope IN (SELECT value FROM json_each(${scopesJson}))
                AND a.trashed_at IS NULL
              ORDER BY a.pinned DESC, f.rank, a.updated_at DESC
              LIMIT ${limit}`;
    return rows.map((row) => ({
      ...toArtifactRecord(row),
      excerpt: makeExcerpt(row.excerpt ?? null),
    }));
  }

  // Fallback substring scan when FTS5 is unavailable or query has terms shorter than 3 chars.
  const needle = trimmedQuery.toLowerCase();
  const rows =
    input.kind !== undefined
      ? trashed
        ? yield* sql<ArtifactRow>`
            SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                   a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                   v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
            FROM lc_artifacts a
            LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
            WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
              AND a.kind = ${input.kind}
              AND a.trashed_at IS NOT NULL
              AND (instr(lower(a.title), ${needle}) > 0 OR instr(lower(coalesce(v.body, '')), ${needle}) > 0)
            ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
            LIMIT ${limit}`
        : yield* sql<ArtifactRow>`
            SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                   a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                   v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
            FROM lc_artifacts a
            LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
            WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
              AND a.kind = ${input.kind}
              AND a.trashed_at IS NULL
              AND (instr(lower(a.title), ${needle}) > 0 OR instr(lower(coalesce(v.body, '')), ${needle}) > 0)
            ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
            LIMIT ${limit}`
      : trashed
        ? yield* sql<ArtifactRow>`
            SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                   a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                   v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
            FROM lc_artifacts a
            LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
            WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
              AND a.trashed_at IS NOT NULL
              AND (instr(lower(a.title), ${needle}) > 0 OR instr(lower(coalesce(v.body, '')), ${needle}) > 0)
            ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
            LIMIT ${limit}`
        : yield* sql<ArtifactRow>`
            SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                   a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                   v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
            FROM lc_artifacts a
            LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
            WHERE a.scope IN (SELECT value FROM json_each(${scopesJson}))
              AND a.trashed_at IS NULL
              AND (instr(lower(a.title), ${needle}) > 0 OR instr(lower(coalesce(v.body, '')), ${needle}) > 0)
            ORDER BY a.pinned DESC, a.updated_at DESC, a.n DESC
            LIMIT ${limit}`;
  return rows.map((row) => ({
    ...toArtifactRecord(row),
    excerpt: makeExcerpt(row.excerpt ?? null),
  }));
});

export interface GetArtifactInput {
  readonly id: string;
  readonly scopes?: ReadonlyArray<string> | undefined;
  readonly seq?: number | undefined;
}

export const getArtifact = Effect.fn("LocalChatArtifacts.getArtifact")(function* (
  sql: Db,
  input: GetArtifactInput,
) {
  const row = (yield* sql<ArtifactRow>`
    SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
           a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
           v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
    FROM lc_artifacts a
    LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
    WHERE a.id = ${input.id}`)[0];
  if (!row) return yield* fail("not_found", "Artifact not found.");
  if (input.scopes !== undefined && !input.scopes.includes(row.scope)) {
    return yield* fail("not_found", "Artifact not found.");
  }

  const targetSeq = input.seq ?? row.head;
  const versionRow = (yield* sql<VersionRow>`
    SELECT artifact, seq, parent, author, body, blob, bytes, sha256,
           thread, message, instance, model, created_at
    FROM lc_artifact_versions
    WHERE artifact = ${row.id} AND seq = ${targetSeq}`)[0];
  if (!versionRow) return yield* fail("not_found", `Artifact version v${targetSeq} not found.`);

  const versionRows = yield* sql<VersionSummaryRow>`
    SELECT seq, parent, author, created_at, model, bytes
    FROM lc_artifact_versions
    WHERE artifact = ${row.id}
    ORDER BY seq ASC`;

  return {
    artifact: { ...toArtifactRecord(row), excerpt: makeExcerpt(row.excerpt ?? null) },
    version: toVersionRecord(versionRow),
    versions: versionRows.map(toVersionSummary),
  };
});

export interface CreateArtifactInput {
  readonly id?: string | undefined;
  readonly scope: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly blob?: string | null | undefined;
  readonly author: ArtifactAuthor;
  readonly thread?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

export const createArtifact = Effect.fn("LocalChatArtifacts.createArtifact")(function* (
  sql: Db,
  input: CreateArtifactInput,
) {
  if (!isArtifactKind(input.kind)) return yield* fail("invalid_input", "Invalid artifact kind.");
  if (!isArtifactAuthor(input.author))
    return yield* fail("invalid_input", "Invalid artifact author.");
  yield* validateScope(input.scope);

  const title = sanitizeTitle(input.title);
  if (!title) return yield* fail("invalid_input", "Artifact title cannot be empty.");

  const id = input.id !== undefined ? input.id.trim() : NodeCrypto.randomUUID();
  yield* validateId(id);

  const body = input.body ?? null;
  const blob = input.blob ?? null;
  const { bytes, sha256 } = computePayloadMetrics(body, blob);
  yield* validatePayloadSize(bytes);

  const now = yield* nowIso;
  const language = input.language?.trim() || null;
  const thread = input.thread ?? null;
  const message = input.message ?? null;
  const instance = input.instance ?? null;
  const model = input.model ?? null;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = yield* sql<{ id: string }>`SELECT id FROM lc_artifacts WHERE id=${id}`;
      if (existing.length > 0) {
        return yield* fail("conflict", "An artifact with this identifier already exists.");
      }

      yield* sql`
        INSERT INTO lc_artifacts(
          id, scope, kind, title, language, head, origin_thread, origin_message,
          pinned, created_at, updated_at, trashed_at
        ) VALUES (
          ${id}, ${input.scope}, ${input.kind}, ${title}, ${language}, 1,
          ${thread}, ${message}, 0, ${now}, ${now}, NULL
        )`;

      yield* sql`
        INSERT INTO lc_artifact_versions(
          artifact, seq, parent, author, body, blob, bytes, sha256,
          thread, message, instance, model, created_at
        ) VALUES (
          ${id}, 1, NULL, ${input.author}, ${body}, ${blob}, ${bytes}, ${sha256},
          ${thread}, ${message}, ${instance}, ${model}, ${now}
        )`;

      const inserted = (yield* sql<ArtifactRow>`
        SELECT n, id, scope, kind, title, language, head, origin_thread, origin_message,
               pinned, created_at, updated_at, trashed_at
        FROM lc_artifacts WHERE id=${id}`)[0]!;

      yield* upsertArtifactFtsRow(sql, inserted.n, title, body ?? "");

      const artifact: ArtifactRecord = {
        ...toArtifactRecord(inserted),
        bytes,
        excerpt: makeExcerpt(body),
      };
      const version: ArtifactVersionRecord = {
        artifact: id,
        seq: 1,
        parent: null,
        author: input.author,
        body,
        blob,
        bytes,
        sha256,
        thread,
        message,
        instance,
        model,
        createdAt: now,
      };
      return { artifact, version };
    }),
  );
});

export interface AddArtifactVersionInput {
  readonly id: string;
  readonly parent?: number | null | undefined;
  readonly author: ArtifactAuthor;
  readonly body?: string | null | undefined;
  readonly blob?: string | null | undefined;
  readonly thread?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

export const addArtifactVersion = Effect.fn("LocalChatArtifacts.addArtifactVersion")(function* (
  sql: Db,
  input: AddArtifactVersionInput,
) {
  if (!isArtifactAuthor(input.author))
    return yield* fail("invalid_input", "Invalid artifact author.");
  const body = input.body ?? null;
  const blob = input.blob ?? null;
  const { bytes, sha256 } = computePayloadMetrics(body, blob);
  yield* validatePayloadSize(bytes);

  const now = yield* nowIso;
  const thread = input.thread ?? null;
  const message = input.message ?? null;
  const instance = input.instance ?? null;
  const model = input.model ?? null;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = (yield* sql<ArtifactRow>`
        SELECT n, id, scope, kind, title, language, head, origin_thread, origin_message,
               pinned, created_at, updated_at, trashed_at
        FROM lc_artifacts WHERE id=${input.id}`)[0];
      if (!existing) return yield* fail("not_found", "Artifact not found.");

      const stats = (yield* sql<{ count: number; maxSeq: number | null }>`
        SELECT count(*) AS count, max(seq) AS maxSeq
        FROM lc_artifact_versions
        WHERE artifact=${existing.id}`)[0]!;
      if (stats.count >= MAX_ARTIFACT_VERSIONS) {
        return yield* fail(
          "limit_exceeded",
          `Artifact has reached the maximum of ${MAX_ARTIFACT_VERSIONS} versions.`,
        );
      }

      const nextSeq = (stats.maxSeq ?? existing.head) + 1;
      const parentSeq = input.parent === undefined ? existing.head : input.parent;

      yield* sql`
        INSERT INTO lc_artifact_versions(
          artifact, seq, parent, author, body, blob, bytes, sha256,
          thread, message, instance, model, created_at
        ) VALUES (
          ${existing.id}, ${nextSeq}, ${parentSeq}, ${input.author}, ${body}, ${blob},
          ${bytes}, ${sha256}, ${thread}, ${message}, ${instance}, ${model}, ${now}
        )`;

      yield* sql`
        UPDATE lc_artifacts
        SET head=${nextSeq}, updated_at=${now}
        WHERE id=${existing.id}`;

      yield* upsertArtifactFtsRow(sql, existing.n, existing.title, body ?? "");

      const artifact: ArtifactRecord = {
        ...toArtifactRecord({ ...existing, head: nextSeq, updated_at: now }),
        bytes,
        excerpt: makeExcerpt(body),
      };
      const version: ArtifactVersionRecord = {
        artifact: existing.id,
        seq: nextSeq,
        parent: parentSeq,
        author: input.author,
        body,
        blob,
        bytes,
        sha256,
        thread,
        message,
        instance,
        model,
        createdAt: now,
      };
      return { artifact, version };
    }),
  );
});

export interface PatchArtifactInput {
  readonly id: string;
  readonly scopes: ReadonlyArray<string>;
  readonly oldString: string;
  readonly newString: string;
  readonly author: ArtifactAuthor;
  readonly thread?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

export const patchArtifact = Effect.fn("LocalChatArtifacts.patchArtifact")(function* (
  sql: Db,
  input: PatchArtifactInput,
) {
  if (!isArtifactAuthor(input.author))
    return yield* fail("invalid_input", "Invalid artifact author.");
  if (input.oldString.length === 0) {
    return yield* fail("invalid_input", "oldString must not be empty.");
  }

  const now = yield* nowIso;
  const thread = input.thread ?? null;
  const message = input.message ?? null;
  const instance = input.instance ?? null;
  const model = input.model ?? null;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = (yield* sql<ArtifactRow>`
        SELECT n, id, scope, kind, title, language, head, origin_thread, origin_message,
               pinned, created_at, updated_at, trashed_at
        FROM lc_artifacts WHERE id=${input.id}`)[0];
      if (!existing || !input.scopes.includes(existing.scope) || existing.trashed_at !== null) {
        return yield* fail("not_found", "Artifact not found.");
      }

      const headVersion = (yield* sql<VersionRow>`
        SELECT artifact, seq, parent, author, body, blob, bytes, sha256,
               thread, message, instance, model, created_at
        FROM lc_artifact_versions
        WHERE artifact=${existing.id} AND seq=${existing.head}`)[0];
      if (!headVersion || headVersion.body === null) {
        return yield* fail("invalid_input", "Artifact has no text body to patch.");
      }

      const firstIndex = headVersion.body.indexOf(input.oldString);
      if (firstIndex === -1) {
        return yield* fail("conflict", "Target text was not found in the artifact.");
      }
      if (headVersion.body.indexOf(input.oldString, firstIndex + 1) !== -1) {
        return yield* fail(
          "conflict",
          "Target text matched multiple locations in the artifact; provide more surrounding context.",
        );
      }

      const nextBody =
        headVersion.body.slice(0, firstIndex) +
        input.newString +
        headVersion.body.slice(firstIndex + input.oldString.length);
      const { bytes, sha256 } = computePayloadMetrics(nextBody, headVersion.blob);
      yield* validatePayloadSize(bytes);

      const stats = (yield* sql<{ count: number; maxSeq: number | null }>`
        SELECT count(*) AS count, max(seq) AS maxSeq
        FROM lc_artifact_versions
        WHERE artifact=${existing.id}`)[0]!;
      if (stats.count >= MAX_ARTIFACT_VERSIONS) {
        return yield* fail(
          "limit_exceeded",
          `Artifact has reached the maximum of ${MAX_ARTIFACT_VERSIONS} versions.`,
        );
      }

      const nextSeq = (stats.maxSeq ?? existing.head) + 1;

      yield* sql`
        INSERT INTO lc_artifact_versions(
          artifact, seq, parent, author, body, blob, bytes, sha256,
          thread, message, instance, model, created_at
        ) VALUES (
          ${existing.id}, ${nextSeq}, ${existing.head}, ${input.author}, ${nextBody},
          ${headVersion.blob}, ${bytes}, ${sha256}, ${thread}, ${message}, ${instance}, ${model}, ${now}
        )`;

      yield* sql`
        UPDATE lc_artifacts
        SET head=${nextSeq}, updated_at=${now}
        WHERE id=${existing.id}`;

      yield* upsertArtifactFtsRow(sql, existing.n, existing.title, nextBody);

      const artifact: ArtifactRecord = {
        ...toArtifactRecord({ ...existing, head: nextSeq, updated_at: now }),
        bytes,
        excerpt: makeExcerpt(nextBody),
      };
      const version: ArtifactVersionRecord = {
        artifact: existing.id,
        seq: nextSeq,
        parent: existing.head,
        author: input.author,
        body: nextBody,
        blob: headVersion.blob,
        bytes,
        sha256,
        thread,
        message,
        instance,
        model,
        createdAt: now,
      };
      return { artifact, version };
    }),
  );
});

export interface UpdateArtifactMetaInput {
  readonly id: string;
  readonly title?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export const updateArtifactMeta = Effect.fn("LocalChatArtifacts.updateArtifactMeta")(function* (
  sql: Db,
  input: UpdateArtifactMetaInput,
) {
  const now = yield* nowIso;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = (yield* sql<ArtifactRow>`
        SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
               a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
               v.bytes AS bytes, v.body AS excerpt
        FROM lc_artifacts a
        LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
        WHERE a.id=${input.id}`)[0];
      if (!existing) return yield* fail("not_found", "Artifact not found.");

      const nextTitle = input.title !== undefined ? sanitizeTitle(input.title) : existing.title;
      if (!nextTitle) return yield* fail("invalid_input", "Artifact title cannot be empty.");

      const nextPinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : existing.pinned;
      const nextTrashedAt =
        input.trashed === true
          ? (existing.trashed_at ?? now)
          : input.trashed === false
            ? null
            : existing.trashed_at;

      yield* sql`
        UPDATE lc_artifacts
        SET title=${nextTitle}, pinned=${nextPinned}, trashed_at=${nextTrashedAt}, updated_at=${now}
        WHERE id=${existing.id}`;

      if (nextTitle !== existing.title) {
        yield* upsertArtifactFtsRow(sql, existing.n, nextTitle, existing.excerpt ?? "");
      }

      return {
        artifact: {
          ...toArtifactRecord({
            ...existing,
            title: nextTitle,
            pinned: nextPinned,
            trashed_at: nextTrashedAt,
            updated_at: now,
          }),
          excerpt: makeExcerpt(existing.excerpt ?? null),
        },
      };
    }),
  );
});

export const deleteArtifactPermanently = Effect.fn("LocalChatArtifacts.deleteArtifactPermanently")(
  function* (sql: Db, id: string) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = (yield* sql<{ n: number }>`
          SELECT n FROM lc_artifacts WHERE id=${id}`)[0];
        if (!existing) return { deleted: false };

        yield* deleteArtifactFtsRow(sql, existing.n);
        yield* sql`DELETE FROM lc_artifacts WHERE id=${id}`;
        return { deleted: true };
      }),
    );
  },
);

function inferArtifactKindFromLanguage(
  language: string,
  explicitKind?: string | null,
): ArtifactKind {
  if (explicitKind) {
    const normalizedKind = explicitKind.trim().toLowerCase();
    if (isArtifactKind(normalizedKind)) return normalizedKind;
  }
  const normalizedLang = language.trim().toLowerCase();
  switch (normalizedLang) {
    case "html":
    case "htm":
      return "site";
    case "svg":
      return "image";
    case "mermaid":
    case "mmd":
      return "diagram";
    case "csv":
    case "tsv":
      return "sheet";
    case "md":
    case "markdown":
      return "page";
    case "slides":
    case "deck":
    case "marp":
      return "slides";
    default:
      return "code";
  }
}

interface ParsedFenceHeader {
  readonly language: string;
  readonly isArtifact: boolean;
  readonly attrs: Readonly<Record<string, string>>;
}

function parseFenceInfoString(info: string): ParsedFenceHeader {
  const trimmed = info.trim();
  const attrs: Record<string, string> = {};
  const tokens: string[] = [];

  // Match key="value", key='value', key=value, or bare tokens.
  const tokenRegex = /([A-Za-z0-9_-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))|(\S+)/g;
  for (const match of trimmed.matchAll(tokenRegex)) {
    const key = match[1];
    if (key !== undefined) {
      attrs[key.toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
    } else if (match[5] !== undefined) {
      tokens.push(match[5]);
    }
  }

  let language = "";
  let isArtifact = false;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "artifact") {
      isArtifact = true;
    } else if (!language) {
      language = lower;
    }
  }

  return { language, isArtifact, attrs };
}

const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/;

/**
 * Extracts closed fenced artifact blocks from a markdown reply, e.g.:
 * ```` ```html artifact title="Space Invaders" kind="game" id="invaders" ````
 */
export function extractArtifactFences(markdown: string): ReadonlyArray<ExtractedArtifactFence> {
  const lines = markdown.split(/\r?\n/);
  const results: ExtractedArtifactFence[] = [];

  let openFenceChar: string | null = null;
  let openFenceLen = 0;
  let header: ParsedFenceHeader | null = null;
  let buffer: string[] = [];

  for (const line of lines) {
    if (openFenceChar === null) {
      const match = FENCE_OPEN_RE.exec(line);
      if (!match) continue;
      const marker = match[1]!;
      const info = match[2] ?? "";
      // Backtick fences cannot contain backticks in their info string per CommonMark.
      if (marker[0] === "`" && info.includes("`")) continue;
      openFenceChar = marker[0]!;
      openFenceLen = marker.length;
      header = parseFenceInfoString(info);
      buffer = [];
    } else {
      const closeRe = new RegExp(`^[ ]{0,3}${openFenceChar}{${openFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        if (header?.isArtifact) {
          const kind = inferArtifactKindFromLanguage(header.language, header.attrs.kind);
          const rawTitle = header.attrs.title?.trim();
          const title =
            rawTitle || (header.attrs.id?.trim() ? header.attrs.id.trim() : `Untitled ${kind}`);
          const id = header.attrs.id?.trim() || undefined;
          results.push({
            ...(id === undefined ? {} : { id }),
            kind,
            title: sanitizeTitle(title) || `Untitled ${kind}`,
            language:
              header.language ||
              (kind === "page" ? "markdown" : kind === "site" || kind === "game" ? "html" : "text"),
            body: buffer.join("\n"),
          });
        }
        openFenceChar = null;
        openFenceLen = 0;
        header = null;
        buffer = [];
      } else {
        buffer.push(line);
      }
    }
  }

  return results;
}

export interface MaterializeReplyArtifactsInput {
  readonly threadId: string;
  readonly messageId: string;
  readonly scope: string;
  readonly temporary: boolean;
  readonly text: string;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

export const materializeReplyArtifacts = Effect.fn("LocalChatArtifacts.materializeReplyArtifacts")(
  function* (sql: Db, input: MaterializeReplyArtifactsInput) {
    if (input.temporary) return [] as ReadonlyArray<ArtifactRecord>;
    yield* validateScope(input.scope);

    // Defense in depth: also skip if the database marks this thread temporary.
    const temporaryRow = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM lc_temporary WHERE thread_id=${input.threadId}`;
    if (temporaryRow.length > 0) return [] as ReadonlyArray<ArtifactRecord>;

    const fences = extractArtifactFences(input.text);
    if (fences.length === 0) return [] as ReadonlyArray<ArtifactRecord>;

    const materialized: ArtifactRecord[] = [];
    for (const fence of fences) {
      const { bytes } = computePayloadMetrics(fence.body, null);
      if (bytes > MAX_ARTIFACT_VERSION_BYTES) continue;

      if (fence.id !== undefined) {
        const existing = (yield* sql<ArtifactRow>`
          SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
                 a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
                 v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
          FROM lc_artifacts a
          LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
          WHERE a.id=${fence.id}`)[0];

        if (existing) {
          // Already created or updated by this exact reply message: idempotent no-op.
          const alreadyFromMessage = yield* sql<{ seq: number }>`
            SELECT seq FROM lc_artifact_versions
            WHERE artifact=${existing.id} AND thread=${input.threadId} AND message=${input.messageId}
            LIMIT 1`;
          if (
            alreadyFromMessage.length > 0 ||
            (existing.origin_thread === input.threadId &&
              existing.origin_message === input.messageId)
          ) {
            materialized.push({
              ...toArtifactRecord(existing),
              excerpt: makeExcerpt(existing.excerpt ?? null),
            });
            continue;
          }

          if (existing.scope === input.scope && existing.trashed_at === null) {
            const added = yield* addArtifactVersion(sql, {
              id: existing.id,
              author: "model",
              body: fence.body,
              thread: input.threadId,
              message: input.messageId,
              instance: input.instance,
              model: input.model,
            });
            materialized.push(added.artifact);
            continue;
          }
          // Foreign scope owns that explicit id: fall through to create a fresh scoped artifact.
        } else {
          const created = yield* createArtifact(sql, {
            id: fence.id,
            scope: input.scope,
            kind: fence.kind,
            title: fence.title,
            language: fence.language,
            body: fence.body,
            author: "model",
            thread: input.threadId,
            message: input.messageId,
            instance: input.instance,
            model: input.model,
          });
          materialized.push(created.artifact);
          continue;
        }
      }

      const duplicate = (yield* sql<ArtifactRow>`
        SELECT a.n, a.id, a.scope, a.kind, a.title, a.language, a.head,
               a.origin_thread, a.origin_message, a.pinned, a.created_at, a.updated_at, a.trashed_at,
               v.bytes AS bytes, substr(coalesce(v.body, ''), 1, 240) AS excerpt
        FROM lc_artifacts a
        LEFT JOIN lc_artifact_versions v ON v.artifact = a.id AND v.seq = a.head
        WHERE a.origin_thread=${input.threadId}
          AND a.origin_message=${input.messageId}
          AND a.title=${fence.title}
          AND a.kind=${fence.kind}
        LIMIT 1`)[0];

      if (duplicate) {
        materialized.push({
          ...toArtifactRecord(duplicate),
          excerpt: makeExcerpt(duplicate.excerpt ?? null),
        });
        continue;
      }

      const created = yield* createArtifact(sql, {
        scope: input.scope,
        kind: fence.kind,
        title: fence.title,
        language: fence.language,
        body: fence.body,
        author: "model",
        thread: input.threadId,
        message: input.messageId,
        instance: input.instance,
        model: input.model,
      });
      materialized.push(created.artifact);
    }

    return materialized;
  },
);
