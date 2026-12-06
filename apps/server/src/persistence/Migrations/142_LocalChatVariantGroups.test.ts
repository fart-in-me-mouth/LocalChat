import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as LocalChatToolContext from "../../localchat/mcp/LocalChatToolContext.ts";
import { runMigrations } from "../Migrations.ts";

const memory = () => Db.layer({ filename: ":memory:" });
const makeThread = (sql: SqlClient.SqlClient, id: string, project: string) =>
  sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES(${id},${project},'Chat','codex','approval-required','default','2026-11-01','2026-11-01','{}')`;
const names = (sql: SqlClient.SqlClient, type: string) =>
  sql<{
    name: string;
  }>`SELECT name FROM sqlite_master WHERE type=${type} AND name LIKE 'lc_%' ORDER BY name`.pipe(
    Effect.map((rows) => rows.map((row) => row.name)),
  );

it.effect("migrations 138-142 upgrade a database that already holds LocalChat data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 137 });
    yield* sql`INSERT INTO lc_projects(id,isolated) VALUES('private',1),('open',0)`;
    yield* makeThread(sql, "parent", "open");
    yield* makeThread(sql, "child-1", "open");
    yield* makeThread(sql, "child-2", "open");
    yield* sql`INSERT INTO lc_variants(child,parent,message) VALUES('child-1','parent','m1'),('child-2','parent','m1')`;

    yield* runMigrations();

    assert.deepStrictEqual(
      yield* sql`SELECT id,icon,color,space_access FROM lc_projects ORDER BY id`,
      [
        { id: "open", icon: "", color: "", space_access: "all" },
        { id: "private", icon: "", color: "", space_access: "own" },
      ],
    );
    assert.deepStrictEqual(
      yield* sql`SELECT id,parent,message,kind,winner FROM lc_variant_groups`,
      [{ id: "parent:m1", parent: "parent", message: "m1", kind: "regenerate", winner: null }],
    );
    assert.deepStrictEqual(yield* sql`SELECT child,grp,position FROM lc_variants ORDER BY child`, [
      { child: "child-1", grp: "parent:m1", position: 0 },
      { child: "child-2", grp: "parent:m1", position: 0 },
    ]);
    // The pre-142 insert shape still works, and deleting a variant's chat clears it.
    yield* sql`INSERT INTO lc_variants(child,parent,message) VALUES('child-3','parent','m2')`;
    yield* sql`UPDATE lc_variant_groups SET winner='child-1'`;
    yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id='child-1'`;
    assert.deepStrictEqual(yield* sql`SELECT child FROM lc_variants ORDER BY child`, [
      { child: "child-2" },
      { child: "child-3" },
    ]);
    assert.deepStrictEqual(yield* sql`SELECT winner FROM lc_variant_groups`, [{ winner: null }]);
  }).pipe(Effect.provide(memory())),
);

