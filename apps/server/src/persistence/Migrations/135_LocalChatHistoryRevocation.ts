import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const db = yield* SqlClient.SqlClient;
  // Previously injected history can live in another chat's native session even after FTS stops
  // returning it. Re-establish the next request from permitted app history after visibility changes.
  yield* db`CREATE TRIGGER lc_revoke_history AFTER UPDATE OF archived_at,deleted_at ON orchestration_v2_projection_threads
    WHEN OLD.archived_at IS NOT NEW.archived_at OR OLD.deleted_at IS NOT NEW.deleted_at
    BEGIN UPDATE lc_settings SET revision=revision+1 WHERE id=1; END`;
  yield* db`UPDATE lc_settings SET revision=revision+1 WHERE id=1`;
});
