import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
// A group is the original answer plus its variants ordered by `position`; `winner` is a thread id.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE lc_variant_groups(
    id TEXT PRIMARY KEY,
    parent TEXT NOT NULL, message TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'regenerate' CHECK(kind IN ('regenerate','compare')),
    winner TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(parent, message))`;
  yield* sql`ALTER TABLE lc_variants ADD COLUMN grp TEXT`;
  yield* sql`ALTER TABLE lc_variants ADD COLUMN position INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE lc_variants ADD COLUMN instance TEXT`;
  yield* sql`ALTER TABLE lc_variants ADD COLUMN model TEXT`;
  yield* sql`ALTER TABLE lc_variants ADD COLUMN created_at TEXT`;
  yield* sql`INSERT INTO lc_variant_groups(id,parent,message,created_at)
    SELECT DISTINCT parent||':'||message, parent, message, datetime('now') FROM lc_variants`;
  yield* sql`UPDATE lc_variants SET grp=parent||':'||message`;
  yield* sql`CREATE INDEX lc_variants_grp ON lc_variants(grp, position)`;
  yield* sql`CREATE TRIGGER lc_variant_thread_deleted AFTER DELETE ON orchestration_v2_projection_threads BEGIN
    DELETE FROM lc_variants WHERE child=OLD.thread_id;
    UPDATE lc_variant_groups SET winner=NULL WHERE winner=OLD.thread_id; END`;
});
