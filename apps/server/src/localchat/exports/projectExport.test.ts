import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Yauzl from "yauzl";

import { runMigrations } from "../../persistence/Migrations.ts";
import { ingestSource, updateProjectMeta } from "../../persistence/LocalChatSources.ts";
import { buildProjectExportBundle } from "./projectExport.ts";

const suite = it.layer(Db.layer({ filename: ":memory:" }));

function extractZipEntries(buffer: Uint8Array): Promise<ReadonlyMap<string, string>> {
  return new Promise((resolve, reject) => {
    Yauzl.fromBuffer(
      Buffer.from(buffer),
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (openErr, zip) => {
        if (openErr || !zip) {
          reject(openErr ?? new Error("Failed to open ZIP buffer"));
          return;
        }
        const files = new Map<string, string>();
        zip.on("error", reject);
        zip.on("end", () => resolve(files));
        zip.on("entry", (entry: Yauzl.Entry) => {
          zip.openReadStream(entry, (streamErr, stream) => {
            if (streamErr || !stream) {
              reject(streamErr ?? new Error("Failed to open entry stream"));
              return;
            }
            const chunks: Buffer[] = [];
            stream.on("data", (chunk: Buffer) => chunks.push(chunk));
            stream.on("error", reject);
            stream.on("end", () => {
              files.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      },
    );
  });
}

const seedThread = (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: string;
    readonly projectId: string;
    readonly title: string;
    readonly folder?: string | undefined;
    readonly temporary?: boolean | undefined;
    readonly messages: ReadonlyArray<{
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
        'default', NULL, ${now}, ${now}, NULL, NULL, '{}'
      )
    `;
    if (input.folder !== undefined) {
      yield* sql`INSERT INTO lc_memberships (thread_id, folder) VALUES (${input.threadId}, ${input.folder})`;
    }
    if (input.temporary === true) {
      yield* sql`INSERT INTO lc_temporary (thread_id, personalized) VALUES (${input.threadId}, 0)`;
    }
    for (let i = 0; i < input.messages.length; i++) {
      const msg = input.messages[i]!;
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

suite("buildProjectExportBundle", (it) => {
  it.effect(
    "exports markdown and a yauzl-valid ZIP archive while excluding temporary chats, variant siblings, and other projects",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        // Create two project folders
        yield* sql`INSERT INTO lc_folders (id, parent, title, position) VALUES ('proj-alpha', NULL, 'Alpha Launch', 0)`;
        yield* sql`INSERT INTO lc_folders (id, parent, title, position) VALUES ('proj-beta', NULL, 'Beta Secret', 1)`;

        yield* updateProjectMeta(sql, {
          scope: "proj-alpha",
          instructions: "Keep answers crisp and cite project milestones.",
          isolated: true,
        });

        // Ingest sources into proj-alpha and proj-beta
        yield* ingestSource(sql, {
          scope: "proj-alpha",
          name: "roadmap.md",
          mime: "text/markdown",
          origin: "upload",
          text: "# Alpha Roadmap\nShip v2 by Q4.",
        });
        yield* ingestSource(sql, {
          scope: "proj-beta",
          name: "beta-secret.md",
          mime: "text/markdown",
          origin: "upload",
          text: "Top secret beta roadmap.",
        });

        // Add memories & saved notes
        yield* sql`
          INSERT INTO lc_entries (id, kind, scope, body, removed)
          VALUES
            ('mem-1', 'memory', 'proj-alpha', 'Target launch date is November 15.', 0),
            ('mem-deleted', 'memory', 'proj-alpha', 'Stale deleted memory should not appear.', 1),
            ('mem-beta', 'memory', 'proj-beta', 'Beta memory must not leak into Alpha.', 0)
        `;

        // Regular visible chat in proj-alpha
        yield* seedThread(sql, {
          threadId: "thread-alpha-main",
          projectId: "default-workspace",
          folder: "proj-alpha",
          title: "Launch Kickoff",
          messages: [
            { id: "m1", role: "user", text: "What are our top launch priorities?" },
            { id: "m2", role: "assistant", text: "Finalize export bundles and scheduled tasks." },
          ],
        });

        // Sibling variant of thread-alpha-main (should be excluded because parent is shown)
        yield* seedThread(sql, {
          threadId: "thread-alpha-variant",
          projectId: "default-workspace",
          folder: "proj-alpha",
          title: "Launch Kickoff · alternate",
          messages: [
            { id: "m-var-1", role: "user", text: "What are our top launch priorities?" },
            { id: "m-var-2", role: "assistant", text: "HIDDEN_VARIANT_ANSWER_DO_NOT_EXPORT" },
          ],
        });
        yield* sql`
          INSERT INTO lc_variant_groups (id, parent, message, kind, winner, created_at)
          VALUES ('grp-1', 'thread-alpha-main', 'm1', 'regenerate', NULL, '2026-06-01T10:05:00.000Z')
        `;
        yield* sql`
          INSERT INTO lc_variants (child, parent, message, grp, position, instance, model, created_at)
          VALUES ('thread-alpha-variant', 'thread-alpha-main', 'm1', 'grp-1', 1, 'claude', 'sonnet', '2026-06-01T10:05:00.000Z')
        `;

        // Temporary chat in proj-alpha (MUST be excluded)
        yield* seedThread(sql, {
          threadId: "thread-alpha-temp",
          projectId: "default-workspace",
          folder: "proj-alpha",
          temporary: true,
          title: "Scratch Temp Chat",
          messages: [{ id: "m-tmp-1", role: "user", text: "TEMPORARY_SECRET_DO_NOT_EXPORT" }],
        });

        // Chat in proj-beta (MUST be excluded)
        yield* seedThread(sql, {
          threadId: "thread-beta-main",
          projectId: "default-workspace",
          folder: "proj-beta",
          title: "Beta Planning",
          messages: [{ id: "m-beta-1", role: "user", text: "BETA_PROJECT_SECRET_DO_NOT_EXPORT" }],
        });

        // 1. Verify Markdown export
        const mdBundle = yield* buildProjectExportBundle(sql, {
          scope: "proj-alpha",
          format: "markdown",
        });

        assert.strictEqual(mdBundle.filename, "alpha-launch.md");
        assert.strictEqual(mdBundle.mimeType, "text/markdown;charset=utf-8");
        assert.deepStrictEqual(mdBundle.stats, {
          title: "Alpha Launch",
          sourceCount: 1,
          memoryCount: 1,
          chatCount: 1,
        });

        const mdText = mdBundle.text ?? "";
        assert.isTrue(mdText.includes("# Alpha Launch"));
        assert.isTrue(mdText.includes("Keep answers crisp and cite project milestones."));
        assert.isTrue(mdText.includes("roadmap.md"));
        assert.isTrue(mdText.includes("Target launch date is November 15."));
        assert.isTrue(mdText.includes("Launch Kickoff"));
        assert.isTrue(mdText.includes("Finalize export bundles and scheduled tasks."));

        // Strict exclusion checks
        assert.isFalse(mdText.includes("Stale deleted memory"));
        assert.isFalse(mdText.includes("beta-secret.md"));
        assert.isFalse(mdText.includes("Beta memory must not leak"));
        assert.isFalse(mdText.includes("TEMPORARY_SECRET_DO_NOT_EXPORT"));
        assert.isFalse(mdText.includes("HIDDEN_VARIANT_ANSWER_DO_NOT_EXPORT"));
        assert.isFalse(mdText.includes("BETA_PROJECT_SECRET_DO_NOT_EXPORT"));

        // 2. Verify ZIP export using yauzl
        const zipBundle = yield* buildProjectExportBundle(sql, {
          scope: "proj-alpha",
          format: "zip",
        });

        assert.strictEqual(zipBundle.filename, "alpha-launch.zip");
        assert.strictEqual(zipBundle.mimeType, "application/zip");
        assert.deepStrictEqual(zipBundle.stats, mdBundle.stats);

        const extracted = yield* Effect.promise(() => extractZipEntries(zipBundle.content));
        assert.deepStrictEqual([...extracted.keys()].toSorted(), [
          "README.md",
          "chats/launch-kickoff.md",
          "instructions.md",
          "memories.md",
          "sources-manifest.md",
        ]);

        assert.isTrue(extracted.get("README.md")!.includes("# Alpha Launch"));
        assert.isTrue(extracted.get("README.md")!.includes("chats/launch-kickoff.md"));
        assert.isTrue(
          extracted
            .get("instructions.md")!
            .includes("Keep answers crisp and cite project milestones."),
        );
        assert.isTrue(extracted.get("sources-manifest.md")!.includes("roadmap.md"));
        assert.isTrue(extracted.get("memories.md")!.includes("Target launch date is November 15."));
        assert.isTrue(
          extracted
            .get("chats/launch-kickoff.md")!
            .includes("Finalize export bundles and scheduled tasks."),
        );

        for (const content of extracted.values()) {
          assert.isFalse(content.includes("TEMPORARY_SECRET_DO_NOT_EXPORT"));
          assert.isFalse(content.includes("HIDDEN_VARIANT_ANSWER_DO_NOT_EXPORT"));
          assert.isFalse(content.includes("BETA_PROJECT_SECRET_DO_NOT_EXPORT"));
          assert.isFalse(content.includes("beta-secret.md"));
        }
      }),
  );

  it.effect("exports chosen variant winner and deduplicates identical chat titles in ZIP", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;

      yield* sql`INSERT INTO lc_folders (id, parent, title, position) VALUES ('proj-dup', NULL, 'Weekly Ops', 0)`;

      yield* seedThread(sql, {
        threadId: "t-sync-1",
        projectId: "default-workspace",
        folder: "proj-dup",
        title: "Weekly Sync",
        messages: [{ id: "ms1", role: "user", text: "First sync notes" }],
      });
      yield* seedThread(sql, {
        threadId: "t-sync-2",
        projectId: "default-workspace",
        folder: "proj-dup",
        title: "Weekly Sync",
        messages: [{ id: "ms2", role: "user", text: "Second sync notes" }],
      });

      // Variant pair where child is chosen as winner
      yield* seedThread(sql, {
        threadId: "t-parent",
        projectId: "default-workspace",
        folder: "proj-dup",
        title: "Draft Proposal",
        messages: [{ id: "mp1", role: "assistant", text: "SUPERSEDED_PARENT_ANSWER" }],
      });
      yield* seedThread(sql, {
        threadId: "t-winner",
        projectId: "default-workspace",
        folder: "proj-dup",
        title: "Draft Proposal",
        messages: [{ id: "mw1", role: "assistant", text: "WINNING_VARIANT_ANSWER" }],
      });
      yield* sql`
        INSERT INTO lc_variant_groups (id, parent, message, kind, winner, created_at)
        VALUES ('grp-win', 't-parent', 'mp1', 'compare', 't-winner', '2026-06-01T11:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO lc_variants (child, parent, message, grp, position, instance, model, created_at)
        VALUES ('t-winner', 't-parent', 'mp1', 'grp-win', 1, 'claude', 'sonnet', '2026-06-01T11:00:00.000Z')
      `;

      const zipBundle = yield* buildProjectExportBundle(sql, {
        scope: "proj-dup",
        format: "zip",
      });
      assert.strictEqual(zipBundle.stats.chatCount, 3);

      const extracted = yield* Effect.promise(() => extractZipEntries(zipBundle.content));
      assert.deepStrictEqual([...extracted.keys()].toSorted(), [
        "README.md",
        "chats/draft-proposal.md",
        "chats/weekly-sync-2.md",
        "chats/weekly-sync.md",
        "instructions.md",
        "memories.md",
        "sources-manifest.md",
      ]);
      assert.isTrue(extracted.get("chats/draft-proposal.md")!.includes("WINNING_VARIANT_ANSWER"));
      assert.isFalse(
        extracted.get("chats/draft-proposal.md")!.includes("SUPERSEDED_PARENT_ANSWER"),
      );
    }),
  );

  it.effect("rejects empty scope with invalid_input error", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const result = yield* Effect.result(
        buildProjectExportBundle(sql, { scope: "   ", format: "markdown" }),
      );
      assert.strictEqual(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.strictEqual(result.failure._tag, "ProjectExportError");
        if (result.failure._tag === "ProjectExportError") {
          assert.strictEqual(result.failure.code, "invalid_input");
        }
      }
    }),
  );
});
