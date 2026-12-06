import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  addArtifactVersion,
  createArtifact,
  deleteArtifactPermanently,
  extractArtifactFences,
  getArtifact,
  listArtifacts,
  MAX_ARTIFACT_VERSION_BYTES,
  materializeReplyArtifacts,
  patchArtifact,
  updateArtifactMeta,
} from "./LocalChatArtifacts.ts";
import { runMigrations } from "./Migrations.ts";

const withFreshDb = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    yield* runMigrations();
    return yield* effect;
  }).pipe(Effect.provide(Db.layer({ filename: ":memory:" })));

it.effect("creates, versions, patches, and rejects missing or ambiguous patches", () =>
  withFreshDb(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const created = yield* createArtifact(sql, {
        scope: "",
        kind: "page",
        title: "Launch Plan",
        language: "markdown",
        body: "# Launch Plan\n\nAlpha item\nBeta item\nAlpha item",
        author: "model",
        thread: "t-1",
        message: "m-1",
        model: "claude-sonnet",
      });
      assert.strictEqual(created.artifact.head, 1);
      assert.strictEqual(created.version.seq, 1);
      assert.strictEqual(created.version.parent, null);

      const v2 = yield* addArtifactVersion(sql, {
        id: created.artifact.id,
        author: "user",
        body: "# Launch Plan\n\nAlpha item\nBeta item\nGamma item",
      });
      assert.strictEqual(v2.artifact.head, 2);
      assert.strictEqual(v2.version.seq, 2);
      assert.strictEqual(v2.version.parent, 1);

      const patched = yield* patchArtifact(sql, {
        id: created.artifact.id,
        scopes: [""],
        oldString: "Beta item",
        newString: "Beta item (done)",
        author: "model",
        thread: "t-1",
        message: "m-2",
      });
      assert.strictEqual(patched.artifact.head, 3);
      assert.strictEqual(patched.version.seq, 3);
      assert.strictEqual(patched.version.parent, 2);
      assert.include(patched.version.body ?? "", "Beta item (done)");

      const missingPatch = yield* Effect.result(
        patchArtifact(sql, {
          id: created.artifact.id,
          scopes: [""],
          oldString: "Nonexistent sentence",
          newString: "Updated",
          author: "model",
        }),
      );
      assert.strictEqual(missingPatch._tag, "Failure");

      // Duplicate text should fail as ambiguous.
      yield* addArtifactVersion(sql, {
        id: created.artifact.id,
        author: "user",
        body: "repeat line\nmiddle\nrepeat line",
      });
      const ambiguousPatch = yield* Effect.result(
        patchArtifact(sql, {
          id: created.artifact.id,
          scopes: [""],
          oldString: "repeat line",
          newString: "changed",
          author: "model",
        }),
      );
      assert.strictEqual(ambiguousPatch._tag, "Failure");

      const detail = yield* getArtifact(sql, { id: created.artifact.id, scopes: [""] });
      assert.strictEqual(detail.artifact.head, 4);
      assert.strictEqual(detail.version.seq, 4);
      assert.lengthOf(detail.versions, 4);

      const historical = yield* getArtifact(sql, {
        id: created.artifact.id,
        scopes: [""],
        seq: 1,
      });
      assert.strictEqual(historical.version.seq, 1);
      assert.include(historical.version.body ?? "", "Alpha item\nBeta item\nAlpha item");
    }),
  ),
);

