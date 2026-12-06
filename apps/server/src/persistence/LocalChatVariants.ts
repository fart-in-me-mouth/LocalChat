import {
  CommandId,
  MessageId,
  type ModelSelection,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ISOLATED_DRIVERS } from "./LocalChatLibrary.ts";

export class VariantError extends Schema.TaggedError<VariantError>()("VariantError", {
  message: Schema.String,
}) {}

export type VariantKind = "regenerate" | "compare";

const THREAD_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const MAX_COMPARE_MODELS = 3;
const SETTLED = ["completed", "interrupted", "failed"];
const variantMessageId = (thread: string) => "lc-variant-msg-" + thread;
const fail = (message: string) => new VariantError({ message });

/** Project-only chats stay on runtimes with a proven policy, as the send path does. */
const requireIsolatedDriver = Effect.fn("LocalChat.requireIsolatedDriver")(function* (
  selection: ModelSelection,
) {
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry);
  if (Option.isNone(registry)) return;
  const instance = yield* registry.value.getInstance(selection.instanceId);
  if (instance === undefined || !ISOLATED_DRIVERS.has(instance.driverKind))
    return yield* fail(
      "Project-only mode works with Claude and ChatGPT (Codex) models. Pick one of them for this alternative.",
    );
});

export interface BranchAnswerInput {
  readonly source: string;
  readonly message: string;
  readonly target: string;
  readonly text?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly kind?: VariantKind | undefined;
}

/**
 * Answers a settled turn again in a sibling chat, leaving the original untouched. The sibling is
 * filed in the source's scope and recorded in its variant group before any text is sent.
 */
