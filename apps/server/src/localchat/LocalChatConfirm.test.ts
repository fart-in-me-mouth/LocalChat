import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { runMigrations } from "../persistence/Migrations.ts";
import * as LocalChatConfirm from "./LocalChatConfirm.ts";
import * as LocalChatEvents from "./LocalChatEvents.ts";

const layer = LocalChatConfirm.layer.pipe(
  Layer.provideMerge(LocalChatEvents.layer),
  Layer.provideMerge(
    Layer.effectDiscard(runMigrations()).pipe(
      Layer.provideMerge(Db.layer({ filename: ":memory:" })),
    ),
  ),
);
const ask = {
  threadId: "thread-1",
  plugin: "google",
  tool: "gmail_send",
  title: "Send?",
  summary: "To a@b.c",
};

it.layer(layer)("LocalChatConfirm", (it) => {
  it.effect("returns the user's decision, expires unanswered requests, and remembers Always", () =>
    Effect.gen(function* () {
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;
      const events = yield* LocalChatEvents.LocalChatEvents;
      const seen = yield* events.stream.pipe(
        Stream.filter((event) => event.topic === "confirm"),
        Stream.take(6),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      const pendingId = Effect.gen(function* () {
        yield* Effect.yieldNow;
        const pending = yield* confirm.pending;
        assert.strictEqual(pending.length, 1);
        assert.strictEqual(pending[0]!.thread, "thread-1");
        assert.strictEqual(pending[0]!.title, "Send?");
        return pending[0]!.id;
      });

      const declined = yield* Effect.forkChild(confirm.request(ask));
      assert.isTrue(yield* confirm.decide({ id: yield* pendingId, decision: "declined" }));
      assert.strictEqual(yield* Fiber.join(declined), "declined");
      assert.deepStrictEqual(yield* confirm.pending, []);

      const expired = yield* Effect.forkChild(confirm.request(ask));
      const expiredId = yield* pendingId;
      yield* TestClock.adjust(Duration.seconds(119));
      assert.strictEqual((yield* confirm.pending).length, 1);
      yield* TestClock.adjust(Duration.seconds(2));
      assert.strictEqual(yield* Fiber.join(expired), "expired");
      // Answering after it is gone changes nothing.
      assert.isFalse(yield* confirm.decide({ id: expiredId, decision: "accepted", always: true }));

      const accepted = yield* Effect.forkChild(confirm.request(ask));
      assert.isTrue(
        yield* confirm.decide({ id: yield* pendingId, decision: "accepted", always: true }),
      );
      assert.strictEqual(yield* Fiber.join(accepted), "accepted");
      // Granted: the same plugin and tool no longer asks, and another tool still does.
      assert.strictEqual(yield* confirm.request(ask), "accepted");
      assert.deepStrictEqual(yield* confirm.pending, []);
      const other = yield* Effect.forkChild(confirm.request({ ...ask, tool: "gmail_delete" }));
      yield* pendingId;
      yield* Fiber.interrupt(other);
      assert.deepStrictEqual(yield* confirm.pending, []);

      assert.deepStrictEqual(
        Array.from(yield* Fiber.join(seen), (event) => (event.data as { state: string }).state),
        ["pending", "declined", "pending", "expired", "pending", "accepted"],
      );
    }),
  );
});
