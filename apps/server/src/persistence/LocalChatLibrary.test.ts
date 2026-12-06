import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { isThreadWebSearchAllowed } from "../localchat/mcp/LocalChatToolContext.ts";
import { runMigrations } from "./Migrations.ts";
import { ingestSource } from "./LocalChatSources.ts";
import {
  changeLibrary,
  inspectReference,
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

const folderSuite = it.layer(Db.layer({ filename: ":memory:" }));
folderSuite("Library folders as projects", (it) => {
  it.effect(
    "applies folder instructions, sources and isolation to chats inside the folder only",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const change = (a: Parameters<typeof changeLibrary>[1]) => changeLibrary(sql, a);
        let seq = 0;
        const resolve = (thread: string, driver: string, text: string) =>
          resolvePersonalContext(sql, {
            thread,
            project: "scratch",
            driver,
            text,
            providerThread: thread + "-" + driver,
            message: "m" + ++seq,
            run: "r" + seq,
          });
        const makeThread = (id: string) =>
          sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},'scratch','Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
        const put = (id: string, thread: string, text: string) =>
          sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES(${id},${thread},'user',0,'2026-11-01','2026-11-01',json_object('text',${text},'createdBy','user'))`;
        yield* makeThread("in");
        yield* makeThread("out");
        yield* makeThread("other");
        yield* change({ action: "folder", id: "F", text: "Folder" });
        yield* change({ action: "folder", id: "G", text: "Other folder" });
        yield* change({ action: "project", scope: "F", flag: false, text: "FOLDER-RULES" });
        yield* change({ action: "add", scope: "F", mode: "source", text: "FOLDER-NOTES" });
        yield* change({ action: "move", thread: "in", parent: "F" });
        yield* change({ action: "move", thread: "other", parent: "G" });

        const inside = yield* resolve("in", "codex", "hello there");
        assert.include(inside.text, "FOLDER-RULES");
        assert.include(inside.text, "FOLDER-NOTES");
        for (const t of ["out", "other"]) {
          const r = yield* resolve(t, "codex", "hello there");
          assert.notInclude(r.text, "FOLDER-RULES");
          assert.notInclude(r.text, "FOLDER-NOTES");
        }

        yield* change({ action: "move", thread: "in", parent: "G" });
        const moved = yield* resolve("in", "codex", "hello there");
        assert.notInclude(moved.text, "FOLDER-RULES");
        assert.notInclude(moved.text, "FOLDER-NOTES");
        yield* change({ action: "move", thread: "in", parent: "F" });
        assert.include((yield* resolve("in", "codex", "hello there")).text, "FOLDER-RULES");
        yield* change({ action: "move", thread: "in" });
        const removed = yield* resolve("in", "codex", "hello there");
        assert.notInclude(removed.text, "FOLDER-RULES");
        assert.notInclude(removed.text, "FOLDER-NOTES");

        // Project-only memory on a folder.
        yield* change({ action: "preferences", mode: "instructions", text: "GLOBAL-INSTRUCTIONS" });
        yield* change({ action: "preferences", mode: "history", flag: true });
        yield* change({ action: "add", mode: "memory", text: "GLOBAL-MEMORY quartz" });
        yield* put("outmsg", "out", "The quartz marker is OUTSIDE-MARKER.");
        yield* makeThread("in2");
        yield* put("inmsg", "in2", "The quartz marker is INSIDE-MARKER.");
        yield* change({ action: "project", scope: "F", flag: true, text: "FOLDER-RULES" });
        yield* change({ action: "move", thread: "in", parent: "F" });
        yield* change({ action: "move", thread: "in2", parent: "F" });
        // Only runtimes with a policy test may answer here; Codex sees exactly what Claude does.
        for (const unproven of ["cursor", "opencode", "geminiAcp", ""])
          assert.isTrue(
            (yield* Effect.result(resolve("in", unproven, "quartz")))._tag === "Failure",
          );
        const codexIso = yield* resolve("in", "codex", "quartz marker");
        assert.include(codexIso.text, "FOLDER-RULES");
        assert.include(codexIso.text, "INSIDE-MARKER");
        for (const no of ["GLOBAL-INSTRUCTIONS", "GLOBAL-MEMORY", "OUTSIDE-MARKER"])
          assert.notInclude(codexIso.text, no);
        const iso = yield* resolve("in", "claudeAgent", "quartz marker");
        assert.include(iso.text, "FOLDER-RULES");
        assert.include(iso.text, "INSIDE-MARKER");
        for (const no of ["GLOBAL-INSTRUCTIONS", "GLOBAL-MEMORY", "OUTSIDE-MARKER"])
          assert.notInclude(iso.text, no);
        assert.isTrue(iso.fresh);
        // Memories saved from an isolated-folder chat stay in the folder.
        yield* resolve("in", "claudeAgent", "Remember that FOLDER-SECRET-FACT is blue.");
        const outside = yield* resolve("out", "codex", "FOLDER-SECRET-FACT blue quartz marker");
        assert.notInclude(outside.text, "FOLDER-SECRET-FACT");
        assert.notInclude(outside.text, "INSIDE-MARKER");
        assert.include(outside.text, "GLOBAL-MEMORY");
        assert.include(
          (yield* resolve("in", "claudeAgent", "FOLDER-SECRET-FACT")).text,
          "FOLDER-SECRET-FACT",
        );
        // Isolated folders cannot be deleted out from under their chats.
        assert.isTrue(
          (yield* Effect.result(change({ action: "deleteFolder", id: "F", mode: "keepChats" })))
            ._tag === "Failure",
        );
        // A chat in an isolated T3 project stays isolated when moved into a regular folder.
        yield* makeThread("vault");
        yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='vault-p' WHERE thread_id='vault'`;
        yield* sql`INSERT INTO lc_projects(id,isolated,instructions) VALUES('vault-p',1,'')`;
        yield* change({ action: "move", thread: "vault", parent: "G" });
        const vault = yield* resolve("vault", "claudeAgent", "quartz");
        assert.notInclude(vault.text, "GLOBAL-MEMORY");
      }),
  );
});