export const branchAnswer = Effect.fn("LocalChat.branchAnswer")(function* (
  input: BranchAnswerInput,
) {
  if (!THREAD_ID.test(input.target) || input.target === input.source)
    return yield* fail("Invalid new path.");
  const db = yield* SqlClient.SqlClient,
    service = yield* OrchestratorV2;
  // Regenerating a variant's own answer adds a sibling to the original turn, so a family stays flat.
  const origin = (yield* db<{
    parent: string;
    message: string;
  }>`SELECT v.parent,v.message FROM lc_variants v JOIN orchestration_v2_projection_messages m ON m.message_id=${input.message} AND m.thread_id=v.child WHERE v.child=${input.source} AND m.run_id=(SELECT run_id FROM orchestration_v2_projection_messages WHERE message_id=${variantMessageId(input.source)})`)[0];
  const sourceId = origin?.parent ?? input.source,
    messageId = origin?.message ?? input.message;
  const threadId = ThreadId.make(sourceId),
    target = ThreadId.make(input.target);
  const rec = (yield* db<{
    run_id: string;
    ordinal: number;
    isolated: number;
  }>`SELECT r.run_id,r.ordinal,coalesce(p.isolated,0) AS isolated FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_runs r ON m.run_id=r.run_id JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id JOIN lc_thread_scope ts ON ts.thread_id=t.thread_id LEFT JOIN lc_projects p ON p.id=ts.scope WHERE t.thread_id=${threadId} AND t.deleted_at IS NULL AND t.archived_at IS NULL AND m.message_id=${messageId} AND m.role IN ('user','assistant') AND m.streaming=0 AND r.status IN ${db.in(SETTLED)} AND NOT EXISTS(SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id=t.thread_id)`)[0];
  if (!rec) return yield* fail("Choose a settled turn in a regular chat.");
  const run = (yield* service.getThreadRecords(threadId, ["runs"], {
    runIds: [RunId.make(rec.run_id)],
  })).runs[0];
  if (!run) return yield* fail("Turn unavailable.");
  const source = yield* service.getThreadRecords(threadId, ["messages"], {
    messageIds: [run.userMessageId],
  });
  const original = source.messages[0];
  if (!original) return yield* fail("Turn unavailable.");
  const text = input.text ?? original.text;
  if ((!text.trim() && original.attachments.length === 0) || text.length > 120000)
    return yield* fail("Use a nonempty prompt up to 120,000 characters.");
  const modelSelection = input.modelSelection ?? run.modelSelection;
  if (rec.isolated === 1) yield* requireIsolatedDriver(modelSelection);
  const prior = (yield* db<{
    run_id: string;
  }>`SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId} AND ordinal<${rec.ordinal} ORDER BY ordinal DESC LIMIT 1`)[0];
  const kind = input.kind ?? "regenerate";
  // The group is keyed by the turn's user message, whichever of its messages was clicked.
  const anchor = run.userMessageId;
  const group = sourceId + ":" + anchor;
  yield* db.withTransaction(
    Effect.gen(function* () {
      yield* db`INSERT OR IGNORE INTO lc_memberships(thread_id,folder) SELECT ${target},folder FROM lc_memberships WHERE thread_id=${threadId}`;
      yield* db`INSERT INTO lc_variant_groups(id,parent,message,kind,created_at) VALUES(${group},${sourceId},${anchor},${kind},strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(parent,message) DO UPDATE SET kind=CASE WHEN excluded.kind='compare' THEN 'compare' ELSE kind END`;
      yield* db`INSERT OR IGNORE INTO lc_variants(child,parent,message,grp,position,instance,model,created_at) SELECT ${target},${sourceId},${anchor},g.id,1+coalesce((SELECT max(position) FROM lc_variants WHERE grp=g.id),0),${modelSelection.instanceId},${modelSelection.model},strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM lc_variant_groups g WHERE g.parent=${sourceId} AND g.message=${anchor}`;
    }),
  );
  const title = (source.thread.title + " · alternate").slice(0, 160);
  const common = {
    commandId: CommandId.make("lc-variant-" + target),
    createdBy: "user" as const,
    creationSource: "web" as const,
    title,
  };
  yield* (
    prior
      ? service.dispatch({
          ...common,
          type: "thread.fork",
          sourceThreadId: threadId,
          targetThreadId: target,
          sourcePoint: { type: "run", runId: RunId.make(prior.run_id) },
        })
      : service.dispatch({
          ...common,
          type: "thread.create",
          threadId: target,
          projectId: source.thread.projectId,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        })
  ).pipe(
    Effect.andThen(
      service.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("lc-variant-send-" + target),
        threadId: target,
        messageId: MessageId.make(variantMessageId(target)),
        text,
        attachments: original.attachments,
        dispatchMode: { type: "start_immediately" },
        modelSelection,
        createdBy: "user",
        creationSource: "web",
      }),
    ),
    // A sibling that never started must not linger in the switcher or keep a folder slot.
    Effect.tapError(() =>
      Effect.gen(function* () {
        if (
          (yield* db`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${target}`)
            .length
        )
          return;
        yield* db`DELETE FROM lc_variants WHERE child=${target}`;
        yield* db`DELETE FROM lc_memberships WHERE thread_id=${target}`;
      }).pipe(Effect.ignore),
    ),
  );
  return { target: input.target, group, kind };
});

export interface CompareInput {
  readonly source: string;
  readonly message?: string | undefined;
  readonly prompt: string;
  readonly models: ReadonlyArray<ModelSelection>;
  /** One new thread id per model; the first is unused when the prompt is new and runs in `source`. */
  readonly targets: ReadonlyArray<string>;
  /** Creates `source` when a compare starts from an unsent draft. */
  readonly projectId?: string | undefined;
}

/**
 * Sends one prompt to up to three models side by side. A new prompt runs in the chat itself with
 * the first model and in a sibling per further model; a past turn gets one sibling per model.
 */
