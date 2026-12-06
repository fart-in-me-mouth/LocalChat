import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";
// `n` is the stable FTS rowid; `scope` is '' (the Space) or an isolated project id.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE lc_artifacts(
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('page','slides','sheet','image','site','game','code','diagram')),
    title TEXT NOT NULL, language TEXT,
    head INTEGER NOT NULL DEFAULT 0,
    origin_thread TEXT, origin_message TEXT,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, trashed_at TEXT)`;
  yield* sql`CREATE INDEX lc_artifacts_scope ON lc_artifacts(scope, trashed_at, kind, updated_at)`;
  yield* sql`CREATE INDEX lc_artifacts_origin ON lc_artifacts(origin_thread)`;
  yield* sql`CREATE TABLE lc_artifact_versions(
    artifact TEXT NOT NULL, seq INTEGER NOT NULL,
    parent INTEGER,
    author TEXT NOT NULL CHECK(author IN ('model','user','selection')),
    body TEXT,
    blob TEXT,
    bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
    thread TEXT, message TEXT, instance TEXT, model TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(artifact, seq)) WITHOUT ROWID`;
  yield* sql`CREATE TRIGGER lc_artifact_deleted AFTER DELETE ON lc_artifacts BEGIN
    DELETE FROM lc_artifact_versions WHERE artifact=OLD.id; END`;
  // Holds the head version only, written by LocalChatArtifacts with the row. Older SQLite builds
  // may lack these FTS5 options (SQLITE_ERROR); readers then scan titles and bodies.
  yield* sql`CREATE VIRTUAL TABLE lc_artifact_fts USING fts5(title, body, content='', contentless_delete=1, tokenize='trigram remove_diacritics 1')`.pipe(
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      (cause) =>
        Effect.logWarning("Artifact search index unavailable; search will scan artifacts.", cause),
    ),
  );
});
