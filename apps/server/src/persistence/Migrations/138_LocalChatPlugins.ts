import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
// `config` holds non-secret JSON only; `secret` is a LocalChatSecrets name, never a value.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE lc_plugins(
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('builtin','mcp')),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
    status TEXT NOT NULL DEFAULT 'setup' CHECK(status IN ('setup','ready','error')),
    config TEXT NOT NULL DEFAULT '{}',
    secret TEXT,
    account TEXT,
    error TEXT,
    updated_at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE lc_plugin_grants(plugin TEXT NOT NULL, tool TEXT NOT NULL, PRIMARY KEY(plugin,tool)) WITHOUT ROWID`;
  yield* sql`CREATE TRIGGER lc_plugin_delete AFTER DELETE ON lc_plugins BEGIN DELETE FROM lc_plugin_grants WHERE plugin=OLD.id; END`;
});