it.effect("migrations 138-142 create the schema from scratch, with its triggers", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const tables = yield* names(sql, "table");
    for (const table of [
      "lc_plugins",
      "lc_plugin_grants",
      "lc_source_files",
      "lc_source_chunks",
      "lc_source_fts",
      "lc_artifacts",
      "lc_artifact_versions",
      "lc_artifact_fts",
      "lc_variant_groups",
    ])
      assert.include(tables, table);
    const triggers = yield* names(sql, "trigger");
    for (const trigger of [
      "lc_plugin_delete",
      "lc_source_chunks_ai",
      "lc_source_chunks_ad",
      "lc_source_removed",
      "lc_source_thread_deleted",
      "lc_artifact_deleted",
      "lc_variant_thread_deleted",
    ])
      assert.include(triggers, trigger);

    yield* sql`INSERT INTO lc_plugins(id,kind,updated_at) VALUES('google','builtin','2026-12-01')`;
    yield* sql`INSERT INTO lc_plugin_grants(plugin,tool) VALUES('google','gmail_send'),('web-search','search')`;
    yield* sql`DELETE FROM lc_plugins WHERE id='google'`;
    assert.deepStrictEqual(yield* sql`SELECT plugin FROM lc_plugin_grants`, [
      { plugin: "web-search" },
    ]);

    const addSource = (id: string, scope: string, body: string) =>
      Effect.gen(function* () {
        yield* sql`INSERT INTO lc_source_files(id,scope,name,mime,bytes,sha256,origin,status,created_at) VALUES(${id},${scope},${id + ".txt"},'text/plain',1,${id},'upload','ready','2026-12-01')`;
        yield* sql`INSERT INTO lc_source_chunks(file,seq,page,body) VALUES(${id},0,1,${body})`;
      });
    yield* makeThread(sql, "t1", "general");
    yield* addSource("kept", "", "the quarterly marmalade forecast");
    yield* addSource("attached", "thread:t1", "the marmalade invoice attached to a chat");
    const search = (term: string) =>
      sql<{
        file: string;
      }>`SELECT c.file FROM lc_source_fts f JOIN lc_source_chunks c ON c.rowid=f.rowid WHERE lc_source_fts MATCH ${term} ORDER BY c.file`.pipe(
        Effect.map((rows) => rows.map((row) => row.file)),
      );
    assert.deepStrictEqual(yield* search("marmalade"), ["attached", "kept"]);
    const revision = () =>
      sql<{ revision: number }>`SELECT revision FROM lc_settings`.pipe(
        Effect.map((rows) => rows[0]!.revision),
      );
    const before = yield* revision();
    // Deleting the chat retires its attachments, and a retired source leaves the index.
    yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id='t1'`;
    assert.deepStrictEqual(yield* sql`SELECT removed FROM lc_source_files WHERE id='attached'`, [
      { removed: 1 },
    ]);
    assert.deepStrictEqual(yield* search("marmalade"), ["kept"]);
    assert.isAbove(yield* revision(), before);
    // The same file can be added again once the first copy is removed.
    yield* sql`INSERT INTO lc_source_files(id,scope,name,mime,bytes,sha256,origin,created_at) VALUES('again','thread:t1','a.txt','text/plain',1,'attached','upload','2026-12-01')`;

    yield* sql`INSERT INTO lc_artifacts(id,scope,kind,title,created_at,updated_at) VALUES('a1','','page','Plan','2026-12-01','2026-12-01')`;
    yield* sql`INSERT INTO lc_artifact_versions(artifact,seq,parent,author,body,bytes,sha256,created_at) VALUES('a1',1,NULL,'model','v1',2,'x','2026-12-01'),('a1',2,1,'selection','v2',2,'y','2026-12-01')`;
    yield* sql`INSERT INTO lc_artifact_fts(rowid,title,body) SELECT n,'Plan','the launch checklist' FROM lc_artifacts WHERE id='a1'`;
    assert.deepStrictEqual(
      yield* sql`SELECT a.id FROM lc_artifact_fts f JOIN lc_artifacts a ON a.n=f.rowid WHERE lc_artifact_fts MATCH 'checklist'`,
      [{ id: "a1" }],
    );
    yield* sql`DELETE FROM lc_artifacts WHERE id='a1'`;
    assert.deepStrictEqual(yield* sql`SELECT seq FROM lc_artifact_versions`, []);
  }).pipe(Effect.provide(memory())),
);

it.effect("an isolated chat reads no source or artifact from another scope", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* sql`INSERT INTO lc_projects(id,isolated) VALUES('A',1),('B',1)`;
    yield* makeThread(sql, "in-a", "A");
    yield* makeThread(sql, "in-b", "B");
    yield* makeThread(sql, "home", "general");
    yield* makeThread(sql, "home-2", "general");
    yield* sql`INSERT INTO lc_temporary(thread_id,personalized) VALUES('home-2',0)`;
    const scopes = ["A", "B", "", "general", "thread:in-a", "thread:in-b", "thread:home"];
    for (const scope of scopes) {
      yield* sql`INSERT INTO lc_source_files(id,scope,name,mime,bytes,sha256,origin,status,created_at) VALUES(${"s:" + scope},${scope},'n','text/plain',1,${scope},'upload','ready','2026-12-01')`;
      yield* sql`INSERT INTO lc_source_chunks(file,seq,body) VALUES(${"s:" + scope},0,'the shared keyword zeppelin')`;
      yield* sql`INSERT INTO lc_artifacts(id,scope,kind,title,created_at,updated_at) VALUES(${"a:" + scope},${scope},'page','zeppelin','2026-12-01','2026-12-01')`;
    }
    const visible = (thread: string) =>
      Effect.gen(function* () {
        const context = yield* LocalChatToolContext.forThread(thread);
        const sources = yield* sql<{ scope: string }>`SELECT s.scope FROM lc_source_fts f
          JOIN lc_source_chunks c ON c.rowid=f.rowid JOIN lc_source_files s ON s.id=c.file
          WHERE lc_source_fts MATCH 'zeppelin' AND s.removed=0
            AND s.scope IN ${sql.in(LocalChatToolContext.readableSourceScopes(context))} ORDER BY s.scope`;
        const artifacts = yield* sql<{ scope: string }>`SELECT scope FROM lc_artifacts
          WHERE trashed_at IS NULL AND scope IN ${sql.in(LocalChatToolContext.readableArtifactScopes(context))} ORDER BY scope`;
        return {
          context,
          sources: sources.map((row) => row.scope),
          artifacts: artifacts.map((row) => row.scope),
        };
      });

    const a = yield* visible("in-a");
    assert.deepInclude(a.context, { scope: "A", isolated: true, temporary: false });
    assert.deepStrictEqual(a.sources, ["A", "thread:in-a"]);
    assert.deepStrictEqual(a.artifacts, ["A"]);
    const b = yield* visible("in-b");
    assert.deepStrictEqual(b.sources, ["B", "thread:in-b"]);
    assert.deepStrictEqual(b.artifacts, ["B"]);
    const home = yield* visible("home");
    assert.deepInclude(home.context, { scope: "general", isolated: false });
    assert.deepStrictEqual(home.sources, ["", "general", "thread:home"]);
    assert.deepStrictEqual(home.artifacts, [""]);
    assert.isTrue((yield* visible("home-2")).context.temporary);

    // Tools that reach the internet are refused in an isolated chat, with a message for the model.
    const network = (thread: string) =>
      Effect.exit(
        LocalChatToolContext.requireNetwork.pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("environment-local"),
            requestNamespace: thread,
            thread: {
              threadId: ThreadId.make(thread),
              providerSessionId: thread,
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            },
            client: undefined,
            audience: "lc",
            capabilities: new Set(["localchat" as const]),
            issuedAt: 1,
          }),
        ),
      );
    assert.isTrue(Exit.isSuccess(yield* network("home")));
    assert.include(String(yield* network("in-a")), "project-only");
    assert.isTrue(
      (yield* Effect.exit(LocalChatToolContext.forThread("missing")))._tag === "Failure",
    );
  }).pipe(Effect.provide(memory())),
);
