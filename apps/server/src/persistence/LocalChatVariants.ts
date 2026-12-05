import { CommandId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
class VariantError extends Schema.TaggedError<VariantError>()("VariantError", {
  message: Schema.String,
}) {}
export const branchAnswer = Effect.fn("LocalChat.branchAnswer")(function* (input: {
  source: string;
  message: string;
  target: string;
  text?: string | undefined;
}) {
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.target) ||
    input.target === input.source
  )
    return yield* new VariantError({ message: "Invalid new path." });
  const db = yield* SqlClient.SqlClient,
    service = yield* OrchestratorV2,
    threadId = ThreadId.make(input.source),
    target = ThreadId.make(input.target);
  const rec = (yield* db<{
    run_id: string;
    ordinal: number;
  }>`SELECT r.run_id,r.ordinal FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_runs r ON m.run_id=r.run_id JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id LEFT JOIN lc_projects p ON p.id=t.project_id WHERE t.thread_id=${threadId} AND t.deleted_at IS NULL AND t.archived_at IS NULL AND coalesce(p.isolated,0)=0 AND m.message_id=${input.message} AND m.role IN ('user','assistant') AND m.streaming=0 AND r.status IN ('completed','interrupted','failed') AND NOT EXISTS(SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id=t.thread_id)`)[0];
  if (!rec) return yield* new VariantError({ message: "Choose a settled turn in a regular chat." });
  const run = (yield* service.getThreadRecords(threadId, ["runs"], {
    runIds: [RunId.make(rec.run_id)],
  })).runs[0];
  if (!run) return yield* new VariantError({ message: "Turn unavailable." });
  const source = yield* service.getThreadRecords(threadId, ["messages"], {
    messageIds: [run.userMessageId],
  });
  const original = source.messages[0];
  if (!original || original.attachments.length)
    return yield* new VariantError({
      message: "Use Fork from this response and explicitly reattach files for this turn.",
    });
  const text = input.text ?? original.text;
  if (!text.trim() || text.length > 120000)
    return yield* new VariantError({ message: "Use a nonempty prompt up to 120,000 characters." });
  const prior = (yield* db<{
    run_id: string;
  }>`SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId} AND ordinal<${rec.ordinal} ORDER BY ordinal DESC LIMIT 1`)[0];
  const title = (source.thread.title + " · alternate").slice(0, 160);
  const common = {
    commandId: CommandId.make("lc-variant-" + target),
    createdBy: "user" as const,
    creationSource: "web" as const,
    title,
  };
  if (prior)
    yield* service.dispatch({
      ...common,
      type: "thread.fork",
      sourceThreadId: threadId,
      targetThreadId: target,
      sourcePoint: { type: "run", runId: RunId.make(prior.run_id) },
    });
  else
    yield* service.dispatch({
      ...common,
      type: "thread.create",
      threadId: target,
      projectId: source.thread.projectId,
      modelSelection: run.modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  yield* db`INSERT OR IGNORE INTO lc_variants(child,parent,message) VALUES(${target},${threadId},${input.message})`;
  yield* db`INSERT OR IGNORE INTO lc_memberships(thread_id,folder) SELECT ${target},folder FROM lc_memberships WHERE thread_id=${threadId}`;
  yield* service.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("lc-variant-send-" + target),
    threadId: target,
    messageId: MessageId.make("lc-variant-msg-" + target),
    text,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    modelSelection: run.modelSelection,
    createdBy: "user",
    creationSource: "web",
  });
  return { target };
});
