import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as LocalChatEvents from "../LocalChatEvents.ts";
import {
  BUILTIN_RESPONSE_STYLES,
  buildActiveStyleInstruction,
  deleteCustomResponseStyle,
  loadResponseStyles,
  MAX_CUSTOM_RESPONSE_STYLES,
  MAX_STYLE_INSTRUCTION_CHARS,
  setActiveResponseStyle,
  STYLES_FILENAME,
  upsertCustomResponseStyle,
} from "./styles.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, LocalChatEvents.layer);
const suite = it.layer(testLayer);

const withTempStateDir = <A, E, R>(fn: (stateDir: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-styles-test-" });
      return yield* fn(dir);
    }),
  );

suite("LocalChat Response Styles", (it) => {
  it.effect("returns built-in defaults and empty instruction when no styles file exists", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          BUILTIN_RESPONSE_STYLES.map((style) => style.id),
          ["normal", "concise", "explanatory", "formal", "socratic"],
        );

        const state = yield* loadResponseStyles(stateDir);
        assert.deepStrictEqual(state, { activeId: "normal", custom: [] });

        const instruction = yield* buildActiveStyleInstruction(stateDir);
        assert.strictEqual(instruction, "");
      }),
    ),
  );

  it.effect("falls back safely when the persisted JSON file is corrupt", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(path.join(stateDir, STYLES_FILENAME), "{not valid json");

        const state = yield* loadResponseStyles(stateDir);
        assert.deepStrictEqual(state, { activeId: "normal", custom: [] });
      }),
    ),
  );

  it.effect(
    "switches active built-in styles, persists atomically, and publishes styles events",
    () =>
      withTempStateDir((stateDir) =>
        Effect.gen(function* () {
          const events = yield* LocalChatEvents.LocalChatEvents;
          const received = yield* Ref.make<ReadonlyArray<LocalChatEvents.LocalChatEvent>>([]);
          const fiber = yield* Effect.forkChild(
            events.stream.pipe(
              Stream.take(2),
              Stream.runForEach((event) => Ref.update(received, (list) => [...list, event])),
            ),
          );
          // Yield once so subscription is active before publishing.
          yield* Effect.yieldNow;

          const updated = yield* setActiveResponseStyle("concise", stateDir);
          assert.strictEqual(updated.activeId, "concise");

          yield* Fiber.await(fiber);
          const captured = yield* Ref.get(received);
          assert.isTrue(
            captured.some((event) => event.topic === "styles" && event.id === "concise"),
          );

          const reloaded = yield* loadResponseStyles(stateDir);
          assert.strictEqual(reloaded.activeId, "concise");

          const conciseInstruction = yield* buildActiveStyleInstruction(stateDir);
          assert.isTrue(conciseInstruction.includes("Response style (Concise):"));
          assert.isTrue(conciseInstruction.toLowerCase().includes("concise"));

          // Switching back to normal clears the instruction block.
          yield* setActiveResponseStyle("normal", stateDir);
          const normalInstruction = yield* buildActiveStyleInstruction(stateDir);
          assert.strictEqual(normalInstruction, "");

          // Unknown style ID fails with not_found.
          const missing = yield* Effect.result(setActiveResponseStyle("does-not-exist", stateDir));
          assert.strictEqual(missing._tag, "Failure");
          if (missing._tag === "Failure") {
            assert.strictEqual(missing.failure.code, "not_found");
          }
        }),
      ),
  );

  it.effect("supports custom style CRUD, resets activeId on delete, and protects built-ins", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        // Create
        const created = yield* upsertCustomResponseStyle(
          {
            name: "Executive Brief",
            description: "Bullets with bottom line up front",
            instruction: "Start with a one-sentence TL;DR, then give three concise bullet points.",
          },
          stateDir,
        );
        assert.strictEqual(created.style.name, "Executive Brief");
        assert.strictEqual(created.state.custom.length, 1);

        // Activate custom style and verify buildActiveStyleInstruction
        yield* setActiveResponseStyle(created.style.id, stateDir);
        const activeInstruction = yield* buildActiveStyleInstruction(stateDir);
        assert.strictEqual(
          activeInstruction,
          "Response style (Executive Brief): Start with a one-sentence TL;DR, then give three concise bullet points.",
        );

        // Update existing custom style
        const edited = yield* upsertCustomResponseStyle(
          {
            id: created.style.id,
            name: "Executive Memo",
            description: "Tight memo format",
            instruction: "Lead with the recommendation followed by crisp supporting facts.",
          },
          stateDir,
        );
        assert.strictEqual(edited.state.custom.length, 1);
        assert.strictEqual(edited.style.name, "Executive Memo");
        assert.strictEqual(
          yield* buildActiveStyleInstruction(stateDir),
          "Response style (Executive Memo): Lead with the recommendation followed by crisp supporting facts.",
        );

        // Cannot modify or delete built-in styles
        const editBuiltin = yield* Effect.result(
          upsertCustomResponseStyle(
            { id: "formal", name: "Fake Formal", instruction: "Override built-in." },
            stateDir,
          ),
        );
        assert.strictEqual(editBuiltin._tag, "Failure");
        if (editBuiltin._tag === "Failure") {
          assert.strictEqual(editBuiltin.failure.code, "invalid_input");
        }

        const deleteBuiltin = yield* Effect.result(deleteCustomResponseStyle("socratic", stateDir));
        assert.strictEqual(deleteBuiltin._tag, "Failure");
        if (deleteBuiltin._tag === "Failure") {
          assert.strictEqual(deleteBuiltin.failure.code, "invalid_input");
        }

        // Delete active custom style -> falls back to "normal"
        const afterDelete = yield* deleteCustomResponseStyle(created.style.id, stateDir);
        assert.strictEqual(afterDelete.custom.length, 0);
        assert.strictEqual(afterDelete.activeId, "normal");
        assert.strictEqual(yield* buildActiveStyleInstruction(stateDir), "");
      }),
    ),
  );

  it.effect(
    "rejects credential-like text, overly long instructions, and exceeding 20 custom styles",
    () =>
      withTempStateDir((stateDir) =>
        Effect.gen(function* () {
          const secrets = [
            "Use API key sk-proj-abcdefghijklmnopqrstuvwxyz1234 when answering",
            "Authenticate with Bearer abcdefghijklmnopqrstuvwxyz123456",
            "Token ghp_1234567890abcdefghij1234567890",
            "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0B",
          ];

          for (const text of secrets) {
            const rejected = yield* Effect.result(
              upsertCustomResponseStyle({ name: "Leaky", instruction: text }, stateDir),
            );
            assert.strictEqual(rejected._tag, "Failure");
            if (rejected._tag === "Failure") {
              assert.strictEqual(rejected.failure.code, "invalid_input");
            }
          }

          const tooLong = yield* Effect.result(
            upsertCustomResponseStyle(
              { name: "Verbose", instruction: "a".repeat(MAX_STYLE_INSTRUCTION_CHARS + 1) },
              stateDir,
            ),
          );
          assert.strictEqual(tooLong._tag, "Failure");
          if (tooLong._tag === "Failure") {
            assert.strictEqual(tooLong.failure.code, "invalid_input");
          }

          // Fill up to MAX_CUSTOM_RESPONSE_STYLES (20), then verify 21st is rejected
          for (let i = 0; i < MAX_CUSTOM_RESPONSE_STYLES; i++) {
            yield* upsertCustomResponseStyle(
              { name: `Style ${i + 1}`, instruction: `Custom directive #${i + 1}.` },
              stateDir,
            );
          }
          const overflow = yield* Effect.result(
            upsertCustomResponseStyle({ name: "Style 21", instruction: "One too many." }, stateDir),
          );
          assert.strictEqual(overflow._tag, "Failure");
          if (overflow._tag === "Failure") {
            assert.strictEqual(overflow.failure.code, "limit_exceeded");
          }
        }),
      ),
  );
});
