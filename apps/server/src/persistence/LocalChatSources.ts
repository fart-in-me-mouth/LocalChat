// @effect-diagnostics nodeBuiltinImport:off -- synchronous SHA-256 content hashing and random IDs for source ingestion.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

type Db = SqlClient.SqlClient;

export type SourceOrigin = "upload" | "attachment" | "url" | "drive" | "artifact";
export type SourceStatus = "pending" | "ready" | "failed" | "unsupported";
export type ProjectSpaceAccess = "own" | "all";

export interface SourceFile {
  readonly id: string;
  readonly scope: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly origin: SourceOrigin;
  readonly originRef: string | null;
  readonly path: string | null;
  readonly status: SourceStatus;
  readonly error: string | null;
  readonly chars: number;
  readonly pages: number | null;
  readonly createdAt: string;
}

export interface SourcePageInput {
  readonly page: number | null;
  readonly text: string;
}

export interface SourceChunk {
  readonly seq: number;
  readonly page: number | null;
  readonly heading: string | null;
  readonly body: string;
}

export interface SourceSearchHit {
  readonly fileId: string;
  readonly fileName: string;
  readonly mime: string;
  readonly seq: number;
  readonly page: number | null;
  readonly heading: string | null;
  readonly body: string;
  readonly excerpt: string;
  readonly score: number;
}

export interface TurnSourceManifestEntry {
  readonly ref: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly pages: number | null;
  readonly chars: number;
}

export interface TurnSourcePassage {
  readonly ref: string;
  readonly citation: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly page: number | null;
  readonly heading: string | null;
  readonly excerpt: string;
  readonly body: string;
}

export interface TurnSourceRetrieval {
  readonly manifest: string;
  readonly files: ReadonlyArray<TurnSourceManifestEntry>;
  readonly passages: ReadonlyArray<TurnSourcePassage>;
  readonly contextText: string;
}

export interface ReadSourceChunksResult {
  readonly file: SourceFile;
  readonly chunks: ReadonlyArray<SourceChunk>;
  readonly nextSeq: number | null;
  readonly totalChunks: number;
}

export interface ProjectMeta {
  readonly id: string;
  readonly isolated: boolean;
  readonly instructions: string;
  readonly icon: string;
  readonly color: string;
  readonly spaceAccess: ProjectSpaceAccess;
}

export interface ProjectFolderSummary {
  readonly id: string;
  readonly parent: string | null;
  readonly title: string;
}

export interface IngestSourceOptions {
  readonly scope: string;
  readonly name: string;
  readonly mime: string;
  readonly origin: SourceOrigin;
  readonly originRef?: string | null | undefined;
  readonly extractedPages?: ReadonlyArray<SourcePageInput> | undefined;
  readonly text?: string | undefined;
  readonly data?: Uint8Array | undefined;
  readonly storageDir?: string | undefined;
  readonly fs?: FileSystem.FileSystem | undefined;
  readonly pathService?: Path.Path | undefined;
  readonly extractDocumentText?:
    | ((filePath: string) => Effect.Effect<string | undefined>)
    | undefined;
  readonly createdAt?: string | undefined;
}

export class SourceInputError extends Schema.TaggedError<SourceInputError>()("SourceInputError", {
  message: Schema.String,
}) {}

interface RawSourceFileRow {
  readonly id: string;
  readonly scope: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly origin: SourceOrigin;
  readonly origin_ref: string | null;
  readonly path: string | null;
  readonly status: SourceStatus;
  readonly error: string | null;
  readonly chars: number;
  readonly pages: number | null;
  readonly created_at: string;
}

interface RawChunkRow {
  readonly seq: number;
  readonly page: number | null;
  readonly heading: string | null;
  readonly body: string;
}

interface RawSearchRow {
  readonly file_id: string;
  readonly file_name: string;
  readonly mime: string;
  readonly seq: number;
  readonly page: number | null;
  readonly heading: string | null;
  readonly body: string;
  readonly score: number;
}

interface RawProjectRow {
  readonly id: string;
  readonly isolated: number;
  readonly instructions: string;
  readonly icon: string;
  readonly color: string;
  readonly space_access: ProjectSpaceAccess;
}

const DEFAULT_CHUNK_TARGET = 1200;
const DEFAULT_CHUNK_OVERLAP = 150;
const DEFAULT_TURN_MAX_CHARS = 14_000;
const DEFAULT_READ_MAX_BYTES = 7_500;
const SCANNED_PDF_ERROR = "Scanned PDF: needs OCR";

const DOCUMENT_TEXT_EXTENSIONS = new Set([
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
  "epub",
  "ipynb",
]);

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "mdx",
  "json",
  "jsonl",
  "csv",
  "tsv",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "py",
  "rb",
  "rs",
  "go",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "sql",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "log",
  "svg",
  "tex",
  "rst",
  "org",
  "graphql",
  "gql",
  "proto",
  "dockerfile",
  "makefile",
  "gitignore",
]);

const SENSITIVE_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{18,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[a-z\d._-]{15,})/i;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "from",
  "have",
  "has",
  "had",
  "are",
  "was",
  "were",
  "been",
  "being",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "whose",
  "why",
  "how",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
  "will",
  "shall",
  "may",
  "might",
  "must",
  "about",
  "into",
  "over",
  "under",
  "between",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "than",
  "then",
  "there",
  "their",
  "they",
  "them",
  "these",
  "those",
  "your",
  "ours",
  "also",
  "only",
  "just",
  "like",
  "more",
  "most",
  "some",
  "such",
  "very",
  "each",
  "other",
  "many",
  "much",
  "tell",
  "please",
  "explain",
  "describe",
  "give",
  "show",
  "list",
  "find",
  "does",
  "not",
]);

const HEADING_RE = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;

const encodeStringArray = (values: ReadonlyArray<string>): string => JSON.stringify(values);

