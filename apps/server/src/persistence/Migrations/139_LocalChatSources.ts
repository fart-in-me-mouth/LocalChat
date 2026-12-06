import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";
// `scope` is '' (personal), a folder/project id, or 'thread:<threadId>'.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE lc_source_files(
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    name TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('upload','attachment','url','drive','artifact')),
    origin_ref TEXT,
    path TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed','unsupported')),
    error TEXT, chars INTEGER NOT NULL DEFAULT 0, pages INTEGER,
    created_at TEXT NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1)))`;
  yield* sql`CREATE INDEX lc_source_files_scope ON lc_source_files(scope, removed, status)`;
  yield* sql`CREATE UNIQUE INDEX lc_source_files_dedupe ON lc_source_files(scope, sha256) WHERE removed=0`;
  yield* sql`CREATE TABLE lc_source_chunks(
    rowid INTEGER PRIMARY KEY, file TEXT NOT NULL, seq INTEGER NOT NULL,
    page INTEGER, heading TEXT, body TEXT NOT NULL, UNIQUE(file, seq))`;
  // A removed source must stop being searchable and stop living in provider-side context.
  yield* sql`CREATE TRIGGER lc_source_removed AFTER UPDATE OF removed ON lc_source_files WHEN NEW.removed=1 BEGIN
    DELETE FROM lc_source_chunks WHERE file=NEW.id;
    UPDATE lc_settings SET revision=revision+1 WHERE id=1; END`;
  yield* sql`CREATE TRIGGER lc_source_thread_deleted AFTER DELETE ON orchestration_v2_projection_threads BEGIN
    UPDATE lc_source_files SET removed=1 WHERE scope='thread:'||OLD.thread_id AND removed=0; END`;
  // Older SQLite builds may lack the trigram tokenizer (SQLITE_ERROR); readers then scan chunks.
  const created =
    yield* sql`CREATE VIRTUAL TABLE lc_source_fts USING fts5(body, content='lc_source_chunks', content_rowid='rowid', tokenize='trigram remove_diacritics 1')`.pipe(
      Effect.as(true),
      Effect.catchIf(
        (cause) =>
          Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
        (cause) =>
          Effect.logWarning(
            "Source search index unavailable; search will scan chunks.",
            cause,
          ).pipe(Effect.as(false)),
      ),
    );
  if (!created) return;
  yield* sql`CREATE TRIGGER lc_source_chunks_ai AFTER INSERT ON lc_source_chunks BEGIN
    INSERT INTO lc_source_fts(rowid, body) VALUES (NEW.rowid, NEW.body); END`;
  yield* sql`CREATE TRIGGER lc_source_chunks_ad AFTER DELETE ON lc_source_chunks BEGIN
    INSERT INTO lc_source_fts(lc_source_fts, rowid, body) VALUES ('delete', OLD.rowid, OLD.body); END`;
});