it.effect("maintains FTS5 search index across head updates, title renames, and short queries", () =>
  withFreshDb(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const created = yield* createArtifact(sql, {
        scope: "",
        kind: "code",
        title: "Quantum Parser",
        language: "typescript",
        body: "export const token = 'zephyr-initial-marker';",
        author: "model",
      });

      const foundInitial = yield* listArtifacts(sql, { scopes: [""], query: "zephyr-initial" });
      assert.lengthOf(foundInitial, 1);
      assert.strictEqual(foundInitial[0]?.id, created.artifact.id);

      // Update head version; old head content must be replaced in FTS index.
      yield* addArtifactVersion(sql, {
        id: created.artifact.id,
        author: "user",
        body: "export const token = 'solstice-revised-marker';",
      });

      const oldSearch = yield* listArtifacts(sql, { scopes: [""], query: "zephyr-initial" });
      assert.lengthOf(oldSearch, 0);

      const newSearch = yield* listArtifacts(sql, { scopes: [""], query: "solstice-revised" });
      assert.lengthOf(newSearch, 1);
      assert.strictEqual(newSearch[0]?.id, created.artifact.id);

      // Renaming title updates FTS index while keeping head body searchable.
      yield* updateArtifactMeta(sql, {
        id: created.artifact.id,
        title: "Nebula Compiler",
      });
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""], query: "Quantum" }), 0);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""], query: "Nebula" }), 1);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""], query: "solstice-revised" }), 1);

      // Short (< 3 chars) query falls back cleanly without failing trigram FTS.
      const shortQuery = yield* listArtifacts(sql, { scopes: [""], query: "Ne" });
      assert.lengthOf(shortQuery, 1);
    }),
  ),
);

it.effect("supports pinning, trash, restore, and permanent delete", () =>
  withFreshDb(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const item = yield* createArtifact(sql, {
        scope: "",
        kind: "sheet",
        title: "Budget Tracker",
        language: "csv",
        body: "Item,Amount\nCoffee,5",
        author: "user",
      });

      const pinned = yield* updateArtifactMeta(sql, { id: item.artifact.id, pinned: true });
      assert.isTrue(pinned.artifact.pinned);

      const trashed = yield* updateArtifactMeta(sql, { id: item.artifact.id, trashed: true });
      assert.isNotNull(trashed.artifact.trashedAt);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""] }), 0);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""], trashed: true }), 1);

      const restored = yield* updateArtifactMeta(sql, { id: item.artifact.id, trashed: false });
      assert.isNull(restored.artifact.trashedAt);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""] }), 1);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""], trashed: true }), 0);

      const deleted = yield* deleteArtifactPermanently(sql, item.artifact.id);
      assert.isTrue(deleted.deleted);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""] }), 0);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""], query: "Budget" }), 0);

      const versionRows = yield* sql<{ seq: number }>`
        SELECT seq FROM lc_artifact_versions WHERE artifact=${item.artifact.id}`;
      assert.lengthOf(versionRows, 0);
    }),
  ),
);

it.effect("enforces strict scope isolation across Space and isolated projects", () =>
  withFreshDb(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const globalItem = yield* createArtifact(sql, {
        scope: "",
        kind: "page",
        title: "Shared Space Note",
        body: "Shared body keyword-shared",
        author: "user",
      });
      const scopeAItem = yield* createArtifact(sql, {
        scope: "project-A",
        kind: "page",
        title: "Project A Secret",
        body: "Secret A keyword-shared",
        author: "user",
      });
      const scopeBItem = yield* createArtifact(sql, {
        scope: "project-B",
        kind: "page",
        title: "Project B Secret",
        body: "Secret B keyword-shared",
        author: "user",
      });

      const listA = yield* listArtifacts(sql, { scopes: ["project-A"] });
      assert.deepStrictEqual(
        listA.map((a) => a.id),
        [scopeAItem.artifact.id],
      );

      const searchA = yield* listArtifacts(sql, { scopes: ["project-A"], query: "keyword-shared" });
      assert.deepStrictEqual(
        searchA.map((a) => a.id),
        [scopeAItem.artifact.id],
      );

      const listGlobal = yield* listArtifacts(sql, { scopes: [""] });
      assert.deepStrictEqual(
        listGlobal.map((a) => a.id),
        [globalItem.artifact.id],
      );

      // Isolated scope A cannot read or patch global or scope B artifacts.
      const readGlobalFromA = yield* Effect.result(
        getArtifact(sql, { id: globalItem.artifact.id, scopes: ["project-A"] }),
      );
      assert.strictEqual(readGlobalFromA._tag, "Failure");

      const readBFromA = yield* Effect.result(
        getArtifact(sql, { id: scopeBItem.artifact.id, scopes: ["project-A"] }),
      );
      assert.strictEqual(readBFromA._tag, "Failure");

      const patchBFromA = yield* Effect.result(
        patchArtifact(sql, {
          id: scopeBItem.artifact.id,
          scopes: ["project-A"],
          oldString: "Secret B",
          newString: "Leaked",
          author: "model",
        }),
      );
      assert.strictEqual(patchBFromA._tag, "Failure");
    }),
  ),
);