const toSourceFile = (row: RawSourceFileRow): SourceFile => ({
  id: row.id,
  scope: row.scope,
  name: row.name,
  mime: row.mime,
  bytes: row.bytes,
  sha256: row.sha256,
  origin: row.origin,
  originRef: row.origin_ref,
  path: row.path,
  status: row.status,
  error: row.error,
  chars: row.chars,
  pages: row.pages,
  createdAt: row.created_at,
});

const toProjectMeta = (row: RawProjectRow): ProjectMeta => ({
  id: row.id,
  isolated: row.isolated === 1,
  instructions: row.instructions,
  icon: row.icon,
  color: row.color,
  spaceAccess: row.isolated === 1 ? "own" : row.space_access,
});

const fileExtension = (name: string): string => {
  const base = name.split(/[/\\]/).at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
};

const isPdfSource = (mime: string, name: string): boolean =>
  mime.toLowerCase() === "application/pdf" || fileExtension(name) === "pdf";

const isDocumentTextSource = (mime: string, name: string): boolean => {
  if (DOCUMENT_TEXT_EXTENSIONS.has(fileExtension(name))) return true;
  const lower = mime.toLowerCase();
  return (
    lower.includes("wordprocessingml") ||
    lower.includes("spreadsheetml") ||
    lower.includes("presentationml") ||
    lower.includes("opendocument") ||
    lower === "application/rtf" ||
    lower === "text/rtf" ||
    lower === "application/epub+zip" ||
    lower === "application/x-ipynb+json"
  );
};

const isPlainTextSource = (mime: string, name: string, data?: Uint8Array): boolean => {
  const lower = mime.toLowerCase();
  if (
    lower.startsWith("text/") ||
    lower === "application/json" ||
    lower === "application/ld+json" ||
    lower === "application/xml" ||
    lower === "application/javascript" ||
    lower === "application/typescript" ||
    lower === "application/x-yaml" ||
    lower === "application/yaml" ||
    lower === "application/toml" ||
    lower === "image/svg+xml"
  ) {
    return true;
  }
  if (TEXT_EXTENSIONS.has(fileExtension(name))) return true;
  if (data !== undefined && data.byteLength > 0) {
    // Reject obvious binary buffers that contain NUL bytes in the leading sample.
    const sampleLength = Math.min(data.byteLength, 4096);
    for (let i = 0; i < sampleLength; i++) {
      if (data[i] === 0) return false;
    }
    return lower === "" || lower === "application/octet-stream";
  }
  return false;
};

const failInput = (message: string) => Effect.fail(new SourceInputError({ message }));

const uniqueNonEmpty = (values: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(values),
];

const extractHeadingFromText = (text: string): string | null => {
  let heading: string | null = null;
  for (const line of text.split("\n")) {
    const match = HEADING_RE.exec(line);
    if (match?.[1]) {
      heading = match[1].trim().slice(0, 160);
    }
  }
  return heading;
};

const firstHeadingInText = (text: string): string | null => {
  for (const line of text.split("\n")) {
    const match = HEADING_RE.exec(line);
    if (match?.[1]) return match[1].trim().slice(0, 160);
  }
  return null;
};

const findSplitIndex = (text: string, start: number, targetEnd: number): number => {
  if (targetEnd >= text.length) return text.length;
  const minBreak = start + Math.floor((targetEnd - start) * 0.55);

  const paraBreak = text.lastIndexOf("\n\n", targetEnd);
  if (paraBreak >= minBreak) return paraBreak + 2;

  const lineBreak = text.lastIndexOf("\n", targetEnd);
  if (lineBreak >= minBreak) return lineBreak + 1;

  for (let i = targetEnd; i >= minBreak; i--) {
    const ch = text[i];
    const prev = text[i - 1];
    if ((prev === "." || prev === "!" || prev === "?") && (ch === " " || ch === "\n")) {
      return i + 1;
    }
  }

  const spaceBreak = text.lastIndexOf(" ", targetEnd);
  if (spaceBreak >= minBreak) return spaceBreak + 1;

  return targetEnd;
};

/**
 * Splits extracted pages into overlapping, page-aware chunks (~1,200 chars target, 150-char overlap),
 * tracking the nearest markdown `#` heading and skipping empty chunks.
 */
export function chunkSourcePages(
  pages: ReadonlyArray<SourcePageInput>,
  options?: {
    readonly targetChars?: number | undefined;
    readonly overlapChars?: number | undefined;
  },
): ReadonlyArray<SourceChunk> {
  const targetChars = Math.max(200, options?.targetChars ?? DEFAULT_CHUNK_TARGET);
  const overlapChars = Math.max(
    0,
    Math.min(options?.overlapChars ?? DEFAULT_CHUNK_OVERLAP, Math.floor(targetChars / 2)),
  );

  const chunks: SourceChunk[] = [];
  let seq = 0;
  let activeHeading: string | null = null;

  for (const entry of pages) {
    const normalized = entry.text.replace(/\r\n?/g, "\n").trim();
    if (normalized.length === 0) continue;

    let start = 0;
    while (start < normalized.length) {
      const targetEnd = start + targetChars;
      const end = findSplitIndex(normalized, start, targetEnd);
      const slice = normalized.slice(start, end);
      const trimmed = slice.trim();

      if (trimmed.length > 0) {
        const leadingHeading = firstHeadingInText(trimmed);
        const chunkHeading = leadingHeading ?? activeHeading;
        const lastHeading = extractHeadingFromText(trimmed);
        if (lastHeading !== null) activeHeading = lastHeading;

        chunks.push({
          seq: seq++,
          page: entry.page,
          heading: chunkHeading,
          body: trimmed,
        });
      }

      if (end >= normalized.length) break;

      let nextStart = Math.max(start + 1, end - overlapChars);
      // Snap overlap start forward to a whitespace/newline boundary when close so we avoid half-words.
      if (nextStart > start + 1 && nextStart < end) {
        const nextSpace = normalized.indexOf(" ", nextStart);
        if (nextSpace !== -1 && nextSpace < end && nextSpace - nextStart <= 24) {
          nextStart = nextSpace + 1;
        }
      }
      start = nextStart;
    }
  }

  return chunks;
}

