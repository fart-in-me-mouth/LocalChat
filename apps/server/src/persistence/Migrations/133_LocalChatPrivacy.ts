import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { recreateMessageSearchTriggers } from "../../orchestration-v2/messageSearchIndex.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE lc_temporary(thread_id TEXT PRIMARY KEY, personalized INTEGER NOT NULL CHECK(personalized IN (0,1)))`;
  // Moving a chat into an isolated project also moves its formerly global saved memories.
  // Moving it out again never silently republishes them to personal memory.
  yield* sql`CREATE TRIGGER lc_scope_move AFTER UPDATE OF project_id ON orchestration_v2_projection_threads
     WHEN OLD.project_id IS NOT NEW.project_id BEGIN
     UPDATE lc_entries SET scope=NEW.project_id, revision=revision+1 WHERE scope='' AND origin_thread=NEW.thread_id AND EXISTS(SELECT 1 FROM lc_projects WHERE id=NEW.project_id AND isolated=1);
     UPDATE lc_settings SET revision=revision+1 WHERE id=1; END`;
  yield* sql`UPDATE lc_entries SET scope=(SELECT t.project_id FROM orchestration_v2_projection_threads t WHERE t.thread_id=lc_entries.origin_thread),revision=revision+1 WHERE scope='' AND EXISTS(SELECT 1 FROM orchestration_v2_projection_threads t JOIN lc_projects p ON p.id=t.project_id WHERE t.thread_id=lc_entries.origin_thread AND p.isolated=1)`;
  yield* sql`UPDATE lc_settings SET revision=revision+1 WHERE id=1`;
  yield* sql`CREATE TRIGGER lc_clear_discarded AFTER UPDATE OF title ON orchestration_v2_projection_threads
      WHEN NEW.deleted_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_messages WHERE thread_id=NEW.thread_id) BEGIN DELETE FROM lc_temporary WHERE thread_id=NEW.thread_id; END`;
  yield* recreateMessageSearchTriggers(sql);
});
