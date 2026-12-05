import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE lc_settings (id INTEGER PRIMARY KEY CHECK(id=1), saved INTEGER NOT NULL DEFAULT 1, history INTEGER NOT NULL DEFAULT 0, instructions TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1)`;
  yield* sql`INSERT INTO lc_settings(id) VALUES (1)`;
  yield* sql`CREATE TABLE lc_projects (id TEXT PRIMARY KEY, isolated INTEGER NOT NULL DEFAULT 0, instructions TEXT NOT NULL DEFAULT '')`;
  yield* sql`CREATE TABLE lc_entries (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('memory','source')), scope TEXT NOT NULL, body TEXT NOT NULL, origin_thread TEXT, origin_message TEXT, revision INTEGER NOT NULL DEFAULT 1, removed INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE INDEX lc_entries_scope ON lc_entries(scope, kind, removed)`;
  yield* sql`CREATE TABLE lc_folders (id TEXT PRIMARY KEY, parent TEXT REFERENCES lc_folders(id), title TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE TABLE lc_memberships (thread_id TEXT PRIMARY KEY, folder TEXT REFERENCES lc_folders(id))`;
  yield* sql`CREATE TABLE lc_context (run_id TEXT PRIMARY KEY, provider_thread TEXT NOT NULL, scope TEXT NOT NULL, revision INTEGER NOT NULL, sources TEXT NOT NULL)`;
  yield* sql`CREATE INDEX lc_context_provider ON lc_context(provider_thread)`;
  yield* sql`CREATE TABLE lc_commands (message_id TEXT PRIMARY KEY)`;
  yield* sql`CREATE TRIGGER lc_delete_membership AFTER DELETE ON orchestration_v2_projection_threads BEGIN DELETE FROM lc_memberships WHERE thread_id=OLD.thread_id; END`;
  yield* sql`CREATE TRIGGER lc_delete_sources_used AFTER DELETE ON orchestration_v2_projection_runs BEGIN DELETE FROM lc_context WHERE run_id=OLD.run_id; END`;
});
