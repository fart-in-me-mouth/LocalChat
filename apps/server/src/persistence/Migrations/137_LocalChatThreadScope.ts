import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
// A chat's memory scope is its library folder; an isolated T3 project (e.g. an imported private chat) always wins so a folder move can never loosen it.
export default Effect.gen(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* db`CREATE VIEW lc_thread_scope AS SELECT t.thread_id AS thread_id, CASE WHEN coalesce(q.isolated,0)=1 THEN t.project_id ELSE coalesce(m.folder,t.project_id) END AS scope FROM orchestration_v2_projection_threads t LEFT JOIN lc_projects q ON q.id=t.project_id LEFT JOIN lc_memberships m ON m.thread_id=t.thread_id`;
  yield* db`UPDATE lc_settings SET revision=revision+1 WHERE id=1`;
});