/** Extracts normalized search terms from a natural-language or keyword query. */
function extractSearchTerms(query: string): ReadonlyArray<string> {
  const tokens = query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_.-]{1,48}/gu) ?? [];
  const filtered: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const token = raw.replace(/^[._-]+|[._-]+$/g, "");
    if (token.length < 2 || STOP_WORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    filtered.push(token);
    if (filtered.length >= 12) break;
  }
  if (filtered.length > 0) return filtered;
  const fallback = query.trim().toLowerCase();
  return fallback.length > 0 ? [fallback.slice(0, 64)] : [];
}

const buildExcerpt = (body: string, terms: ReadonlyArray<string>, maxLen = 280): string => {
  const compact = body.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  const lower = compact.toLowerCase();
  let bestIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) bestIdx = idx;
  }
  if (bestIdx <= 40) return `${compact.slice(0, maxLen - 1).trimEnd()}…`;
  const start = Math.max(0, bestIdx - 60);
  const end = Math.min(compact.length, start + maxLen - 2);
  return `${start > 0 ? "…" : ""}${compact.slice(start, end).trim()}${end < compact.length ? "…" : ""}`;
};

const formatCitation = (ref: string, page: number | null): string =>
  page !== null && page > 0 ? `[${ref} p.${page}]` : `[${ref}]`;

