import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "./Migrations.ts";
import {
  chunkSourcePages,
  getProjectFolderMeta,
  getProjectMeta,
  ingestSource,
  listSources,
  readSourceChunks,
  removeSources,
  retrieveSourcesForTurn,
  searchSourceChunks,
  updateProjectMeta,
} from "./LocalChatSources.ts";

const suite = it.layer(Db.layer({ filename: ":memory:" }));

const CORPUS_DOCS: ReadonlyArray<{
  readonly name: string;
  readonly mime: string;
  readonly pages: ReadonlyArray<{ readonly page: number | null; readonly text: string }>;
}> = [
  {
    name: "apollo-telemetry.pdf",
    mime: "application/pdf",
    pages: [
      {
        page: 1,
        text: "# Apollo Telemetry Architecture\nThe Apollo telemetry pipeline streams sensor frames over QUIC with adaptive backpressure.",
      },
      {
        page: 2,
        text: "## Latency Budgets\nThe maximum allowable end-to-end latency for the Apollo telemetry pipeline is 42 milliseconds at p99 under peak ingestion.",
      },
    ],
  },
  {
    name: "aurora-billing.md",
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: "# Aurora Billing Settlement\nEnterprise invoices close on the third business day of each calendar month and settle via SEPA or ACH within 14 days.",
      },
    ],
  },
  {
    name: "helios-battery-spec.pdf",
    mime: "application/pdf",
    pages: [
      {
        page: 1,
        text: "# Helios Pack Overview\nHelios uses lithium iron phosphate cells arranged in 16s4p modules.",
      },
      {
        page: 7,
        text: "## Thermal Cutoffs\nThe Helios battery management controller disconnects charging below minus 5 degrees Celsius and above 58 degrees Celsius.",
      },
    ],
  },
  {
    name: "zephyr-auth-rfc.md",
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: "# Zephyr Authentication RFC\nShort-lived access tokens expire after 900 seconds and require Ed25519 DPoP proof binding on every replayable endpoint.",
      },
    ],
  },
  {
    name: "kestrel-migration-runbook.md",
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: "# Kestrel Database Migration\nBefore promoting the replica, execute `kestrel-ctl drain --grace 45s` and verify WAL checkpoint lag is zero.",
      },
    ],
  },
  {
    name: "solstice-retreat-schedule.txt",
    mime: "text/plain",
    pages: [
      {
        page: null,
        text: "Solstice Annual Retreat takes place in Reykjavik from October 14 to October 17. Keynote doors open at 08:30 GMT in Harpa Hall.",
      },
    ],
  },
  {
    name: "meridian-cache-design.md",
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: "# Meridian Edge Cache\nEviction uses W-TinyLFU with a 128 MiB per-worker slab and stale-while-revalidate window of 300 seconds.",
      },
    ],
  },
  {
    name: "veridian-soil-report.pdf",
    mime: "application/pdf",
    pages: [
      {
        page: 3,
        text: "# Veridian Vineyard Soil Analysis\nParcel North-7 exhibits calcareous clay loam with a measured pH of 7.4 and low potassium availability.",
      },
    ],
  },
  {
    name: "cobalt-incident-2026.md",
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: "# Postmortem: Cobalt DNS Outage\nRoot cause was an expired DNSSEC ZSK rollover in eu-central-1 that broke validation for 27 minutes.",
      },
    ],
  },
  {
    name: "orion-shader-notes.md",
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: "# Orion Volumetric Fog\nFroxel grid resolution is locked to 160x90x64 with temporal reprojection blend factor 0.92 to suppress aliasing.",
      },
    ],
  },
  ...Array.from({ length: 30 }, (_, index) => ({
    name: `filler-report-${String(index + 1).padStart(2, "0")}.md`,
    mime: "text/markdown",
    pages: [
      {
        page: null,
        text: `# Quarterly Operations Log ${index + 1}\nRoutine maintenance summary for warehouse sector ${index + 1}. Inventory audits completed normally with standard throughput and nominal power draw across racks A through F.`,
      },
    ],
  })),
];

