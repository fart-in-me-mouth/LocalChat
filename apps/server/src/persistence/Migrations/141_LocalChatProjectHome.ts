import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
// `own` sees only artifacts in its own scope; `all` may also read the Space.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE lc_projects ADD COLUMN icon TEXT NOT NULL DEFAULT ''`;
  yield* sql`ALTER TABLE lc_projects ADD COLUMN color TEXT NOT NULL DEFAULT ''`;
  yield* sql`ALTER TABLE lc_projects ADD COLUMN space_access TEXT NOT NULL DEFAULT 'all' CHECK(space_access IN ('own','all'))`;
  yield* sql`UPDATE lc_projects SET space_access='own' WHERE isolated=1`;
});
