import { assert, it } from "@effect/vitest";
import {
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  RunId,
} from "@t3tools/contracts";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorV2, type OrchestratorV2Shape } from "../orchestration-v2/Orchestrator.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { changeLibrary, forkCrossesScope } from "./LocalChatLibrary.ts";
import {
  branchAnswer,
  chooseWinner,
  compareModels,
  hiddenVariantThreads,
  variantFamilyRoots,
  listVariants,
} from "./LocalChatVariants.ts";
import { runMigrations } from "./Migrations.ts";

type Command = Parameters<OrchestratorV2Shape["dispatch"]>[0];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SOURCE = uuid(1);
const claude: ModelSelection = { instanceId: ProviderInstanceId.make("claude"), model: "opus" };
const codex: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const gemini: ModelSelection = { instanceId: ProviderInstanceId.make("gemini"), model: "pro" };
const attachment = {
  type: "file" as const,
  id: "att-1",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 4,
};

const makeThread = (sql: SqlClient.SqlClient, id: string, project: string) =>
  sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},${project},'Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;

/** Two settled turns in `thread`: u1/a1 in r1, then u2/a2 in r2. */
const seedTurns = Effect.fn(function* (sql: SqlClient.SqlClient, thread: string, project: string) {
  yield* makeThread(sql, thread, project);
  for (const n of [1, 2]) {
    yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES(${thread + "-r" + n},${thread},${n},'codex','completed','2026-11-01',json_object('providerInstanceId','codex','modelSelection',json_object('model','gpt')))`;
    for (const role of ["user", "assistant"])
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json) VALUES(${thread + "-" + role[0] + n},${thread},${thread + "-r" + n},${role},0,${"2026-11-0" + n},'2026-11-01',json_object('text',${role + n}))`;
  }
});

/** Stands in for the orchestrator: records commands and projects a created or forked thread. */
const harness = (commands: Array<Command>) =>
  Layer.effect(
    OrchestratorV2,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return {
        dispatch: (command: Command) =>
          Effect.gen(function* () {
            commands.push(command);
            if (command.type === "thread.fork" || command.type === "thread.create") {
              const id = command.type === "thread.fork" ? command.targetThreadId : command.threadId;
              const project =
                command.type === "thread.fork"
                  ? (yield* sql<{
                      project_id: string;
                    }>`SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=${command.sourceThreadId}`)[0]!
                      .project_id
                  : command.projectId;
              yield* makeThread(sql, id, project);
            }
            return { sequence: 0, storedEvents: [], replayed: false };
          }).pipe(Effect.orDie),
        getThreadRecords: (threadId: string, _fields: ReadonlyArray<string>, filter?: object) =>
          Effect.gen(function* () {
            const thread = (yield* sql<{
              project_id: string;
            }>`SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}`)[0]!;
            const runId =
              filter !== undefined && "runIds" in filter
                ? (filter.runIds as ReadonlyArray<string>)[0]!
                : threadId + "-r2";
            return {
              thread: { title: "Chat", projectId: ProjectId.make(thread.project_id) },
              runs: [
                {
                  id: RunId.make(runId),
                  userMessageId: MessageId.make(runId.replace("-r", "-u")),
                  modelSelection: codex,
                },
              ],
              messages: [{ text: "original prompt", attachments: [attachment] }],
            };
          }).pipe(Effect.orDie),
      } as unknown as OrchestratorV2Shape;
    }),
  );

const registry = Layer.mock(ProviderInstanceRegistry)({
  getInstance: (id) =>
    Effect.succeed({
      driverKind: id === "claude" ? "claudeAgent" : id === "codex" ? "codex" : "geminiAcp",
    } as never),
});

const withHarness = (commands: Array<Command>) =>
  Layer.mergeAll(harness(commands), registry).pipe(
    Layer.provideMerge(Db.layer({ filename: ":memory:" })),
  );