export const compareModels = Effect.fn("LocalChat.compareModels")(function* (input: CompareInput) {
  const db = yield* SqlClient.SqlClient,
    service = yield* OrchestratorV2;
  if (input.models.length < 2 || input.models.length > MAX_COMPARE_MODELS)
    return yield* fail("Compare two or three models.");
  if (
    input.targets.length !== input.models.length ||
    new Set(input.targets).size !== input.targets.length
  )
    return yield* fail("Invalid new path.");
  if (input.message !== undefined) {
    const made = yield* Effect.forEach(
      input.models,
      (modelSelection, index) =>
        branchAnswer({
          source: input.source,
          message: input.message!,
          target: input.targets[index]!,
          text: input.prompt || undefined,
          modelSelection,
          kind: "compare",
        }),
      { concurrency: 1 },
    );
    return { group: made[0]!.group, threads: made.map((variant) => variant.target) };
  }
  const prompt = input.prompt;
  if (!prompt.trim() || prompt.length > 120000)
    return yield* fail("Use a nonempty prompt up to 120,000 characters.");
  if (!THREAD_ID.test(input.source)) return yield* fail("Invalid chat.");
  const threadId = ThreadId.make(input.source);
  const existing = (yield* db<{
    isolated: number;
    temporary: number;
    busy: number;
  }>`SELECT coalesce(p.isolated,0) AS isolated,
      EXISTS(SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id=t.thread_id) AS temporary,
      EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id AND r.status NOT IN ('completed','interrupted','failed','cancelled','rolled_back')) AS busy
    FROM orchestration_v2_projection_threads t JOIN lc_thread_scope ts ON ts.thread_id=t.thread_id LEFT JOIN lc_projects p ON p.id=ts.scope
    WHERE t.thread_id=${threadId} AND t.deleted_at IS NULL AND t.archived_at IS NULL`)[0];
  const draftTemporary =
    existing === undefined &&
    (yield* db`SELECT 1 FROM lc_temporary WHERE thread_id=${threadId}`).length > 0;
  if (existing?.temporary === 1 || draftTemporary)
    return yield* fail("Temporary chats cannot be compared. Save the chat first.");
  if (existing?.busy === 1) return yield* fail("Wait for the current reply to finish.");
  if (existing?.isolated === 1)
    yield* Effect.forEach(input.models, requireIsolatedDriver, { discard: true });
  const first = input.models[0]!;
  if (existing === undefined) {
    if (!input.projectId) return yield* fail("Chat unavailable.");
    if (
      (yield* db`SELECT 1 FROM lc_projects WHERE id=${input.projectId} AND isolated=1`).length > 0
    )
      yield* Effect.forEach(input.models, requireIsolatedDriver, { discard: true });
    yield* service.dispatch({
      type: "thread.create",
      commandId: CommandId.make("lc-compare-create-" + input.source),
      createdBy: "user",
      creationSource: "web",
      title: prompt.trim().slice(0, 80),
      threadId,
      projectId: ProjectId.make(input.projectId),
      modelSelection: first,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  }
  const last = (yield* db<{
    run_id: string;
  }>`SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId} AND status IN ${db.in(SETTLED)} ORDER BY ordinal DESC LIMIT 1`)[0];
  const title = yield* service
    .getThreadRecords(threadId, [])
    .pipe(Effect.map((records) => records.thread));
  // The command id carries the first sibling's id, so a retried request replays rather than resends.
  const anchor = "lc-compare-msg-" + input.targets[1]!;
  const group = input.source + ":" + anchor;
  const siblings = input.models.slice(1).map((modelSelection, index) => ({
    modelSelection,
    target: input.targets[index + 1]!,
    position: index + 1,
  }));
  if (
    siblings.some((sibling) => !THREAD_ID.test(sibling.target) || sibling.target === input.source)
  )
    return yield* fail("Invalid new path.");
  yield* db.withTransaction(
    Effect.gen(function* () {
      yield* db`INSERT OR IGNORE INTO lc_variant_groups(id,parent,message,kind,created_at) VALUES(${group},${input.source},${anchor},'compare',strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
      for (const sibling of siblings) {
        yield* db`INSERT OR IGNORE INTO lc_memberships(thread_id,folder) SELECT ${sibling.target},folder FROM lc_memberships WHERE thread_id=${threadId}`;
        yield* db`INSERT OR IGNORE INTO lc_variants(child,parent,message,grp,position,instance,model,created_at) VALUES(${sibling.target},${input.source},${anchor},${group},${sibling.position},${sibling.modelSelection.instanceId},${sibling.modelSelection.model},strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
      }
    }),
  );
  const send = (thread: ThreadId, messageId: string, modelSelection: ModelSelection) =>
    service.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("lc-compare-send-" + messageId),
      threadId: thread,
      messageId: MessageId.make(messageId),
      text: prompt,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      modelSelection,
      createdBy: "user",
      creationSource: "web",
    });
  // Siblings fork before the chat itself takes the prompt, so each starts from the same history.
  yield* Effect.forEach(
    siblings,
    (sibling) => {
      const target = ThreadId.make(sibling.target);
      const common = {
        commandId: CommandId.make("lc-variant-" + sibling.target),
        createdBy: "user" as const,
        creationSource: "web" as const,
        title: (title.title + " · " + sibling.modelSelection.model).slice(0, 160),
      };
      return last
        ? service.dispatch({
            ...common,
            type: "thread.fork",
            sourceThreadId: threadId,
            targetThreadId: target,
            sourcePoint: { type: "run", runId: RunId.make(last.run_id) },
          })
        : service.dispatch({
            ...common,
            type: "thread.create",
            threadId: target,
            projectId: title.projectId,
            modelSelection: sibling.modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
    },
    { concurrency: 1 },
  ).pipe(
    Effect.tapError(() =>
      Effect.gen(function* () {
        for (const sibling of siblings) {
          if (
            (yield* db`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${sibling.target}`)
              .length
          )
            continue;
          yield* db`DELETE FROM lc_variants WHERE child=${sibling.target}`;
          yield* db`DELETE FROM lc_memberships WHERE thread_id=${sibling.target}`;
        }
      }).pipe(Effect.ignore),
    ),
  );
  yield* Effect.all(
    [
      send(threadId, anchor, first),
      ...siblings.map((sibling) =>
        send(
          ThreadId.make(sibling.target),
          variantMessageId(sibling.target),
          sibling.modelSelection,
        ),
      ),
    ],
    { concurrency: "unbounded" },
  );
  return { group, threads: [input.source, ...siblings.map((sibling) => sibling.target)] };
});

export interface VariantSibling {
  readonly threadId: string;
  readonly position: number;
  /** The user message that opens this sibling's version of the turn, in its own thread. */
  readonly messageId: string;
  readonly instance: string | null;
  readonly model: string | null;
}

export interface VariantGroup {
  readonly id: string;
  readonly parent: string;
  readonly kind: VariantKind;
  readonly winner: string | null;
  readonly createdAt: string;
  readonly siblings: ReadonlyArray<VariantSibling>;
}

interface GroupRow {
  readonly id: string;
  readonly parent: string;
  readonly message: string;
  readonly kind: VariantKind;
  readonly winner: string | null;
  readonly created_at: string;
  readonly anchor: string | null;
  readonly instance: string | null;
  readonly model: string | null;
}

/** The variant groups a chat takes part in: those on its own turns, and the one it is a sibling in. */
export const listVariants = Effect.fn("LocalChat.listVariants")(function* (
  db: SqlClient.SqlClient,
  thread: string,
) {
  const groups = yield* db<GroupRow>`SELECT g.id,g.parent,g.message,g.kind,g.winner,g.created_at,
      (SELECT u.message_id FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_messages u ON u.run_id=m.run_id AND u.role='user' WHERE m.message_id=g.message ORDER BY u.created_at LIMIT 1) AS anchor,
      (SELECT json_extract(r.payload_json,'$.providerInstanceId') FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id WHERE m.message_id=g.message) AS instance,
      (SELECT json_extract(r.payload_json,'$.modelSelection.model') FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id WHERE m.message_id=g.message) AS model
    FROM lc_variant_groups g
    WHERE g.parent=${thread} OR g.id IN(SELECT grp FROM lc_variants WHERE child=${thread})
    ORDER BY g.created_at,g.id`;
  if (groups.length === 0) return [] as ReadonlyArray<VariantGroup>;
  const children = yield* db<{
    child: string;
    grp: string;
    position: number;
    instance: string | null;
    model: string | null;
  }>`SELECT v.child,v.grp,v.position,v.instance,v.model FROM lc_variants v JOIN orchestration_v2_projection_threads t ON t.thread_id=v.child WHERE v.grp IN ${db.in(groups.map((group) => group.id))} AND t.deleted_at IS NULL ORDER BY v.position,v.created_at,v.child`;
  return groups.map((group): VariantGroup => ({
    id: group.id,
    parent: group.parent,
    kind: group.kind,
    winner: group.winner,
    createdAt: group.created_at,
    siblings: [
      {
        threadId: group.parent,
        position: 0,
        messageId: group.anchor ?? group.message,
        instance: group.instance,
        model: group.model,
      },
      ...children
        .filter((child) => child.grp === group.id)
        .map((child) => ({
          threadId: child.child,
          position: child.position,
          messageId: variantMessageId(child.child),
          instance: child.instance,
          model: child.model,
        })),
    ],
  }));
});

/**
 * Sibling chats the sidebar leaves out, so a family of variants reads as one conversation. The one
 * shown is found by following each chosen sibling down from the family's first chat.
 */
export const hiddenVariantThreads = Effect.fn("LocalChat.hiddenVariantThreads")(function* (
  db: SqlClient.SqlClient,
) {
  const edges = yield* db<{
    child: string;
    parent: string;
  }>`SELECT v.child,v.parent FROM lc_variants v JOIN orchestration_v2_projection_threads t ON t.thread_id=v.child WHERE t.deleted_at IS NULL`;
  if (edges.length === 0) return [] as ReadonlyArray<string>;
  const winners = yield* db<{
    parent: string;
    winner: string;
  }>`SELECT parent,winner FROM lc_variant_groups WHERE winner IS NOT NULL`;
  const parentOf = new Map(edges.map((edge) => [edge.child, edge.parent]));
  const chosen = new Map<string, string>();
  for (const { parent, winner } of winners)
    if (winner !== parent && parentOf.get(winner) === parent) chosen.set(parent, winner);
  const shown = new Set<string>();
  for (const parent of new Set(parentOf.values())) {
    if (parentOf.has(parent)) continue;
    let current = parent;
    const seen = new Set([current]);
    for (let next = chosen.get(current); next !== undefined && !seen.has(next);) {
      seen.add(next);
      current = next;
      next = chosen.get(current);
    }
    shown.add(current);
  }
  const family = new Set([...parentOf.keys(), ...parentOf.values()]);
  return [...family].filter((id) => !shown.has(id));
});

/**
 * Each variant chat's family, named by the family's first chat. The sidebar shows one row per
 * family, and needs this to let the open sibling stand in for the one usually shown.
 */
export const variantFamilyRoots = Effect.fn("LocalChat.variantFamilyRoots")(function* (
  db: SqlClient.SqlClient,
) {
  const edges = yield* db<{
    child: string;
    parent: string;
  }>`SELECT v.child,v.parent FROM lc_variants v JOIN orchestration_v2_projection_threads t ON t.thread_id=v.child WHERE t.deleted_at IS NULL`;
  const parentOf = new Map(edges.map((edge) => [edge.child, edge.parent]));
  const roots: Record<string, string> = {};
  for (const member of new Set([...parentOf.keys(), ...parentOf.values()])) {
    let root = member;
    const seen = new Set([root]);
    for (let next = parentOf.get(root); next !== undefined && !seen.has(next);) {
      seen.add(next);
      root = next;
      next = parentOf.get(root);
    }
    roots[member] = root;
  }
  return roots;
});

/** Records which sibling the conversation continues in. A family follows one sibling at a time. */
export const chooseWinner = Effect.fn("LocalChat.chooseWinner")(function* (
  db: SqlClient.SqlClient,
  input: { readonly groupId: string; readonly threadId: string },
) {
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const group = (yield* db<{
        parent: string;
      }>`SELECT parent FROM lc_variant_groups WHERE id=${input.groupId}`)[0];
      if (!group) return yield* fail("These alternatives are no longer available.");
      const member =
        input.threadId === group.parent ||
        (yield* db`SELECT 1 FROM lc_variants v JOIN orchestration_v2_projection_threads t ON t.thread_id=v.child WHERE v.grp=${input.groupId} AND v.child=${input.threadId} AND t.deleted_at IS NULL`)
          .length > 0;
      if (!member) return yield* fail("That reply is not one of these alternatives.");
      yield* db`UPDATE lc_variant_groups SET winner=NULL WHERE parent=${group.parent} AND id<>${input.groupId}`;
      yield* db`UPDATE lc_variant_groups SET winner=${input.threadId} WHERE id=${input.groupId}`;
      return { groupId: input.groupId, winner: input.threadId };
    }),
  );
});