it.effect("materializes reply artifact fences idempotently and skips temporary chats", () =>
  withFreshDb(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const replyMarkdown = [
        "Here is your game and architecture diagram:",
        '```html artifact title="Space Invaders" kind="game" id="invaders"',
        "<!doctype html><html><body><h1>Invaders</h1></body></html>",
        "```",
        "",
        '```mermaid artifact title="System Flow"',
        "flowchart LR",
        "  A --> B",
        "```",
        "",
        "```ts",
        "// Regular code block is not auto-materialized",
        "const x = 1;",
        "```",
      ].join("\n");

      const fences = extractArtifactFences(replyMarkdown);
      assert.lengthOf(fences, 2);
      assert.strictEqual(fences[0]?.id, "invaders");
      assert.strictEqual(fences[0]?.kind, "game");
      assert.strictEqual(fences[1]?.kind, "diagram");

      // Temporary flag skips completely.
      const tempResult = yield* materializeReplyArtifacts(sql, {
        threadId: "t-temp",
        messageId: "m-temp",
        scope: "",
        temporary: true,
        text: replyMarkdown,
      });
      assert.lengthOf(tempResult, 0);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""] }), 0);

      // Also skips when lc_temporary has the thread recorded.
      yield* sql`INSERT INTO lc_temporary(thread_id, personalized) VALUES('t-temp-db', 0)`;
      const tempDbResult = yield* materializeReplyArtifacts(sql, {
        threadId: "t-temp-db",
        messageId: "m-temp-db",
        scope: "",
        temporary: false,
        text: replyMarkdown,
      });
      assert.lengthOf(tempDbResult, 0);

      // Normal reply materializes both artifacts.
      const firstRun = yield* materializeReplyArtifacts(sql, {
        threadId: "t-1",
        messageId: "m-1",
        scope: "",
        temporary: false,
        text: replyMarkdown,
        model: "claude-sonnet",
      });
      assert.lengthOf(firstRun, 2);

      // Repeating on the same (threadId, messageId) is idempotent.
      const secondRun = yield* materializeReplyArtifacts(sql, {
        threadId: "t-1",
        messageId: "m-1",
        scope: "",
        temporary: false,
        text: replyMarkdown,
      });
      assert.lengthOf(secondRun, 2);
      assert.lengthOf(yield* listArtifacts(sql, { scopes: [""] }), 2);

      // A follow-up reply with the same explicit id adds v2.
      const updatedReply = [
        '```html artifact title="Space Invaders" kind="game" id="invaders"',
        "<!doctype html><html><body><h1>Invaders v2</h1></body></html>",
        "```",
      ].join("\n");
      const thirdRun = yield* materializeReplyArtifacts(sql, {
        threadId: "t-1",
        messageId: "m-2",
        scope: "",
        temporary: false,
        text: updatedReply,
      });
      assert.lengthOf(thirdRun, 1);
      assert.strictEqual(thirdRun[0]?.head, 2);
    }),
  ),
);

it.effect("enforces the 2 MiB cap on create, add version, and patch", () =>
  withFreshDb(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const oversized = "a".repeat(MAX_ARTIFACT_VERSION_BYTES + 1);
      const createOversized = yield* Effect.result(
        createArtifact(sql, {
          scope: "",
          kind: "code",
          title: "Too Big",
          body: oversized,
          author: "user",
        }),
      );
      assert.strictEqual(createOversized._tag, "Failure");

      const ok = yield* createArtifact(sql, {
        scope: "",
        kind: "code",
        title: "Normal",
        body: "small placeholder",
        author: "user",
      });

      const versionOversized = yield* Effect.result(
        addArtifactVersion(sql, {
          id: ok.artifact.id,
          author: "user",
          body: oversized,
        }),
      );
      assert.strictEqual(versionOversized._tag, "Failure");

      const patchOversized = yield* Effect.result(
        patchArtifact(sql, {
          id: ok.artifact.id,
          scopes: [""],
          oldString: "placeholder",
          newString: oversized,
          author: "user",
        }),
      );
      assert.strictEqual(patchOversized._tag, "Failure");
    }),
  ),
);
