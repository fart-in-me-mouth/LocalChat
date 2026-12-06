import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { createArtifact, updateArtifactMeta } from "../../persistence/LocalChatArtifacts.ts";
import {
  ingestSource,
  removeSources,
  updateProjectMeta,
} from "../../persistence/LocalChatSources.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import { getThreadContextUsage, runGlobalSearch } from "./globalSearch.ts";

const suite = it.layer(Db.layer({ filename: ":memory:" }));

const seedThread = (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: string;
    readonly projectId: string;
    readonly title: string;
    readonly folder?: string | undefined;
    readonly temporary?: boolean | undefined;
    readonly deletedAt?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
    readonly messages?: ReadonlyArray<{
      readonly id: string;
      readonly role: string;
      readonly text: string;
    }>;
  },
) =>
  Effect.gen(function* () {
    const now = "2026-06-01T10:00:00.000Z";
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
      ) VALUES (
        ${input.threadId}, ${input.projectId}, ${input.title}, 'claudeAgent', 'full-access',
        'default', NULL, ${now}, ${now}, ${input.archivedAt ?? null}, ${input.deletedAt ?? null}, '{}'
      )
    `;
    if (input.folder !== undefined) {
      yield* sql`INSERT INTO lc_memberships (thread_id, folder) VALUES (${input.threadId}, ${input.folder})`;
    }
    if (input.temporary === true) {
      yield* sql`INSERT INTO lc_temporary (thread_id, personalized) VALUES (${input.threadId}, 0)`;
    }
    for (let i = 0; i < (input.messages?.length ?? 0); i++) {
      const msg = input.messages![i]!;
      const ts = `2026-06-01T10:0${i}:00.000Z`;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${msg.id}, ${input.threadId}, NULL, NULL, ${msg.role}, 0, ${ts}, ${ts},
          ${JSON.stringify({ text: msg.text })}
        )
      `;
    }
  });

