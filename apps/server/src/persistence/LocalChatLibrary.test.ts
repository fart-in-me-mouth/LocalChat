import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "./Migrations.ts";
import {
  changeLibrary,
  librarySnapshot,
  resolvePersonalContext,
  visibleTranscript,
} from "./LocalChatLibrary.ts";

const suite = it.layer(Db.layer({ filename: ":memory:" }));
suite("Local conversation context on the migrated server database", (it) => {
  it.effect(
    "isolates projects before recall, survives provider switches, forget, toggles and folder moves",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const change = (a: Parameters<typeof changeLibrary>[1]) => changeLibrary(sql, a);
        let seq = 0;
        const resolve = (
          thread: string,
          project: string,
          driver: string,
          text: string,
          pid = thread + "-" + driver,
        ) =>
          resolvePersonalContext(sql, {
            thread,
            project,
            driver,
            text,
            providerThread: pid,
            message: "m" + ++seq,
            run: "r" + seq,
          });
        const makeThread = (id: string, project: string) =>
          sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},${project},'Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
        const put = (id: string, thread: string, text: string) =>
          sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES(${id},${thread},'user',0,'2026-11-01','2026-11-01',json_object('text',${text},'createdBy','user'))`;
        yield* makeThread("home", "general");
        yield* makeThread("archiveA", "A");
        yield* makeThread("archiveB", "B");
        yield* put("xhome", "home", "My mineral marker is MEADOW-GREEN.");
        yield* put("xa", "archiveA", "The mineral marker is EMBER-PRIVATE.");
        yield* put("xb", "archiveB", "The mineral marker is OCEAN-PRIVATE.");
        for (const scope of ["A", "B"])
          yield* change({
            action: "project",
            scope,
            flag: true,
            text: "Instructions for " + scope,
          });
        yield* change({ action: "preferences", mode: "instructions", text: "GLOBAL-INSTRUCTIONS" });
        yield* change({ action: "preferences", mode: "history", flag: true });
        yield* change({ action: "add", scope: "A", mode: "source", text: "A-SOURCE" });
        yield* resolve(
          "home",
          "general",
          "codex",
          "Remember that quiz sessions should be one question at a time.",
        );
        const normal = yield* resolve(
          "followup",
          "general",
          "acpRegistry",
          "What is the mineral marker?",
        );
        assert.include(normal.text, "MEADOW-GREEN");
        assert.include(normal.text, "one question at a time");
        assert.notInclude(normal.text, "PRIVATE");
        assert.notInclude(normal.text, "A-SOURCE");
        const a = yield* resolve("a-new", "A", "claudeAgent", "Which mineral marker?");
        for (const yes of ["Instructions for A", "A-SOURCE", "EMBER-PRIVATE"])
          assert.include(a.text, yes);
        for (const no of [
          "OCEAN-PRIVATE",
          "MEADOW-GREEN",
          "GLOBAL-INSTRUCTIONS",
          "one question at a time",
        ])
          assert.notInclude(a.text, no);
        assert.isTrue(
          (yield* Effect.result(resolve("a-new", "A", "acpRegistry", "private")))._tag ===
            "Failure",
        );
        yield* change({ action: "preferences", mode: "history", flag: false });
        const off = yield* resolve("followup", "general", "acpRegistry", "my mineral marker");
        assert.notInclude(off.text, "MEADOW-GREEN");
        assert.include(off.text, "one question");
        assert.isTrue(off.fresh);
        yield* resolve("g", "general", "antigravity", "Correct that to quiz me in pairs.");
        assert.notInclude(
          (yield* resolve("followup", "general", "acpRegistry", "preferences")).text,
          "one question",
        );
        yield* resolve("g", "general", "antigravity", "Forget quiz me in pairs");
        const after = yield* resolve("followup", "general", "acpRegistry", "preferences");
        assert.isTrue(after.fresh);
        assert.notInclude(after.text, "in pairs");
        yield* change({ action: "folder", id: "f", text: "Work" });
        yield* change({ action: "folder", id: "sub", parent: "f", text: "Research" });
        assert.isTrue(
          (yield* Effect.result(
            change({ action: "folder", id: "f", parent: "sub", text: "Cycle" }),
          ))._tag === "Failure",
        );
        yield* change({ action: "move", thread: "archiveA", parent: "sub" });
        const moved = yield* resolve("a-new", "A", "claudeAgent", "project source");
        assert.include(moved.text, "A-SOURCE");
        assert.notInclude(moved.text, "GLOBAL-INSTRUCTIONS");
        assert.isTrue(
          (yield* Effect.result(change({ action: "deleteFolder", id: "sub" })))._tag === "Failure",
        );
        yield* change({ action: "deleteFolder", id: "sub", mode: "keepChats" });
        assert.isEmpty((yield* librarySnapshot(sql)).memberships);
        assert.lengthOf(
          yield* sql`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id='archiveA'`,
          1,
        );
        yield* resolve("home", "general", "codex", "Remember that I live near PEARL-SUMMIT.");
        yield* change({ action: "project", scope: "general", flag: true, text: "" });
        assert.notInclude(
          (yield* resolve("outside", "outside", "codex", "home?")).text,
          "PEARL-SUMMIT",
        );
        assert.include(
          (yield* resolve("home2", "general", "claudeAgent", "home?")).text,
          "PEARL-SUMMIT",
        );
        yield* change({ action: "add", mode: "memory", text: "PERSONAL-615" });
        yield* change({ action: "preferences", mode: "history", flag: true });
        for (const mode of ["plain", "personalized"]) {
          const id = "tmp-" + mode;
          yield* change({ action: "temporary", mode, id });
          yield* makeThread(id, "outside");
          yield* put("msg-" + id, id, "Synthetic mineral TMP-COBALT-" + mode);
          const result = yield* resolve(id, "outside", "codex", "Remember that TEMP-ONLY-" + mode);
          assert.equal(result.text.includes("PERSONAL-615"), mode === "personalized");
          assert.isFalse(
            (yield* librarySnapshot(sql)).entries.some((e) => e.body.includes("TEMP-ONLY")),
          );
          assert.isTrue((yield* Effect.result(visibleTranscript(sql, id)))._tag === "Failure");
        }
        assert.isEmpty(
          yield* sql`SELECT 1 FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH '"TMP-COBALT"'`,
        );
        assert.notInclude(
          (yield* resolve("outside2", "outside", "codex", "synthetic mineral")).text,
          "TMP-COBALT",
        );
        yield* change({ action: "temporary", mode: "regular", id: "tmp-plain" });
        assert.lengthOf(
          yield* sql`SELECT 1 FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH '"TMP-COBALT"'`,
          1,
        );
        assert.include(
          (yield* visibleTranscript(sql, "tmp-plain")).messages[0]!.text,
          "TMP-COBALT",
        );
        yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES('answer','tmp-plain','assistant',0,'2026-11-02','2026-11-02','{"text":"Portable answer"}')`;
        yield* change({ action: "saveAnswer", scope: "outside", id: "answer" });
        assert.isTrue(
          (yield* librarySnapshot(sql)).entries.some(
            (e) => e.kind === "source" && e.origin_message === "answer",
          ),
        );
        assert.isTrue(
          (yield* Effect.result(change({ action: "saveAnswer", scope: "A", id: "answer" })))
            ._tag === "Failure",
        );
        const afterArchive = () =>
          resolve(
            "reader-after-archive",
            "general",
            "claudeAgent",
            "mineral marker",
            "ongoing-reader",
          );
        yield* change({ action: "preferences", mode: "history", flag: true });
        yield* makeThread("revoked-source", "general");
        yield* put("revocable", "revoked-source", "My mineral marker is CORAL-100.");
        assert.include((yield* afterArchive()).text, "CORAL-100");
        yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at='2026-11-04' WHERE thread_id='revoked-source'`;
        const revoked = yield* afterArchive();
        assert.notInclude(revoked.text, "CORAL-100");
        assert.isTrue(revoked.fresh);
        yield* change({ action: "folder", id: "f2", text: "Zeta" });
        yield* change({ action: "reorder", id: "f2", mode: "up" });
        assert.equal((yield* librarySnapshot(sql)).folders[0]?.id, "f2");
      }),
  );
});