const hasFtsTable = (sql: Db) =>
  sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='lc_source_fts'`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

/** Lists all active (non-removed) source files across the given scopes. */
export const listSources = Effect.fn("LocalChatSources.listSources")(function* (
  sql: Db,
  scopes: ReadonlyArray<string>,
) {
  const uniqueScopes = uniqueNonEmpty(scopes);
  if (uniqueScopes.length === 0) return [];
  const scopesJson = encodeStringArray(uniqueScopes);
  const rows = yield* sql<RawSourceFileRow>`
    SELECT id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at
    FROM lc_source_files
    WHERE removed = 0
      AND scope IN (SELECT value FROM json_each(${scopesJson}))
    ORDER BY created_at DESC, id DESC
  `;
  return rows.map(toSourceFile);
});

/**
 * Ingests a file, plain text, or renderer-extracted pages into `lc_source_files` and `lc_source_chunks`.
 * Deduplicates active `(scope, sha256)` entries and updates `lc_settings.revision`.
 */
export const ingestSource = Effect.fn("LocalChatSources.ingestSource")(function* (
  sql: Db,
  opts: IngestSourceOptions,
) {
  const name = opts.name.trim();
  const scope = opts.scope;
  const mime = opts.mime.trim() || "application/octet-stream";

  if (!name || name.length > 260) {
    return yield* failInput("Source name must be between 1 and 260 characters.");
  }
  if (scope.length > 200) {
    return yield* failInput("Source scope is too long.");
  }

  let hashInput: Uint8Array;
  let byteLength: number;
  if (opts.data !== undefined) {
    hashInput = opts.data;
    byteLength = opts.data.byteLength;
  } else if (opts.text !== undefined) {
    hashInput = new TextEncoder().encode(opts.text);
    byteLength = hashInput.byteLength;
  } else if (opts.extractedPages !== undefined) {
    const serialized = opts.extractedPages
      .map((page) => `${page.page ?? ""}\0${page.text}`)
      .join("\n");
    hashInput = new TextEncoder().encode(serialized);
    byteLength = hashInput.byteLength;
  } else {
    return yield* failInput("Provide file bytes, text, or extracted pages.");
  }

  const sha256 = NodeCrypto.createHash("sha256").update(hashInput).digest("hex");

  // Deduplicate active (scope, sha256) rows before doing file I/O or extraction.
  const existing = (yield* sql<RawSourceFileRow>`
    SELECT id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at
    FROM lc_source_files
    WHERE scope = ${scope} AND sha256 = ${sha256} AND removed = 0
    LIMIT 1
  `)[0];
  if (existing !== undefined) {
    return toSourceFile(existing);
  }

  const id = NodeCrypto.randomBytes(16).toString("hex");
  const createdAt = opts.createdAt ?? DateTime.formatIso(yield* DateTime.now);
  const ext = fileExtension(name);
  const safeExt = /^[a-z0-9]{1,12}$/.test(ext) ? ext : "";

  // Persist raw content under <stateDir>/localchat-sources/<id>[.<ext>] when storageDir + fs are provided.
  let storedPath: string | null = null;
  if (opts.storageDir !== undefined && opts.fs !== undefined && opts.pathService !== undefined) {
    const rawPayload =
      opts.data ?? (opts.text !== undefined ? new TextEncoder().encode(opts.text) : undefined);
    if (rawPayload !== undefined) {
      yield* opts.fs.makeDirectory(opts.storageDir, { recursive: true });
      const fileName = safeExt ? `${id}.${safeExt}` : id;
      const targetPath = opts.pathService.join(opts.storageDir, fileName);
      yield* opts.fs.writeFile(targetPath, rawPayload);
      storedPath = targetPath;
    }
  }

  let status: SourceStatus = "ready";
  let error: string | null = null;
  let pagesCount: number | null = null;
  let chunks: ReadonlyArray<SourceChunk> = [];

  if (opts.extractedPages !== undefined) {
    const nonEmptyText = opts.extractedPages.some((p) => p.text.trim().length > 0);
    pagesCount = opts.extractedPages.length > 0 ? opts.extractedPages.length : null;
    if (isPdfSource(mime, name) && !nonEmptyText) {
      status = "unsupported";
      error = SCANNED_PDF_ERROR;
    } else {
      chunks = chunkSourcePages(opts.extractedPages);
      if (chunks.length === 0) {
        status = "unsupported";
        error = isPdfSource(mime, name)
          ? SCANNED_PDF_ERROR
          : "Document contains no extractable text.";
      }
    }
  } else if (isPdfSource(mime, name)) {
    if (opts.text !== undefined && opts.text.trim().length > 0) {
      chunks = chunkSourcePages([{ page: 1, text: opts.text }]);
      pagesCount = 1;
    } else {
      status = "unsupported";
      error = SCANNED_PDF_ERROR;
    }
  } else if (isDocumentTextSource(mime, name)) {
    let extracted: string | undefined = opts.text;
    if (extracted === undefined && storedPath !== null && opts.extractDocumentText !== undefined) {
      extracted = yield* opts.extractDocumentText(storedPath);
    }
    if (extracted !== undefined && extracted.trim().length > 0) {
      chunks = chunkSourcePages([{ page: null, text: extracted }]);
    } else {
      status = "failed";
      error = "Could not extract text from document.";
    }
  } else if (opts.text !== undefined) {
    if (opts.text.trim().length > 0) {
      chunks = chunkSourcePages([{ page: null, text: opts.text }]);
    } else {
      status = "unsupported";
      error = "Source contains no readable text.";
    }
  } else if (opts.data !== undefined && isPlainTextSource(mime, name, opts.data)) {
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(opts.data);
    if (decoded.trim().length > 0) {
      chunks = chunkSourcePages([{ page: null, text: decoded }]);
    } else {
      status = "unsupported";
      error = "Source contains no readable text.";
    }
  } else {
    status = "unsupported";
    error = "Unsupported binary file format.";
  }

  const totalChars = chunks.reduce((sum, chunk) => sum + chunk.body.length, 0);

  const inserted = yield* sql.withTransaction(
    Effect.gen(function* () {
      // Recheck inside transaction in case of concurrent identical upload.
      const raced = (yield* sql<RawSourceFileRow>`
        SELECT id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at
        FROM lc_source_files
        WHERE scope = ${scope} AND sha256 = ${sha256} AND removed = 0
        LIMIT 1
      `)[0];
      if (raced !== undefined) return toSourceFile(raced);

      yield* sql`
        INSERT INTO lc_source_files(
          id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at, removed
        ) VALUES (
          ${id}, ${scope}, ${name}, ${mime}, ${byteLength}, ${sha256}, ${opts.origin},
          ${opts.originRef ?? null}, ${storedPath}, ${status}, ${error}, ${totalChars}, ${pagesCount}, ${createdAt}, 0
        )
      `;

      for (const chunk of chunks) {
        yield* sql`
          INSERT INTO lc_source_chunks(file, seq, page, heading, body)
          VALUES (${id}, ${chunk.seq}, ${chunk.page}, ${chunk.heading}, ${chunk.body})
        `;
      }

      yield* sql`UPDATE lc_settings SET revision = revision + 1 WHERE id = 1`;

      return {
        id,
        scope,
        name,
        mime,
        bytes: byteLength,
        sha256,
        origin: opts.origin,
        originRef: opts.originRef ?? null,
        path: storedPath,
        status,
        error,
        chars: totalChars,
        pages: pagesCount,
        createdAt,
      } satisfies SourceFile;
    }),
  );

  return inserted;
});

/**
 * Searches indexed source chunks across `scopes` using FTS5 `bm25` ranking when `lc_source_fts`
 * exists, falling back cleanly to case-insensitive `LIKE` matching. Strictly enforces `scope IN (...)`.
 */
export const searchSourceChunks = Effect.fn("LocalChatSources.searchSourceChunks")(function* (
  sql: Db,
  params: {
    readonly scopes: ReadonlyArray<string>;
    readonly query: string;
    readonly fileId?: string | undefined;
    readonly limit?: number | undefined;
  },
) {
  const uniqueScopes = uniqueNonEmpty(params.scopes);
  const limit = Math.max(1, Math.min(params.limit ?? 10, 50));
  const rawQuery = params.query.trim();
  if (uniqueScopes.length === 0 || rawQuery.length === 0) return [];

  const scopesJson = encodeStringArray(uniqueScopes);
  const terms = extractSearchTerms(rawQuery);
  const ftsTerms = terms.filter((term) => term.length >= 3);
  const ftsAvailable = yield* hasFtsTable(sql);

  let rows: ReadonlyArray<RawSearchRow> = [];

  if (ftsAvailable && ftsTerms.length > 0) {
    const matchExpr = ftsTerms.map((term) => `"${term.replace(/"/g, '""')}"`).join(" OR ");
    const termsJson = encodeStringArray(terms);
    // Combine FTS5 bm25 with distinct-term coverage so multi-term natural-language questions rank exact hits first.
    rows =
      params.fileId !== undefined
        ? yield* sql<RawSearchRow>`
            SELECT
              f.id AS file_id,
              f.name AS file_name,
              f.mime AS mime,
              c.seq AS seq,
              c.page AS page,
              c.heading AS heading,
              c.body AS body,
              (
                bm25(lc_source_fts)
                - (
                  SELECT count(*) * 2.5
                  FROM json_each(${termsJson}) t
                  WHERE instr(lower(c.body), t.value) > 0
                     OR instr(lower(coalesce(c.heading, '')), t.value) > 0
                     OR instr(lower(f.name), t.value) > 0
                )
              ) AS score
            FROM lc_source_fts
            JOIN lc_source_chunks c ON c.rowid = lc_source_fts.rowid
            JOIN lc_source_files f ON f.id = c.file
            WHERE lc_source_fts MATCH ${matchExpr}
              AND f.removed = 0
              AND f.status = 'ready'
              AND f.id = ${params.fileId}
              AND f.scope IN (SELECT value FROM json_each(${scopesJson}))
            ORDER BY score ASC, c.seq ASC
            LIMIT ${limit}
          `
        : yield* sql<RawSearchRow>`
            SELECT
              f.id AS file_id,
              f.name AS file_name,
              f.mime AS mime,
              c.seq AS seq,
              c.page AS page,
              c.heading AS heading,
              c.body AS body,
              (
                bm25(lc_source_fts)
                - (
                  SELECT count(*) * 2.5
                  FROM json_each(${termsJson}) t
                  WHERE instr(lower(c.body), t.value) > 0
                     OR instr(lower(coalesce(c.heading, '')), t.value) > 0
                     OR instr(lower(f.name), t.value) > 0
                )
              ) AS score
            FROM lc_source_fts
            JOIN lc_source_chunks c ON c.rowid = lc_source_fts.rowid
            JOIN lc_source_files f ON f.id = c.file
            WHERE lc_source_fts MATCH ${matchExpr}
              AND f.removed = 0
              AND f.status = 'ready'
              AND f.scope IN (SELECT value FROM json_each(${scopesJson}))
            ORDER BY score ASC, c.seq ASC
            LIMIT ${limit}
          `;
  }

  // Fallback to case-insensitive LIKE scan when FTS5 is absent, terms are < 3 chars, or FTS found nothing.
  if (rows.length === 0) {
    const termsJson = encodeStringArray(terms.length > 0 ? terms : [rawQuery.toLowerCase()]);
    const likePattern = `%${rawQuery.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
    rows =
      params.fileId !== undefined
        ? yield* sql<RawSearchRow>`
            SELECT
              f.id AS file_id,
              f.name AS file_name,
              f.mime AS mime,
              c.seq AS seq,
              c.page AS page,
              c.heading AS heading,
              c.body AS body,
              -(
                (CASE WHEN lower(c.body) LIKE ${likePattern} ESCAPE '\\' THEN 5.0 ELSE 0.0 END)
                + (
                  SELECT count(*) * 2.0
                  FROM json_each(${termsJson}) t
                  WHERE lower(c.body) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(coalesce(c.heading, '')) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(f.name) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                )
              ) AS score
            FROM lc_source_chunks c
            JOIN lc_source_files f ON f.id = c.file
            WHERE f.removed = 0
              AND f.status = 'ready'
              AND f.id = ${params.fileId}
              AND f.scope IN (SELECT value FROM json_each(${scopesJson}))
              AND (
                lower(c.body) LIKE ${likePattern} ESCAPE '\\'
                OR EXISTS (
                  SELECT 1 FROM json_each(${termsJson}) t
                  WHERE lower(c.body) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(coalesce(c.heading, '')) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(f.name) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                )
              )
            ORDER BY score ASC, c.seq ASC
            LIMIT ${limit}
          `
        : yield* sql<RawSearchRow>`
            SELECT
              f.id AS file_id,
              f.name AS file_name,
              f.mime AS mime,
              c.seq AS seq,
              c.page AS page,
              c.heading AS heading,
              c.body AS body,
              -(
                (CASE WHEN lower(c.body) LIKE ${likePattern} ESCAPE '\\' THEN 5.0 ELSE 0.0 END)
                + (
                  SELECT count(*) * 2.0
                  FROM json_each(${termsJson}) t
                  WHERE lower(c.body) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(coalesce(c.heading, '')) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(f.name) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                )
              ) AS score
            FROM lc_source_chunks c
            JOIN lc_source_files f ON f.id = c.file
            WHERE f.removed = 0
              AND f.status = 'ready'
              AND f.scope IN (SELECT value FROM json_each(${scopesJson}))
              AND (
                lower(c.body) LIKE ${likePattern} ESCAPE '\\'
                OR EXISTS (
                  SELECT 1 FROM json_each(${termsJson}) t
                  WHERE lower(c.body) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(coalesce(c.heading, '')) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                     OR lower(f.name) LIKE '%' || replace(replace(replace(t.value, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' ESCAPE '\\'
                )
              )
            ORDER BY score ASC, c.seq ASC
            LIMIT ${limit}
          `;
  }

  return rows.map((row) => ({
    fileId: row.file_id,
    fileName: row.file_name,
    mime: row.mime,
    seq: row.seq,
    page: row.page,
    heading: row.heading,
    body: row.body,
    excerpt: buildExcerpt(row.body, terms),
    score: row.score,
  }));
});

/**
 * Pre-turn source retrieval for LocalChatLibrary integration.
 * Returns a compact file manifest (`[S1] report.pdf (42p), ...`), top ranked passages
 * (pinned files boosted first, then FTS5 bm25 hits) capped at `maxChars` (default 14,000),
 * and a formatted `contextText` block ready for prompt injection.
 */
export const retrieveSourcesForTurn = Effect.fn("LocalChatSources.retrieveSourcesForTurn")(
  function* (
    sql: Db,
    params: {
      readonly scopes: ReadonlyArray<string>;
      readonly query: string;
      readonly pinnedFileIds?: ReadonlyArray<string> | undefined;
      readonly maxChars?: number | undefined;
    },
  ) {
    const uniqueScopes = uniqueNonEmpty(params.scopes);
    if (uniqueScopes.length === 0) {
      return { manifest: "", files: [], passages: [], contextText: "" };
    }

    const maxChars = Math.max(500, params.maxChars ?? DEFAULT_TURN_MAX_CHARS);
    const scopesJson = encodeStringArray(uniqueScopes);

    const readyFiles = yield* sql<RawSourceFileRow>`
      SELECT id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at
      FROM lc_source_files
      WHERE removed = 0
        AND status = 'ready'
        AND scope IN (SELECT value FROM json_each(${scopesJson}))
      ORDER BY created_at ASC, rowid ASC
    `;

    if (readyFiles.length === 0) {
      return { manifest: "", files: [], passages: [], contextText: "" };
    }

    const refByFileId = new Map<string, string>();
    const fileById = new Map<string, SourceFile>();
    const manifestFiles: TurnSourceManifestEntry[] = [];

    for (let i = 0; i < readyFiles.length; i++) {
      const file = toSourceFile(readyFiles[i]!);
      const ref = `S${i + 1}`;
      refByFileId.set(file.id, ref);
      fileById.set(file.id, file);
      manifestFiles.push({
        ref,
        fileId: file.id,
        fileName: file.name,
        pages: file.pages,
        chars: file.chars,
      });
    }

    const manifest = manifestFiles
      .map((entry) =>
        entry.pages !== null && entry.pages > 0
          ? `[${entry.ref}] ${entry.fileName} (${entry.pages}p)`
          : `[${entry.ref}] ${entry.fileName}`,
      )
      .join(", ");

    const candidates: Array<{
      readonly fileId: string;
      readonly fileName: string;
      readonly seq: number;
      readonly page: number | null;
      readonly heading: string | null;
      readonly body: string;
      readonly excerpt: string;
    }> = [];
    const seen = new Set<string>();
    const pushCandidate = (candidate: (typeof candidates)[number]) => {
      const key = `${candidate.fileId}:${candidate.seq}`;
      if (seen.has(key) || !fileById.has(candidate.fileId)) return;
      seen.add(key);
      candidates.push(candidate);
    };

    const queryTerms = extractSearchTerms(params.query);

    // 1. Boost pinned files first (strictly restricted to files already verified in `scopes`).
    for (const pinnedId of params.pinnedFileIds ?? []) {
      const pinnedFile = fileById.get(pinnedId);
      if (pinnedFile === undefined) continue;
      if (params.query.trim().length > 0) {
        const pinnedHits = yield* searchSourceChunks(sql, {
          scopes: uniqueScopes,
          query: params.query,
          fileId: pinnedId,
          limit: 4,
        });
        for (const hit of pinnedHits) pushCandidate(hit);
      }
      // Ensure at least the opening chunk of a pinned source is available.
      const opening = yield* sql<RawChunkRow>`
        SELECT seq, page, heading, body
        FROM lc_source_chunks
        WHERE file = ${pinnedId}
        ORDER BY seq ASC
        LIMIT 2
      `;
      for (const chunk of opening) {
        pushCandidate({
          fileId: pinnedFile.id,
          fileName: pinnedFile.name,
          seq: chunk.seq,
          page: chunk.page,
          heading: chunk.heading,
          body: chunk.body,
          excerpt: buildExcerpt(chunk.body, queryTerms),
        });
      }
    }

    // 2. Top ranked FTS5 / fallback hits across all readable scopes.
    if (params.query.trim().length > 0) {
      const hits = yield* searchSourceChunks(sql, {
        scopes: uniqueScopes,
        query: params.query,
        limit: 24,
      });
      for (const hit of hits) pushCandidate(hit);
    }

    // 3. Pack passages within `maxChars` budget.
    const passages: TurnSourcePassage[] = [];
    let usedChars = 0;

    for (const candidate of candidates) {
      const ref = refByFileId.get(candidate.fileId);
      if (ref === undefined) continue;
      const citation = formatCitation(ref, candidate.page);
      const header = candidate.heading
        ? `${citation} ${candidate.fileName} - ${candidate.heading}`
        : `${citation} ${candidate.fileName}`;
      const remaining = maxChars - usedChars;
      if (remaining < 120) break;

      const availableBody = remaining - header.length - 4;
      if (availableBody < 60) break;

      const body =
        candidate.body.length <= availableBody
          ? candidate.body
          : `${candidate.body.slice(0, availableBody - 1).trimEnd()}…`;

      usedChars += header.length + body.length + 4;
      passages.push({
        ref,
        citation,
        fileId: candidate.fileId,
        fileName: candidate.fileName,
        page: candidate.page,
        heading: candidate.heading,
        excerpt: candidate.excerpt,
        body,
      });
    }

    const passageBlocks = passages.map((p) => {
      const title = p.heading
        ? `${p.citation} ${p.fileName} - ${p.heading}`
        : `${p.citation} ${p.fileName}`;
      return `${title}\n${p.body}`;
    });

    const contextText =
      passageBlocks.length > 0
        ? `Project sources: ${manifest}\n\nRelevant source passages (cite using tags like [S1 p.2]):\n${passageBlocks.join("\n\n")}`
        : `Project sources: ${manifest}`;

    return {
      manifest,
      files: manifestFiles,
      passages,
      contextText,
    };
  },
);

/**
 * Paginated reader for a single source file's chunks, enforcing scope checks and a byte cap (default 7.5 KB).
 * Returns `null` when the file does not exist, is removed, or is outside `scopes`.
 */
export const readSourceChunks = Effect.fn("LocalChatSources.readSourceChunks")(function* (
  sql: Db,
  params: {
    readonly scopes: ReadonlyArray<string>;
    readonly fileId: string;
    readonly startSeq?: number | undefined;
    readonly count?: number | undefined;
    readonly maxBytes?: number | undefined;
  },
) {
  const uniqueScopes = uniqueNonEmpty(params.scopes);
  if (uniqueScopes.length === 0 || !params.fileId) return null;

  const scopesJson = encodeStringArray(uniqueScopes);
  const fileRow = (yield* sql<RawSourceFileRow>`
    SELECT id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at
    FROM lc_source_files
    WHERE id = ${params.fileId}
      AND removed = 0
      AND scope IN (SELECT value FROM json_each(${scopesJson}))
    LIMIT 1
  `)[0];

  if (fileRow === undefined) return null;

  const startSeq = Math.max(0, Math.floor(params.startSeq ?? 0));
  const count = Math.max(1, Math.min(Math.floor(params.count ?? 8), 32));
  const maxBytes = Math.max(
    512,
    Math.min(params.maxBytes ?? DEFAULT_READ_MAX_BYTES, DEFAULT_READ_MAX_BYTES),
  );

  const totalRow = (yield* sql<{ readonly total: number }>`
    SELECT count(*) AS total FROM lc_source_chunks WHERE file = ${params.fileId}
  `)[0];
  const totalChunks = totalRow?.total ?? 0;

  const rows = yield* sql<RawChunkRow>`
    SELECT seq, page, heading, body
    FROM lc_source_chunks
    WHERE file = ${params.fileId} AND seq >= ${startSeq}
    ORDER BY seq ASC
    LIMIT ${count + 1}
  `;

  const chunks: SourceChunk[] = [];
  let usedBytes = 0;
  let truncatedByBudget = false;

  for (let i = 0; i < Math.min(rows.length, count); i++) {
    const row = rows[i]!;
    const chunkBytes = Buffer.byteLength(row.body, "utf8");
    if (chunks.length > 0 && usedBytes + chunkBytes > maxBytes) {
      truncatedByBudget = true;
      break;
    }
    let body = row.body;
    if (chunks.length === 0 && chunkBytes > maxBytes) {
      // Single chunk exceeds cap: trim cleanly within UTF-8 byte budget.
      let slice = body.slice(0, maxBytes);
      while (Buffer.byteLength(slice, "utf8") > maxBytes && slice.length > 0) {
        slice = slice.slice(0, slice.length - 32);
      }
      body = slice;
    }
    usedBytes += Buffer.byteLength(body, "utf8");
    chunks.push({
      seq: row.seq,
      page: row.page,
      heading: row.heading,
      body,
    });
  }

  const lastSeq = chunks.at(-1)?.seq;
  const hasMore =
    truncatedByBudget ||
    rows.length > count ||
    (lastSeq !== undefined && lastSeq + 1 < totalChunks);

  return {
    file: toSourceFile(fileRow),
    chunks,
    nextSeq: hasMore && lastSeq !== undefined ? lastSeq + 1 : null,
    totalChunks,
  };
});

/** Reads chunks around a target page or chunk sequence for UI citation preview. */
export const readSourcePreview = Effect.fn("LocalChatSources.readSourcePreview")(function* (
  sql: Db,
  params: {
    readonly fileId: string;
    readonly page?: number | undefined;
    readonly seq?: number | undefined;
    readonly count?: number | undefined;
  },
) {
  if (!params.fileId) return null;
  const fileRow = (yield* sql<RawSourceFileRow>`
    SELECT id, scope, name, mime, bytes, sha256, origin, origin_ref, path, status, error, chars, pages, created_at
    FROM lc_source_files
    WHERE id = ${params.fileId} AND removed = 0
    LIMIT 1
  `)[0];
  if (fileRow === undefined) return null;

  let startSeq = params.seq ?? 0;
  if (params.seq === undefined && params.page !== undefined) {
    const match = (yield* sql<{ readonly seq: number }>`
      SELECT seq FROM lc_source_chunks
      WHERE file = ${params.fileId} AND page = ${params.page}
      ORDER BY seq ASC
      LIMIT 1
    `)[0];
    if (match !== undefined) {
      startSeq = Math.max(0, match.seq - 1);
    }
  }

  return yield* readSourceChunks(sql, {
    scopes: [fileRow.scope],
    fileId: fileRow.id,
    startSeq,
    count: params.count ?? 6,
    maxBytes: DEFAULT_READ_MAX_BYTES,
  });
});

/** Soft-deletes sources by setting `removed = 1` (DB trigger deletes chunks and bumps `lc_settings.revision`). */
export const removeSources = Effect.fn("LocalChatSources.removeSources")(function* (
  sql: Db,
  ids: ReadonlyArray<string>,
) {
  const uniqueIds = uniqueNonEmpty(ids.filter((id) => id.trim().length > 0));
  if (uniqueIds.length === 0) return { removed: 0, paths: [] };
  const idsJson = encodeStringArray(uniqueIds);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const targets = yield* sql<{ readonly id: string; readonly path: string | null }>`
        SELECT id, path
        FROM lc_source_files
        WHERE removed = 0
          AND id IN (SELECT value FROM json_each(${idsJson}))
      `;
      if (targets.length === 0) return { removed: 0, paths: [] };
      yield* sql`
        UPDATE lc_source_files
        SET removed = 1
        WHERE removed = 0
          AND id IN (SELECT value FROM json_each(${idsJson}))
      `;
      return {
        removed: targets.length,
        paths: targets.flatMap((row) => (row.path ? [row.path] : [])),
      };
    }),
  );
});

/** Reads `lc_projects` metadata for a scope, returning defaults if no row has been persisted yet. */
export const getProjectMeta = Effect.fn("LocalChatSources.getProjectMeta")(function* (
  sql: Db,
  scope: string,
) {
  const row = (yield* sql<RawProjectRow>`
    SELECT id, isolated, instructions, icon, color, space_access
    FROM lc_projects
    WHERE id = ${scope}
    LIMIT 1
  `)[0];
  if (row === undefined) {
    return {
      id: scope,
      isolated: false,
      instructions: "",
      icon: "",
      color: "",
      spaceAccess: "all",
    } satisfies ProjectMeta;
  }
  return toProjectMeta(row);
});

/** Reads both `lc_folders` summary and `lc_projects` metadata for a project scope. */
export const getProjectFolderMeta = Effect.fn("LocalChatSources.getProjectFolderMeta")(function* (
  sql: Db,
  scope: string,
) {
  const folder =
    (yield* sql<ProjectFolderSummary>`
      SELECT id, parent, title FROM lc_folders WHERE id = ${scope} LIMIT 1
    `)[0] ?? null;
  const meta = yield* getProjectMeta(sql, scope);
  return { folder, meta };
});

/**
 * Updates `lc_projects` metadata (and optionally `lc_folders.title`), forcing `space_access = 'own'`
 * whenever `isolated = true` and bumping `lc_settings.revision`.
 */
export const updateProjectMeta = Effect.fn("LocalChatSources.updateProjectMeta")(function* (
  sql: Db,
  input: {
    readonly scope: string;
    readonly title?: string | undefined;
    readonly icon?: string | undefined;
    readonly color?: string | undefined;
    readonly instructions?: string | undefined;
    readonly isolated?: boolean | undefined;
    readonly spaceAccess?: ProjectSpaceAccess | undefined;
  },
) {
  const scope = input.scope.trim();
  if (!scope || scope.length > 200) {
    return yield* failInput("Choose a valid project.");
  }

  const nextTitle = input.title !== undefined ? input.title.trim() : undefined;
  if (nextTitle !== undefined && (nextTitle.length === 0 || nextTitle.length > 100)) {
    return yield* failInput("Use a project name of 1–100 characters.");
  }

  if (input.instructions !== undefined) {
    if (input.instructions.length > 12_000) {
      return yield* failInput("Instructions must be 12,000 characters or fewer.");
    }
    if (SENSITIVE_PATTERN.test(input.instructions)) {
      return yield* failInput("Do not save credentials in project instructions.");
    }
  }

  if (input.icon !== undefined && input.icon.length > 48) {
    return yield* failInput("Invalid project icon.");
  }
  if (input.color !== undefined && input.color.length > 32) {
    return yield* failInput("Invalid project color.");
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = yield* getProjectMeta(sql, scope);
      const isolated = input.isolated ?? existing.isolated;
      const instructions =
        input.instructions !== undefined ? input.instructions.trim() : existing.instructions;
      const icon = input.icon !== undefined ? input.icon.trim() : existing.icon;
      const color = input.color !== undefined ? input.color.trim() : existing.color;
      // Project-only isolation always locks space_access to 'own'.
      const spaceAccess: ProjectSpaceAccess = isolated
        ? "own"
        : (input.spaceAccess ?? existing.spaceAccess);

      yield* sql`
        INSERT INTO lc_projects(id, isolated, instructions, icon, color, space_access)
        VALUES (${scope}, ${isolated ? 1 : 0}, ${instructions}, ${icon}, ${color}, ${spaceAccess})
        ON CONFLICT(id) DO UPDATE SET
          isolated = excluded.isolated,
          instructions = excluded.instructions,
          icon = excluded.icon,
          color = excluded.color,
          space_access = excluded.space_access
      `;

      if (isolated) {
        yield* sql`
          UPDATE lc_entries
          SET scope = ${scope}, revision = revision + 1
          WHERE scope = ''
            AND origin_thread IN (SELECT thread_id FROM lc_thread_scope WHERE scope = ${scope})
        `;
      }

      if (nextTitle !== undefined) {
        yield* sql`UPDATE lc_folders SET title = ${nextTitle} WHERE id = ${scope}`;
      }

      yield* sql`UPDATE lc_settings SET revision = revision + 1 WHERE id = 1`;

      return {
        id: scope,
        isolated,
        instructions,
        icon,
        color,
        spaceAccess,
      } satisfies ProjectMeta;
    }),
  );
});

const ATTACHMENT_TEXT_EXTENSIONS = new Set(
  "txt md markdown csv tsv json jsonl xml yaml yml toml ini log html htm css js ts tsx jsx py rb go rs java c h cpp cs sql sh srt vtt tex".split(
    " ",
  ),
);
const MAX_ATTACHMENT_TEXT_BYTES = 4 * 1024 * 1024;

/**
 * Makes the documents attached to a message readable by any provider: their text is indexed under
 * the chat's own `thread:` scope, where retrieval quotes it and `lc_sources_read` pages through it.
 * PDFs are indexed by the page that attached them. Returns the source ids to quote first.
 */
export const ingestTurnAttachments = Effect.fn("LocalChatSources.ingestTurnAttachments")(function* <
  A extends {
    readonly id: string;
    readonly type: string;
    readonly name: string;
    readonly mimeType: string;
  },
>(
  sql: Db,
  input: {
    readonly thread: string;
    readonly attachments: ReadonlyArray<A>;
    readonly resolvePath: (attachment: A) => string | null;
    readonly fs: FileSystem.FileSystem;
  },
) {
  const files = input.attachments.filter((attachment) => attachment.type === "file");
  if (files.length === 0) return [] as ReadonlyArray<string>;
  const scope = `thread:${input.thread}`;
  for (const attachment of files) {
    const filePath = input.resolvePath(attachment);
    if (filePath === null || isPdfSource(attachment.mimeType, attachment.name)) continue;
    const document = isDocumentTextSource(attachment.mimeType, attachment.name);
    if (
      !document &&
      !attachment.mimeType.toLowerCase().startsWith("text/") &&
      !ATTACHMENT_TEXT_EXTENSIONS.has(fileExtension(attachment.name))
    )
      continue;
    // The upload already wrote a document's text beside it.
    const textPath = document ? `${filePath}.txt` : filePath;
    const info = yield* input.fs.stat(textPath).pipe(Effect.option);
    if (info._tag === "None" || Number(info.value.size) > MAX_ATTACHMENT_TEXT_BYTES) continue;
    const text = yield* input.fs.readFileString(textPath).pipe(Effect.option);
    if (text._tag === "None" || text.value.trim() === "") continue;
    yield* ingestSource(sql, {
      scope,
      name: attachment.name,
      mime: attachment.mimeType,
      origin: "attachment",
      originRef: attachment.id,
      text: text.value,
    }).pipe(Effect.ignore);
  }
  const wanted = encodeStringArray(files.flatMap((attachment) => [attachment.id, attachment.name]));
  const rows = yield* sql<{ id: string }>`
    SELECT id FROM lc_source_files
    WHERE scope = ${scope} AND removed = 0 AND status = 'ready'
      AND (origin_ref IN (SELECT value FROM json_each(${wanted})) OR name IN (SELECT value FROM json_each(${wanted})))
  `;
  return rows.map((row) => row.id);
});
