import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* db`CREATE TABLE lc_vault_imports(thread_id TEXT PRIMARY KEY, digest TEXT NOT NULL)`;
  yield* db`CREATE TABLE lc_import_labels(message_id TEXT PRIMARY KEY,instance TEXT,model TEXT)`;
  yield* db`CREATE TRIGGER lc_clear_import_labels AFTER DELETE ON orchestration_v2_projection_messages BEGIN DELETE FROM lc_import_labels WHERE message_id=OLD.message_id; END`;
});
