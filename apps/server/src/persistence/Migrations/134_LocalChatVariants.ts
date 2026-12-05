import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* db`CREATE TABLE lc_variants(child TEXT PRIMARY KEY,parent TEXT NOT NULL, message TEXT NOT NULL)`;
  yield* db`CREATE INDEX lc_variants_parent ON lc_variants(parent)`;
});