const seedRun = (
  sql: SqlClient.SqlClient,
  input: {
    readonly runId: string;
    readonly threadId: string;
    readonly ordinal: number;
  },
) =>
  sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.ordinal}, 'claudeAgent', 'pt-1', 'completed',
      '2026-06-01T10:00:00.000Z', '2026-06-01T10:01:00.000Z', '{}'
    )
  `;

suite("LocalChat Global Search & Context Inspector", (it) => {
  it.effect(
    "searches across chats, sources, artifacts, and memories while excluding temporary, deleted, trashed, removed, variant, and isolated items",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        // Projects: one regular, one isolated
        yield* sql`INSERT INTO lc_folders (id, parent, title, position) VALUES ('proj-open', NULL, 'Open Research', 0)`;
        yield* sql`INSERT INTO lc_folders (id, parent, title, position) VALUES ('proj-vault', NULL, 'Secret Vault', 1)`;
        yield* updateProjectMeta(sql, { scope: "proj-open", isolated: false });
        yield* updateProjectMeta(sql, { scope: "proj-vault", isolated: true });

        // 1. Chats
        yield* seedThread(sql, {
          threadId: "thread-visible",
          projectId: "workspace-1",
          folder: "proj-open",
          title: "Aurora Migration Plan",
          messages: [
            { id: "m-vis-1", role: "user", text: "Let us finalize the aurora rollout checklist." },
          ],
        });
        yield* seedThread(sql, {
          threadId: "thread-body-only",
          projectId: "workspace-1",
          folder: "proj-open",
          title: "Weekly Ops",
          messages: [
            { id: "m-body-1", role: "assistant", text: "The aurora telemetry pipeline is green." },
          ],
        });
        // Temporary chat (must be excluded)
        yield* seedThread(sql, {
          threadId: "thread-temp",
          projectId: "workspace-1",
          folder: "proj-open",
          temporary: true,
          title: "Aurora Temp Scratchpad",
          messages: [{ id: "m-tmp-1", role: "user", text: "aurora temporary note" }],
        });
        // Deleted chat (must be excluded)
        yield* seedThread(sql, {
          threadId: "thread-deleted",
          projectId: "workspace-1",
          folder: "proj-open",
          deletedAt: "2026-06-02T00:00:00.000Z",
          title: "Aurora Deleted Chat",
          messages: [{ id: "m-del-1", role: "user", text: "aurora deleted" }],
        });
        // Non-winner variant child (must be excluded)
        yield* seedThread(sql, {
          threadId: "thread-variant-child",
          projectId: "workspace-1",
          folder: "proj-open",
          title: "Aurora Migration Plan · alternate",
          messages: [{ id: "m-var-1", role: "assistant", text: "aurora hidden variant" }],
        });
        yield* sql`
          INSERT INTO lc_variant_groups (id, parent, message, kind, winner, created_at)
          VALUES ('grp-aurora', 'thread-visible', 'm-vis-1', 'regenerate', NULL, '2026-06-01T10:05:00.000Z')
        `;
        yield* sql`
          INSERT INTO lc_variants (child, parent, message, grp, position, instance, model, created_at)
          VALUES ('thread-variant-child', 'thread-visible', 'm-vis-1', 'grp-aurora', 1, 'claude', 'sonnet', '2026-06-01T10:05:00.000Z')
        `;

        // 2. Project Sources
        const openSource = yield* ingestSource(sql, {
          scope: "proj-open",
          name: "aurora-architecture.pdf",
          mime: "application/pdf",
          origin: "upload",
          extractedPages: [
            { page: 1, text: "Introduction to distributed systems." },
            { page: 2, text: "Aurora failover cluster runs across three zones." },
          ],
        });
        const removedSource = yield* ingestSource(sql, {
          scope: "proj-open",
          name: "aurora-obsolete.md",
          mime: "text/markdown",
          origin: "upload",
          text: "Aurora obsolete specification that was removed.",
        });
        yield* removeSources(sql, [removedSource.id]);

        const isolatedSource = yield* ingestSource(sql, {
          scope: "proj-vault",
          name: "aurora-classified.md",
          mime: "text/markdown",
          origin: "upload",
          text: "Aurora classified credentials in isolated project.",
        });

        // 3. Space Artifacts
        const spaceArtifact = yield* createArtifact(sql, {
          scope: "",
          kind: "page",
          title: "Aurora Design Spec",
          body: "# Aurora\nKey architecture notes for Aurora launch.",
          author: "model",
        });
        const trashedArtifact = yield* createArtifact(sql, {
          scope: "",
          kind: "page",
          title: "Aurora Trashed Draft",
          body: "Aurora old draft in trash.",
          author: "user",
        });
        yield* updateArtifactMeta(sql, { id: trashedArtifact.artifact.id, trashed: true });

        const isolatedArtifact = yield* createArtifact(sql, {
          scope: "proj-vault",
          kind: "page",
          title: "Aurora Vault Spec",
          body: "Aurora isolated artifact.",
          author: "user",
        });

        // 4. Memories
        yield* sql`
          INSERT INTO lc_entries (id, kind, scope, body, removed)
          VALUES
            ('mem-aurora', 'memory', '', 'User leads the Aurora platform team.', 0),
            ('mem-removed', 'memory', '', 'User previously tested Aurora v0.', 1),
            ('mem-vault', 'memory', 'proj-vault', 'Isolated Aurora secret memory.', 0),
            ('src-note', 'source', 'proj-open', 'Aurora saved answer note (not a memory).', 0)
        `;

        // Run global search without explicit scope
        const results = yield* runGlobalSearch(sql, { query: "aurora" });

        // Chats: only visible chats; no temporary, deleted, or non-winner variant
        const chatIds = results.chats.map((hit) => hit.threadId).toSorted();
        assert.deepStrictEqual(chatIds, ["thread-body-only", "thread-visible"]);
        const bodyChat = results.chats.find((hit) => hit.threadId === "thread-body-only");
        assert.isTrue(bodyChat!.snippet.toLowerCase().includes("aurora"));

        // Sources: only openSource; no removedSource or isolatedSource
        assert.strictEqual(results.sources.length, 1);
        assert.strictEqual(results.sources[0]!.fileId, openSource.id);
        assert.strictEqual(results.sources[0]!.fileName, "aurora-architecture.pdf");
        assert.strictEqual(results.sources[0]!.scope, "proj-open");
        assert.strictEqual(results.sources[0]!.page, 2);
        assert.isTrue(results.sources[0]!.snippet.toLowerCase().includes("aurora"));

        // Artifacts: only spaceArtifact; no trashedArtifact or isolatedArtifact
        assert.strictEqual(results.artifacts.length, 1);
        assert.strictEqual(results.artifacts[0]!.id, spaceArtifact.artifact.id);
        assert.strictEqual(results.artifacts[0]!.kind, "page");
        assert.strictEqual(results.artifacts[0]!.title, "Aurora Design Spec");

        // Memories: only mem-aurora; no removed, isolated, or non-memory entries
        assert.strictEqual(results.memories.length, 1);
        assert.strictEqual(results.memories[0]!.id, "mem-aurora");
        assert.strictEqual(results.memories[0]!.body, "User leads the Aurora platform team.");

        // When requesting the isolated project's scope explicitly, its sources/artifacts/memories ARE included
        const scopedResults = yield* runGlobalSearch(sql, {
          query: "aurora",
          scope: "proj-vault",
        });
        assert.isTrue(scopedResults.sources.some((hit) => hit.fileId === isolatedSource.id));
        assert.isTrue(
          scopedResults.artifacts.some((hit) => hit.id === isolatedArtifact.artifact.id),
        );
        assert.isTrue(scopedResults.memories.some((hit) => hit.id === "mem-vault"));

        // Empty query returns empty arrays cleanly
        const empty = yield* runGlobalSearch(sql, { query: "   " });
        assert.deepStrictEqual(empty, { chats: [], sources: [], artifacts: [], memories: [] });
      }),
  );

  it.effect("parses lc_context cleanly and resolves labels in getThreadContextUsage", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;

      yield* seedThread(sql, {
        threadId: "thread-ctx",
        projectId: "workspace-1",
        title: "Quarterly Review",
        messages: [
          { id: "m-past", role: "user", text: "Earlier we decided on TypeScript strict mode." },
        ],
      });
      yield* seedRun(sql, { runId: "run-1", threadId: "thread-ctx", ordinal: 1 });
      yield* seedRun(sql, { runId: "run-2", threadId: "thread-ctx", ordinal: 2 });
      yield* seedRun(sql, { runId: "run-bad-json", threadId: "thread-ctx", ordinal: 3 });

      const reportFile = yield* ingestSource(sql, {
        scope: "workspace-1",
        name: "q3-metrics.pdf",
        mime: "application/pdf",
        origin: "upload",
        text: "Revenue grew 24% quarter over quarter.",
      });

      yield* sql`
        INSERT INTO lc_entries (id, kind, scope, body, removed)
        VALUES
          ('mem-1', 'memory', '', 'Prefers concise executive summaries with metrics.', 0),
          ('mem-2', 'memory', '', 'Works in Pacific Time.', 0),
          ('mem-gone', 'memory', '', '', 1),
          ('note-1', 'source', 'workspace-1', 'Saved benchmark table from last sprint.', 0)
      `;

      yield* sql`
        INSERT INTO lc_context (run_id, provider_thread, scope, revision, sources)
        VALUES (
          'run-1',
          'pt-1',
          'workspace-1|',
          1,
          ${JSON.stringify([
            { id: "mem-1", kind: "memory" },
            { id: "mem-2", kind: "memory" },
            { id: reportFile.id, kind: "source file" },
            { id: "note-1", kind: "source" },
            { id: "m-past", kind: "past message" },
          ])}
        )
      `;
      yield* sql`
        INSERT INTO lc_context (run_id, provider_thread, scope, revision, sources)
        VALUES (
          'run-2',
          'pt-1',
          'workspace-1|',
          2,
          ${JSON.stringify([
            { id: "mem-gone", kind: "memory" },
            { id: "missing-file-id", kind: "source file" },
          ])}
        )
      `;
      yield* sql`
        INSERT INTO lc_context (run_id, provider_thread, scope, revision, sources)
        VALUES ('run-bad-json', 'pt-1', 'workspace-1|', 3, '{invalid-json')
      `;

      const runs = yield* getThreadContextUsage(sql, "thread-ctx");
      assert.strictEqual(runs.length, 3);

      const first = runs[0]!;
      assert.strictEqual(first.runId, "run-1");
      assert.strictEqual(first.memoriesCount, 2);
      assert.strictEqual(first.sourcesCount, 2);
      assert.strictEqual(first.pastMessagesCount, 1);
      assert.strictEqual(first.items.length, 5);

      assert.deepStrictEqual(first.items[0], {
        id: "mem-1",
        kind: "memory",
        label: "Prefers concise executive summaries with metrics.",
        scope: "",
      });
      assert.deepStrictEqual(first.items[2], {
        id: reportFile.id,
        kind: "source file",
        label: "q3-metrics.pdf",
        scope: "workspace-1",
      });
      assert.deepStrictEqual(first.items[3], {
        id: "note-1",
        kind: "source",
        label: "Saved benchmark table from last sprint.",
        scope: "workspace-1",
      });
      assert.deepStrictEqual(first.items[4], {
        id: "m-past",
        kind: "past message",
        label: "Earlier we decided on TypeScript strict mode.",
      });

      const second = runs[1]!;
      assert.strictEqual(second.runId, "run-2");
      assert.strictEqual(second.memoriesCount, 1);
      assert.strictEqual(second.sourcesCount, 1);
      assert.strictEqual(second.items[0]!.removed, true);
      assert.strictEqual(second.items[0]!.label, "Removed memory");
      assert.strictEqual(second.items[1]!.removed, true);
      assert.strictEqual(second.items[1]!.label, "Removed source");

      // Malformed JSON gracefully produces an empty item list without crashing
      const third = runs[2]!;
      assert.strictEqual(third.runId, "run-bad-json");
      assert.strictEqual(third.memoriesCount, 0);
      assert.strictEqual(third.sourcesCount, 0);
      assert.deepStrictEqual(third.items, []);
    }),
  );
});