it.effect("a fork stays inside an isolated scope and never leaves a temporary chat", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO lc_folders(id,title) VALUES('vault','Vault'),('other','Other')`;
    yield* sql`INSERT INTO lc_projects(id,isolated) VALUES('vault',1),('other',1),('sealed',1)`;
    yield* makeThread(sql, "plain", "general");
    yield* makeThread(sql, "filed", "general");
    yield* makeThread(sql, "native", "sealed");
    yield* makeThread(sql, "temp", "general");
    yield* sql`INSERT INTO lc_memberships(thread_id,folder) VALUES('filed','vault')`;
    yield* sql`INSERT INTO lc_temporary VALUES('temp',0)`;

    assert.isFalse(yield* forkCrossesScope(sql, "plain", "new-plain"));
    // An isolated T3 project is inherited by the fork itself.
    assert.isFalse(yield* forkCrossesScope(sql, "native", "new-native"));
    // A chat isolated by its folder forks only once the target is filed beside it.
    assert.isTrue(yield* forkCrossesScope(sql, "filed", "new-filed"));
    yield* sql`INSERT INTO lc_memberships(thread_id,folder) VALUES('new-filed','vault')`;
    assert.isFalse(yield* forkCrossesScope(sql, "filed", "new-filed"));
    yield* sql`INSERT INTO lc_memberships(thread_id,folder) VALUES('elsewhere','other')`;
    assert.isTrue(yield* forkCrossesScope(sql, "filed", "elsewhere"));
    assert.isTrue(yield* forkCrossesScope(sql, "plain", "elsewhere"));
    assert.isTrue(yield* forkCrossesScope(sql, "temp", "new-temp"));
    yield* sql`INSERT INTO lc_temporary VALUES('draft',1)`;
    assert.isTrue(yield* forkCrossesScope(sql, "plain", "draft"));
  }).pipe(Effect.provide(Db.layer({ filename: ":memory:" }))),
);

it.effect("regenerating keeps attachments, the chosen model and one flat family", () => {
  const commands: Array<Command> = [];
  return Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO lc_folders(id,title) VALUES('vault','Vault')`;
    yield* seedTurns(sql, SOURCE, "general");
    yield* sql`INSERT INTO lc_memberships(thread_id,folder) VALUES(${SOURCE},'vault')`;

    const first = yield* branchAnswer({
      source: SOURCE,
      message: SOURCE + "-a2",
      target: uuid(2),
      modelSelection: claude,
    });
    assert.deepStrictEqual(
      commands.map((command) => command.type),
      ["thread.fork", "message.dispatch"],
    );
    const sent = commands[1]!;
    assert.isTrue(sent.type === "message.dispatch");
    if (sent.type === "message.dispatch") {
      assert.strictEqual(sent.text, "original prompt");
      assert.deepStrictEqual(sent.attachments, [attachment]);
      assert.deepStrictEqual(sent.modelSelection, claude);
    }
    assert.deepStrictEqual(
      yield* sql`SELECT folder FROM lc_memberships WHERE thread_id=${uuid(2)}`,
      [{ folder: "vault" }],
    );

    // Regenerating the sibling's own answer adds to the original turn instead of nesting.
    yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES('v-r',${uuid(2)},1,'claude','completed','2026-11-02','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json) VALUES(${"lc-variant-msg-" + uuid(2)},${uuid(2)},'v-r','user',0,'2026-11-02','2026-11-02','{}'),('v-a',${uuid(2)},'v-r','assistant',0,'2026-11-02','2026-11-02','{}')`;
    const second = yield* branchAnswer({ source: uuid(2), message: "v-a", target: uuid(3) });
    assert.strictEqual(second.group, first.group);

    const groups = yield* listVariants(sql, uuid(3));
    assert.strictEqual(groups.length, 1);
    assert.strictEqual(groups[0]!.kind, "regenerate");
    assert.deepStrictEqual(
      groups[0]!.siblings.map((sibling) => [sibling.threadId, sibling.position, sibling.model]),
      [
        [SOURCE, 0, "gpt"],
        [uuid(2), 1, "opus"],
        [uuid(3), 2, "gpt"],
      ],
    );
    assert.strictEqual(groups[0]!.siblings[0]!.messageId, SOURCE + "-u2");
    assert.strictEqual(groups[0]!.siblings[1]!.messageId, "lc-variant-msg-" + uuid(2));

    // One conversation in the sidebar: the first chat until a sibling is chosen.
    assert.sameMembers([...(yield* hiddenVariantThreads(sql))], [uuid(2), uuid(3)]);
    yield* chooseWinner(sql, { groupId: first.group, threadId: uuid(3) });
    assert.sameMembers([...(yield* hiddenVariantThreads(sql))], [SOURCE, uuid(2)]);
    assert.deepStrictEqual(yield* variantFamilyRoots(sql), {
      [SOURCE]: SOURCE,
      [uuid(2)]: SOURCE,
      [uuid(3)]: SOURCE,
    });
    assert.strictEqual((yield* listVariants(sql, SOURCE))[0]!.winner, uuid(3));
    const stranger = yield* Effect.flip(
      chooseWinner(sql, { groupId: first.group, threadId: "someone-else" }),
    );
    assert.strictEqual(stranger._tag, "VariantError");
  }).pipe(Effect.provide(withHarness(commands)));
});