const EVAL_QUESTIONS: ReadonlyArray<{
  readonly query: string;
  readonly expectedFile: string;
  readonly expectedPage?: number;
}> = [
  {
    query: "What is the maximum latency for the Apollo telemetry pipeline?",
    expectedFile: "apollo-telemetry.pdf",
    expectedPage: 2,
  },
  {
    query: "When do Aurora enterprise billing invoices settle?",
    expectedFile: "aurora-billing.md",
  },
  {
    query: "At what temperatures does the Helios battery controller disconnect charging?",
    expectedFile: "helios-battery-spec.pdf",
    expectedPage: 7,
  },
  {
    query: "How long before Zephyr DPoP access tokens expire?",
    expectedFile: "zephyr-auth-rfc.md",
  },
  {
    query: "Which command drains Kestrel before promoting a database replica?",
    expectedFile: "kestrel-migration-runbook.md",
  },
  {
    query: "Where is the Solstice Annual Retreat held and when do keynote doors open?",
    expectedFile: "solstice-retreat-schedule.txt",
  },
  {
    query: "What eviction policy and slab size does Meridian Edge Cache use?",
    expectedFile: "meridian-cache-design.md",
  },
  {
    query: "What is the measured pH of Parcel North-7 in the Veridian vineyard soil report?",
    expectedFile: "veridian-soil-report.pdf",
    expectedPage: 3,
  },
  {
    query: "What caused the Cobalt DNSSEC outage in eu-central-1?",
    expectedFile: "cobalt-incident-2026.md",
  },
  {
    query: "What froxel grid resolution and blend factor does Orion volumetric fog use?",
    expectedFile: "orion-shader-notes.md",
  },
];