const sourceSuite = it.layer(Db.layer({ filename: ":memory:" }));
sourceSuite("Sources and composer modes in the outgoing context", (it) => {
  it.effect("quotes readable sources with citations and turns chips into tool directions", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const makeThread = (id: string, project: string) =>
        sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},${project},'Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
      let seq = 0;
      const resolve = (thread: string, project: string, driver: string, text: string) =>
        resolvePersonalContext(sql, {
          thread,
          project,
          driver,
          text,
          providerThread: thread + "-" + driver,
          message: "sm" + ++seq,
          run: "sr" + seq,
        });
      const add = (scope: string, name: string, text: string) =>
        ingestSource(sql, { scope, name, mime: "text/plain", origin: "upload", text });
      yield* makeThread("open", "general");
      yield* makeThread("sealed", "S");
      yield* makeThread("temp", "general");
      yield* changeLibrary(sql, { action: "project", scope: "S", flag: true, text: "" });
      yield* sql`INSERT INTO lc_temporary VALUES('temp',0)`;
      const personal = yield* add(
        "",
        "handbook.txt",
        "The kiln schedule is PERSONAL-KILN every Friday.",
      );
      yield* add("S", "sealed.txt", "The kiln schedule is SEALED-KILN on Mondays.");
      yield* add("thread:temp", "upload.txt", "The kiln schedule is ATTACHED-KILN at noon.");

      const open = yield* resolve(
        "open",
        "general",
        "codex",
        "@Web search what is the kiln schedule?",
      );
      assert.include(open.text, "PERSONAL-KILN");
      assert.include(open.text, "[S1]");
      assert.include(open.text, "lc_web_search");
      assert.include(open.text, "Do not search the web when you can already answer");
      assert.notInclude(open.text, "Call lc_web_search before answering");
      assert.isTrue(isThreadWebSearchAllowed("open"));
      for (const no of ["SEALED-KILN", "ATTACHED-KILN"]) assert.notInclude(open.text, no);

      // Without @Web search (composer toggle off), web search is explicitly blocked for the turn.
      const webOff = yield* resolve("open", "general", "codex", "what is 2 + 2?");
      assert.isFalse(isThreadWebSearchAllowed("open"));
      assert.include(webOff.text, "Web search is turned off for this chat");
      assert.notInclude(webOff.text, "lc_web_search");

      // Disabling the global web-search plugin blocks @Web search too.
      yield* sql`INSERT INTO lc_plugins(id,kind,enabled,status,updated_at) VALUES('web-search','builtin',0,'ready','2026-12-01') ON CONFLICT(id) DO UPDATE SET enabled=0`;
      const pluginOff = yield* resolve("open", "general", "codex", "@Web search kiln schedule");
      assert.isFalse(isThreadWebSearchAllowed("open"));
      assert.include(pluginOff.text, "turned off under Plugins");
      assert.notInclude(pluginOff.text, "lc_web_search");

      // Scheduled tasks inherit the global web-search plugin toggle.
      const schedOff = yield* resolvePersonalContext(sql, {
        thread: "open",
        project: "general",
        driver: "codex",
        text: "Daily briefing",
        providerThread: "open-codex",
        message: "sm-sched-off",
        run: "sr-sched-off",
        scheduledTask: true,
      });
      assert.isFalse(isThreadWebSearchAllowed("open"));
      assert.include(schedOff.text, "Web search is turned off");
      yield* sql`UPDATE lc_plugins SET enabled=1 WHERE id='web-search'`;
      const schedOn = yield* resolvePersonalContext(sql, {
        thread: "open",
        project: "general",
        driver: "codex",
        text: "Daily briefing",
        providerThread: "open-codex",
        message: "sm-sched-on",
        run: "sr-sched-on",
        scheduledTask: true,
      });
      assert.isTrue(isThreadWebSearchAllowed("open"));
      assert.include(schedOn.text, "lc_web_search");
      const used = yield* sql<{
        sources: string;
      }>`SELECT sources FROM lc_context WHERE run_id=${"sr" + seq}`;
      assert.include(used[0]!.sources, personal.id);
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES('sr1','open',1,'codex','completed','2026-11-01','{}')`;
      assert.include((yield* inspectReference(sql, "sr1", personal.id)).body, "PERSONAL-KILN");

      const sealed = yield* resolve("sealed", "S", "claudeAgent", "@Web search kiln schedule");
      assert.include(sealed.text, "SEALED-KILN");
      assert.notInclude(sealed.text, "PERSONAL-KILN");
      assert.notInclude(sealed.text, "lc_web_search");
      assert.include(sealed.text, "Web search, which is off");

      // Plugin tags name real tools only when the plugin is connected, and never in a sealed chat.
      const ask = "@Gmail @GitHub @Create image write to sam@gmail.com about @Google Drive";
      const unset = (yield* resolve("open", "general", "codex", ask)).text;
      for (const tool of ["lc_gmail_search", "lc_github_list_prs", "lc_create_image"])
        assert.notInclude(unset, tool);
      assert.include(unset, "Gmail, which is not set up");
      yield* sql`INSERT INTO lc_plugins(id,kind,enabled,status,updated_at) VALUES('gmail','builtin',1,'ready','2026-12-01'),('github','builtin',0,'ready','2026-12-01'),('image-gen','builtin',1,'setup','2026-12-01')`;
      const ready = (yield* resolve("open", "general", "codex", ask)).text;
      assert.include(ready, "lc_gmail_search");
      assert.include(ready, "GitHub, which is not set up");
      assert.include(ready, "Create image, which is not set up");
      assert.include(ready, "Google Drive, which is not set up");
      // An email address is not a request for the plugin.
      const address = (yield* resolve("open", "general", "codex", "reply to sam@gmail.com")).text;
      assert.notInclude(address, "Gmail");
      const sealedMail = (yield* resolve("sealed", "S", "codex", "@Gmail kiln schedule")).text;
      assert.notInclude(sealedMail, "lc_gmail_search");
      assert.include(sealedMail, "Gmail, which is off in this chat");

      // A plain temporary chat still reads what was attached to it, and nothing else.
      const temp = yield* resolve("temp", "general", "codex", "@Game Studio kiln schedule");
      assert.include(temp.text, "ATTACHED-KILN");
      assert.include(temp.text, 'artifact kind="game"');
      assert.notInclude(temp.text, "PERSONAL-KILN");

      // A removed source stops being quoted and can no longer be opened from an old reply.
      yield* sql`UPDATE lc_source_files SET removed=1 WHERE id=${personal.id}`;
      assert.notInclude(
        (yield* resolve("open", "general", "codex", "kiln schedule")).text,
        "PERSONAL-KILN",
      );
      assert.isTrue(
        (yield* Effect.result(inspectReference(sql, "sr1", personal.id)))._tag === "Failure",
      );
    }),
  );
});