it.effect("an isolated chat branches in its own scope, and only onto a proven runtime", () => {
  const commands: Array<Command> = [];
  return Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO lc_folders(id,title) VALUES('vault','Vault')`;
    yield* changeLibrary(sql, { action: "project", scope: "vault", flag: true, text: "" });
    yield* seedTurns(sql, SOURCE, "general");
    yield* sql`INSERT INTO lc_memberships(thread_id,folder) VALUES(${SOURCE},'vault')`;

    // The source ran on Codex, which is proven, so only an unproven pick is refused.
    const unproven = yield* Effect.flip(
      branchAnswer({
        source: SOURCE,
        message: SOURCE + "-a2",
        target: uuid(2),
        modelSelection: gemini,
      }),
    );
    assert.include(unproven.message, "Project-only");
    const mixed = yield* Effect.flip(
      compareModels({
        source: SOURCE,
        prompt: "Which is faster?",
        models: [claude, codex, gemini],
        targets: [uuid(4), uuid(5), uuid(6)],
      }),
    );
    assert.include(mixed.message, "Project-only");
    assert.deepStrictEqual(commands, []);
    assert.deepStrictEqual(yield* sql`SELECT child FROM lc_variants`, []);

    yield* branchAnswer({
      source: SOURCE,
      message: SOURCE + "-a2",
      target: uuid(2),
      modelSelection: claude,
    });
    // The sibling was filed before the fork, which is what lets the orchestrator allow it.
    assert.isFalse(yield* forkCrossesScope(sql, SOURCE, uuid(2)));
    assert.deepStrictEqual(
      yield* sql`SELECT scope FROM lc_thread_scope WHERE thread_id=${uuid(2)}`,
      [{ scope: "vault" }],
    );

    yield* sql`INSERT INTO lc_temporary VALUES(${SOURCE},0)`;
    const temporary = yield* Effect.flip(
      branchAnswer({
        source: SOURCE,
        message: SOURCE + "-a2",
        target: uuid(3),
        modelSelection: claude,
      }),
    );
    assert.strictEqual(temporary._tag, "VariantError");
  }).pipe(Effect.provide(withHarness(commands)));
});

it.effect("compare sends one prompt to up to three models under one group", () => {
  const commands: Array<Command> = [];
  return Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* seedTurns(sql, SOURCE, "general");

    const tooMany = yield* Effect.flip(
      compareModels({
        source: SOURCE,
        prompt: "Which is faster?",
        models: [claude, codex, gemini, claude],
        targets: [uuid(2), uuid(3), uuid(4), uuid(5)],
      }),
    );
    assert.strictEqual(tooMany._tag, "VariantError");

    const result = yield* compareModels({
      source: SOURCE,
      prompt: "Which is faster?",
      models: [claude, codex, gemini],
      targets: [uuid(2), uuid(3), uuid(4)],
    });
    assert.deepStrictEqual(result.threads, [SOURCE, uuid(3), uuid(4)]);
    assert.deepStrictEqual(
      commands.map((command) => command.type),
      ["thread.fork", "thread.fork", "message.dispatch", "message.dispatch", "message.dispatch"],
    );
    const sends = commands.flatMap((command) =>
      command.type === "message.dispatch" ? [command] : [],
    );
    assert.deepStrictEqual(
      sends.map((command) => [command.threadId, command.modelSelection?.model, command.text]),
      [
        [SOURCE, "opus", "Which is faster?"],
        [uuid(3), "gpt", "Which is faster?"],
        [uuid(4), "pro", "Which is faster?"],
      ],
    );
    assert.deepStrictEqual(
      yield* sql`SELECT kind,winner FROM lc_variant_groups WHERE id=${result.group}`,
      [{ kind: "compare", winner: null }],
    );
    assert.deepStrictEqual(
      yield* sql`SELECT child,position,model FROM lc_variants WHERE grp=${result.group} ORDER BY position`,
      [
        { child: uuid(3), position: 1, model: "gpt" },
        { child: uuid(4), position: 2, model: "pro" },
      ],
    );

    // Comparing answers to a past turn adds a sibling per model beside the original.
    commands.length = 0;
    const past = yield* compareModels({
      source: SOURCE,
      message: SOURCE + "-a1",
      prompt: "",
      models: [claude, gemini],
      targets: [uuid(6), uuid(7)],
    });
    assert.deepStrictEqual(past.threads, [uuid(6), uuid(7)]);
    // The first turn has nothing before it, so its siblings start as new chats.
    assert.deepStrictEqual(
      commands.map((command) => command.type),
      ["thread.create", "message.dispatch", "thread.create", "message.dispatch"],
    );
    const groups = yield* listVariants(sql, SOURCE);
    assert.deepStrictEqual(
      groups.map((group) => [group.kind, group.siblings.length]),
      [
        ["compare", 3],
        ["compare", 3],
      ],
    );
  }).pipe(Effect.provide(withHarness(commands)));
});