suite("LocalChatSources persistence and retrieval", (it) => {
  it("chunks pages with target size, overlap, page numbers, and markdown headings", () => {
    const paraA = "Alpha paragraph explaining system invariants. ".repeat(22).trim();
    const paraB = "Beta paragraph describing recovery checkpoints. ".repeat(22).trim();
    const chunks = chunkSourcePages([
      { page: 1, text: "   \n  " },
      { page: 2, text: `# Introduction\n\n${paraA}\n\n## Recovery\n\n${paraB}` },
      { page: 3, text: "Follow-up page continuing the recovery section without a new heading." },
    ]);

    assert.isAbove(chunks.length, 2);
    assert.strictEqual(chunks[0]!.seq, 0);
    assert.strictEqual(chunks[0]!.page, 2);
    assert.strictEqual(chunks[0]!.heading, "Introduction");

    const page2Chunks = chunks.filter((chunk) => chunk.page === 2);
    assert.isAtLeast(page2Chunks.length, 2);
    // Verify overlap between adjacent chunks on the same page.
    const tail = page2Chunks[0]!.body.slice(-40);
    assert.include(page2Chunks[1]!.body, tail.slice(-20));

    const lastChunk = chunks.at(-1)!;
    assert.strictEqual(lastChunk.page, 3);
    assert.strictEqual(lastChunk.heading, "Recovery");
  });

  it.effect(
    "ingests 40 files, deduplicates by (scope, sha256), and scores >=8/10 in top-5 FTS5 retrieval",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        const ingestedIds: string[] = [];
        for (const doc of CORPUS_DOCS) {
          const file = yield* ingestSource(sql, {
            scope: "proj-eval",
            name: doc.name,
            mime: doc.mime,
            origin: "upload",
            extractedPages: doc.pages,
          });
          assert.strictEqual(file.status, "ready");
          ingestedIds.push(file.id);
        }

        const listed = yield* listSources(sql, ["proj-eval"]);
        assert.lengthOf(listed, 40);

        // Deduplicating an identical file in the same scope returns the existing row.
        const duplicate = yield* ingestSource(sql, {
          scope: "proj-eval",
          name: "apollo-telemetry-copy.pdf",
          mime: "application/pdf",
          origin: "upload",
          extractedPages: CORPUS_DOCS[0]!.pages,
        });
        assert.strictEqual(duplicate.id, ingestedIds[0]);
        assert.lengthOf(yield* listSources(sql, ["proj-eval"]), 40);

        // Same content in a different scope is stored independently.
        const otherScope = yield* ingestSource(sql, {
          scope: "proj-other",
          name: "apollo-telemetry.pdf",
          mime: "application/pdf",
          origin: "upload",
          extractedPages: CORPUS_DOCS[0]!.pages,
        });
        assert.notStrictEqual(otherScope.id, ingestedIds[0]);

        // 10-question retrieval evaluation over the 40-file corpus.
        let top5Hits = 0;
        for (const item of EVAL_QUESTIONS) {
          const hits = yield* searchSourceChunks(sql, {
            scopes: ["proj-eval"],
            query: item.query,
            limit: 5,
          });
          const matched = hits.some(
            (hit) =>
              hit.fileName === item.expectedFile &&
              (item.expectedPage === undefined || hit.page === item.expectedPage),
          );
          if (matched) top5Hits++;
        }
        assert.isAtLeast(top5Hits, 8, `Expected at least 8/10 top-5 hits, got ${top5Hits}/10`);

        // Pre-turn retrieval builds manifest, boosts pinned files, and enforces maxChars.
        const pinnedId = ingestedIds[5]!; // solstice-retreat-schedule.txt
        const retrieval = yield* retrieveSourcesForTurn(sql, {
          scopes: ["proj-eval"],
          query: "What is the maximum latency for the Apollo telemetry pipeline?",
          pinnedFileIds: [pinnedId],
          maxChars: 2_500,
        });
        assert.include(retrieval.manifest, "[S1] apollo-telemetry.pdf (2p)");
        assert.isNotEmpty(retrieval.passages);
        assert.strictEqual(retrieval.passages[0]!.fileId, pinnedId);
        assert.isTrue(
          retrieval.passages.some(
            (passage) =>
              passage.fileName === "apollo-telemetry.pdf" && passage.citation.includes("p.2"),
          ),
        );
        const totalPassageChars = retrieval.passages.reduce(
          (sum, passage) => sum + passage.body.length,
          0,
        );
        assert.isAtMost(totalPassageChars, 2_500);
      }),
  );

  it.effect(
    "enforces strict scope isolation across projects, personal scope, and thread attachments",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        const fileA = yield* ingestSource(sql, {
          scope: "scope-A",
          name: "alpha-secret.md",
          mime: "text/markdown",
          origin: "upload",
          text: "Classified blueprint marker ALPHA-COBALT-991 for project A.",
        });
        const fileB = yield* ingestSource(sql, {
          scope: "scope-B",
          name: "beta-secret.md",
          mime: "text/markdown",
          origin: "upload",
          text: "Classified blueprint marker BETA-CRIMSON-772 for project B.",
        });
        const personal = yield* ingestSource(sql, {
          scope: "",
          name: "personal-note.md",
          mime: "text/markdown",
          origin: "upload",
          text: "Classified blueprint marker PERSONAL-AMBER-553 for general space.",
        });
        const threadOther = yield* ingestSource(sql, {
          scope: "thread:thread-2",
          name: "thread2-attachment.txt",
          mime: "text/plain",
          origin: "attachment",
          text: "Classified blueprint marker THREAD2-VIOLET-441 for another chat.",
        });

        // Isolated scope A may only read scope-A and its own thread:thread-1.
        const isolatedScopes = ["scope-A", "thread:thread-1"];

        const listed = yield* listSources(sql, isolatedScopes);
        assert.deepStrictEqual(
          listed.map((file) => file.id),
          [fileA.id],
        );

        const hits = yield* searchSourceChunks(sql, {
          scopes: isolatedScopes,
          query: "Classified blueprint marker",
          limit: 20,
        });
        assert.lengthOf(hits, 1);
        assert.strictEqual(hits[0]!.fileId, fileA.id);

        // Even pinning out-of-scope IDs must never leak them.
        const turn = yield* retrieveSourcesForTurn(sql, {
          scopes: isolatedScopes,
          query: "Classified blueprint marker",
          pinnedFileIds: [fileB.id, personal.id, threadOther.id],
        });
        assert.deepStrictEqual(
          turn.files.map((entry) => entry.fileId),
          [fileA.id],
        );
        assert.notInclude(turn.contextText, "BETA-CRIMSON-772");
        assert.notInclude(turn.contextText, "PERSONAL-AMBER-553");
        assert.notInclude(turn.contextText, "THREAD2-VIOLET-441");

        // Direct chunk reads outside allowed scopes return null.
        assert.isNull(yield* readSourceChunks(sql, { scopes: isolatedScopes, fileId: fileB.id }));
        assert.isNull(
          yield* readSourceChunks(sql, { scopes: isolatedScopes, fileId: personal.id }),
        );
        assert.isNull(
          yield* readSourceChunks(sql, { scopes: isolatedScopes, fileId: threadOther.id }),
        );
        const allowedRead = yield* readSourceChunks(sql, {
          scopes: isolatedScopes,
          fileId: fileA.id,
        });
        assert.isNotNull(allowedRead);
        assert.strictEqual(allowedRead!.file.id, fileA.id);
      }),
  );

  it.effect(
    "handles scanned PDFs, document extraction, pagination <= 7.5 KB, LIKE fallback, and soft delete",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        // Scanned PDF with no extracted text -> unsupported with OCR message.
        const scanned = yield* ingestSource(sql, {
          scope: "proj-1",
          name: "scan.pdf",
          mime: "application/pdf",
          origin: "upload",
          extractedPages: [{ page: 1, text: "   " }],
        });
        assert.strictEqual(scanned.status, "unsupported");
        assert.strictEqual(scanned.error, "Scanned PDF: needs OCR");
        assert.strictEqual(scanned.chars, 0);

        // DocumentText callback path for DOCX.
        const docx = yield* ingestSource(sql, {
          scope: "proj-1",
          name: "proposal.docx",
          mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          origin: "upload",
          data: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
          text: "Executive summary for the Quantum Lattice rollout in Q4.",
        });
        assert.strictEqual(docx.status, "ready");
        assert.isAbove(docx.chars, 20);

        // Long multi-chunk source to test paginated reading <= 7.5 KB.
        const longBody = Array.from(
          { length: 20 },
          (_, i) =>
            `# Section ${i + 1}\n${"Detailed technical specification sentence. ".repeat(24)}`,
        ).join("\n\n");
        const longDoc = yield* ingestSource(sql, {
          scope: "proj-1",
          name: "handbook.md",
          mime: "text/markdown",
          origin: "upload",
          text: longBody,
        });
        assert.strictEqual(longDoc.status, "ready");

        const page1 = yield* readSourceChunks(sql, {
          scopes: ["proj-1"],
          fileId: longDoc.id,
          startSeq: 0,
          count: 20,
        });
        assert.isNotNull(page1);
        assert.isNotNull(page1!.nextSeq);
        const page1Bytes = page1!.chunks.reduce(
          (sum, chunk) => sum + Buffer.byteLength(chunk.body, "utf8"),
          0,
        );
        assert.isAtMost(page1Bytes, 7_500);

        const page2 = yield* readSourceChunks(sql, {
          scopes: ["proj-1"],
          fileId: longDoc.id,
          startSeq: page1!.nextSeq!,
          count: 20,
        });
        assert.isNotNull(page2);
        assert.strictEqual(page2!.chunks[0]!.seq, page1!.nextSeq);

        // Soft delete removes chunks via trigger and bumps lc_settings.revision.
        const revBefore = (yield* sql<{ readonly revision: number }>`
          SELECT revision FROM lc_settings WHERE id = 1
        `)[0]!.revision;

        const removed = yield* removeSources(sql, [docx.id]);
        assert.strictEqual(removed.removed, 1);

        const revAfter = (yield* sql<{ readonly revision: number }>`
          SELECT revision FROM lc_settings WHERE id = 1
        `)[0]!.revision;
        assert.isAbove(revAfter, revBefore);

        const remainingChunks = yield* sql`SELECT 1 FROM lc_source_chunks WHERE file = ${docx.id}`;
        assert.isEmpty(remainingChunks);

        const deletedSearch = yield* searchSourceChunks(sql, {
          scopes: ["proj-1"],
          query: "Quantum Lattice rollout",
        });
        assert.isEmpty(deletedSearch);

        // Drop FTS5 virtual table to verify LIKE fallback cleanly finds chunks.
        yield* sql`DROP TRIGGER IF EXISTS lc_source_chunks_ai`;
        yield* sql`DROP TRIGGER IF EXISTS lc_source_chunks_ad`;
        yield* sql`DROP TABLE IF EXISTS lc_source_fts`;

        const fallbackHits = yield* searchSourceChunks(sql, {
          scopes: ["proj-1"],
          query: "Section 12 technical specification",
          limit: 5,
        });
        assert.isNotEmpty(fallbackHits);
        assert.strictEqual(fallbackHits[0]!.fileId, longDoc.id);
      }),
  );

  it.effect(
    "reads and updates lc_projects metadata and forces space_access='own' when isolated",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;

        yield* sql`INSERT INTO lc_folders(id, parent, title, position) VALUES ('folder-1', NULL, 'Research', 0)`;

        const initial = yield* getProjectFolderMeta(sql, "folder-1");
        assert.strictEqual(initial.folder?.title, "Research");
        assert.strictEqual(initial.meta.isolated, false);
        assert.strictEqual(initial.meta.spaceAccess, "all");
        assert.strictEqual(initial.meta.icon, "");
        assert.strictEqual(initial.meta.color, "");

        const updated = yield* updateProjectMeta(sql, {
          scope: "folder-1",
          title: "Deep Research",
          icon: "Brain",
          color: "violet",
          instructions: "Always cite primary sources with page numbers.",
          isolated: true,
          // Even if caller passes 'all', isolated=true must lock space_access to 'own'.
          spaceAccess: "all",
        });
        assert.strictEqual(updated.isolated, true);
        assert.strictEqual(updated.spaceAccess, "own");
        assert.strictEqual(updated.icon, "Brain");
        assert.strictEqual(updated.color, "violet");
        assert.strictEqual(updated.instructions, "Always cite primary sources with page numbers.");

        const persisted = yield* getProjectFolderMeta(sql, "folder-1");
        assert.strictEqual(persisted.folder?.title, "Deep Research");
        assert.strictEqual(persisted.meta.spaceAccess, "own");

        // Turning isolation off allows spaceAccess='all' again.
        const relaxed = yield* updateProjectMeta(sql, {
          scope: "folder-1",
          isolated: false,
          spaceAccess: "all",
        });
        assert.strictEqual(relaxed.isolated, false);
        assert.strictEqual(relaxed.spaceAccess, "all");
        assert.strictEqual((yield* getProjectMeta(sql, "folder-1")).spaceAccess, "all");

        // Rejects credentials in instructions.
        const bad = yield* Effect.result(
          updateProjectMeta(sql, {
            scope: "folder-1",
            instructions: "Use key sk-proj-1234567890abcdefghijklmnop for API calls.",
          }),
        );
        assert.strictEqual(bad._tag, "Failure");
      }),
  );
});
