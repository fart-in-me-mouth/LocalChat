import { CommandId, ThreadId } from "@t3tools/contracts";
import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionMaintenanceV2 } from "../orchestration-v2/ProjectionMaintenance.ts";

// Delete through the normal event store so subscribers, run teardown and attachment cleanup agree.
export const discardTemporary = Effect.fn("LocalChat.discardTemporary")(function* (
  only?: string,
  waitForTeardown = true,
) {
  const db = yield* SqlClient.SqlClient,
    orchestrator = yield* OrchestratorV2,
    maintenance = yield* ProjectionMaintenanceV2;
  const rows = yield* db<{
    thread_id: string;
  }>`SELECT thread_id FROM lc_temporary WHERE ${only ?? null} IS NULL OR thread_id=${only ?? ""}`;
  for (const row of rows) {
    const threadId = ThreadId.make(row.thread_id);
    const thread = (yield* db<{
      deleted_at: string | null;
    }>`SELECT deleted_at FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}`)[0];
    if (thread && !thread.deleted_at)
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("lc-discard:" + threadId),
        threadId,
      });
    if (thread) {
      for (let attempt = 0; attempt < (waitForTeardown ? 60 : 1); attempt++) {
        yield* maintenance.purgeDeletedThread(threadId);
        if (
          !(yield* db`SELECT 1 FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} LIMIT 1`)
            .length
        )
          break;
        if (waitForTeardown) yield* Effect.sleep("150 millis");
      }
    }
    if (
      !(yield* db`SELECT 1 FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} LIMIT 1`)
        .length
    )
      yield* db`DELETE FROM lc_temporary WHERE thread_id=${threadId}`;
  }
});
