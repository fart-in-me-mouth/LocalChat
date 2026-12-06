// @effect-diagnostics nodeBuiltinImport:off -- synchronous deflateRawSync for in-memory ZIP generation.
import * as NodeZlib from "node:zlib";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  getProjectFolderMeta,
  listSources,
  type SourceFile,
} from "../../persistence/LocalChatSources.ts";
import { hiddenVariantThreads } from "../../persistence/LocalChatVariants.ts";

export type ProjectExportFormat = "markdown" | "zip";

export interface BuildProjectExportInput {
  readonly scope: string;
  readonly format: ProjectExportFormat;
}

export interface ProjectExportStats {
  readonly title: string;
  readonly sourceCount: number;
  readonly memoryCount: number;
  readonly chatCount: number;
}

export interface ProjectExportBundle {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: Uint8Array;
  readonly text?: string | undefined;
  readonly stats: ProjectExportStats;
}

export class ProjectExportError extends Schema.TaggedError<ProjectExportError>()(
  "ProjectExportError",
  {
    code: Schema.Literals(["invalid_input", "not_found"]),
    message: Schema.String,
  },
) {}

interface EntryRow {
  readonly id: string;
  readonly kind: string;
  readonly body: string;
  readonly origin_thread: string | null;
}

interface ThreadRow {
  readonly thread_id: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MessageRow {
  readonly message_id: string;
  readonly role: string;
  readonly created_at: string;
  readonly text: string | null;
}

interface ChatTranscript {
  readonly threadId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<{
    readonly role: string;
    readonly createdAt: string;
    readonly text: string;
  }>;
}

export interface ZipEntryInput {
  readonly name: string;
  readonly data: Uint8Array | string;
  readonly modifiedAt?: Date | undefined;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date | undefined): { readonly time: number; readonly date: number } {
  if (!date) return { time: 0, date: (1 << 5) | 1 };
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

/**
 * Packages in-memory UTF-8/binary entries into a standard PKZIP archive using Deflate (or Store
 * for empty/incompressible files) with UTF-8 filename flags (`0x0800`).
 */
function createZipBuffer(entries: ReadonlyArray<ZipEntryInput>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, "").replaceAll("\\", "/");
    const nameBytes = encoder.encode(cleanName);
    const rawBytes = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const checksum = crc32(rawBytes);

    let method = 0; // Store
    let compressedBytes = rawBytes;
    if (rawBytes.byteLength > 0) {
      const deflated = NodeZlib.deflateRawSync(rawBytes);
      if (deflated.byteLength < rawBytes.byteLength) {
        method = 8; // Deflate
        compressedBytes = deflated;
      }
    }

    const { time: dosTime, date: dosDate } = toDosDateTime(entry.modifiedAt);
    const flags = 0x0800; // UTF-8 filename encoding

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBytes.byteLength, 18);
    localHeader.writeUInt32LE(rawBytes.byteLength, 22);
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBytes, compressedBytes);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBytes.byteLength, 20);
    centralHeader.writeUInt32LE(rawBytes.byteLength, 24);
    centralHeader.writeUInt16LE(nameBytes.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);

    offset += localHeader.byteLength + nameBytes.byteLength + compressedBytes.byteLength;
  }

  const centralDirectoryOffset = offset;
  let centralDirectorySize = 0;
  for (const part of centralParts) centralDirectorySize += part.byteLength;

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectorySize, 12);
  eocd.writeUInt32LE(centralDirectoryOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Uint8Array.from(Buffer.concat([...localParts, ...centralParts, eocd]));
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || fallback;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

function renderInstructionsDoc(title: string, instructions: string): string {
  const trimmed = instructions.trim();
  return [
    `# ${title}: Project Instructions`,
    "",
    trimmed || "_No custom project instructions configured._",
    "",
  ].join("\n");
}

function renderSourcesManifestDoc(title: string, sources: ReadonlyArray<SourceFile>): string {
  const lines = [`# ${title}: Sources Manifest`, ""];
  if (sources.length === 0) {
    lines.push("_No sources uploaded to this project._", "");
    return lines.join("\n");
  }
  lines.push(
    "| File | Type | Size | Pages | Status | Origin | Added |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const source of sources) {
    lines.push(
      `| ${escapeMarkdownCell(source.name)} | ${escapeMarkdownCell(source.mime)} | ${formatByteSize(source.bytes)} | ${source.pages ?? "-"} | ${source.status} | ${source.origin} | ${source.createdAt} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function renderMemoriesDoc(title: string, entries: ReadonlyArray<EntryRow>): string {
  const lines = [`# ${title}: Memories & Saved Notes`, ""];
  if (entries.length === 0) {
    lines.push("_No memories or saved notes in this project._", "");
    return lines.join("\n");
  }
  const memories = entries.filter((entry) => entry.kind === "memory");
  const savedNotes = entries.filter((entry) => entry.kind !== "memory");

  if (memories.length > 0) {
    lines.push("## Memories", "");
    for (const item of memories) {
      lines.push(`- ${item.body.replace(/\r?\n/g, "\n  ")}`);
    }
    lines.push("");
  }

  if (savedNotes.length > 0) {
    lines.push("## Saved Notes", "");
    for (const item of savedNotes) {
      lines.push(`### Note ${item.id.slice(0, 8)}`, "", item.body, "");
    }
  }
  return lines.join("\n");
}

function renderChatTranscriptDoc(chat: ChatTranscript): string {
  const lines = [
    `# ${chat.title || "Untitled chat"}`,
    "",
    `- **Thread ID:** \`${chat.threadId}\``,
    `- **Created:** ${chat.createdAt}`,
    `- **Updated:** ${chat.updatedAt}`,
    "",
    "---",
    "",
  ];
  if (chat.messages.length === 0) {
    lines.push("_No messages recorded._", "");
    return lines.join("\n");
  }
  for (const msg of chat.messages) {
    const speaker = msg.role === "user" ? "User" : "Assistant";
    lines.push(`### ${speaker} (${msg.createdAt})`, "", msg.text.trim() || "_(empty)_", "");
  }
  return lines.join("\n");
}

function allocateChatFilenames(
  chats: ReadonlyArray<ChatTranscript>,
): ReadonlyArray<{ readonly chat: ChatTranscript; readonly path: string }> {
  const seen = new Map<string, number>();
  return chats.map((chat, index) => {
    const base = slugify(chat.title, `chat-${index + 1}`);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const filename = count === 1 ? `${base}.md` : `${base}-${count}.md`;
    return { chat, path: `chats/${filename}` };
  });
}

function renderReadmeDoc(input: {
  readonly title: string;
  readonly scope: string;
  readonly exportedAt: string;
  readonly isolated: boolean;
  readonly spaceAccess: string;
  readonly sourceCount: number;
  readonly memoryCount: number;
  readonly chatEntries: ReadonlyArray<{ readonly chat: ChatTranscript; readonly path: string }>;
}): string {
  const lines = [
    `# ${input.title}`,
    "",
    `Exported from Local Chat on ${input.exportedAt}.`,
    "",
    "## Project Settings",
    "",
    `- **Scope ID:** \`${input.scope}\``,
    `- **Privacy mode:** ${input.isolated ? "Project-only (isolated)" : "Standard"}`,
    `- **Space access:** ${input.spaceAccess}`,
    `- **Sources:** ${input.sourceCount}`,
    `- **Memories & notes:** ${input.memoryCount}`,
    `- **Chats:** ${input.chatEntries.length}`,
    "",
    "## Contents",
    "",
    "- `instructions.md`: Custom project instructions",
    "- `sources-manifest.md`: Uploaded sources and metadata",
    "- `memories.md`: Project memories and saved notes",
  ];
  if (input.chatEntries.length > 0) {
    lines.push("", "## Chats", "");
    for (const item of input.chatEntries) {
      lines.push(`- [${item.chat.title || "Untitled chat"}](${item.path})`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function renderCombinedMarkdown(input: {
  readonly title: string;
  readonly scope: string;
  readonly exportedAt: string;
  readonly isolated: boolean;
  readonly spaceAccess: string;
  readonly instructions: string;
  readonly sources: ReadonlyArray<SourceFile>;
  readonly entries: ReadonlyArray<EntryRow>;
  readonly chats: ReadonlyArray<ChatTranscript>;
}): string {
  const sections: string[] = [
    `# ${input.title}`,
    "",
    `_Exported from Local Chat on ${input.exportedAt}._`,
    "",
    "## Settings",
    "",
    `- **Scope ID:** \`${input.scope}\``,
    `- **Privacy mode:** ${input.isolated ? "Project-only (isolated)" : "Standard"}`,
    `- **Space access:** ${input.spaceAccess}`,
    "",
    "---",
    "",
    "## Instructions",
    "",
    input.instructions.trim() || "_No custom project instructions configured._",
    "",
    "---",
    "",
    "## Sources",
    "",
  ];

  if (input.sources.length === 0) {
    sections.push("_No sources uploaded to this project._", "");
  } else {
    sections.push(
      "| File | Type | Size | Pages | Status | Origin | Added |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const source of input.sources) {
      sections.push(
        `| ${escapeMarkdownCell(source.name)} | ${escapeMarkdownCell(source.mime)} | ${formatByteSize(source.bytes)} | ${source.pages ?? "-"} | ${source.status} | ${source.origin} | ${source.createdAt} |`,
      );
    }
    sections.push("");
  }

  sections.push("---", "", "## Memories & Notes", "");
  if (input.entries.length === 0) {
    sections.push("_No memories or saved notes in this project._", "");
  } else {
    for (const entry of input.entries) {
      const tag = entry.kind === "memory" ? "Memory" : "Saved note";
      sections.push(`- **[${tag}]** ${entry.body.replace(/\r?\n/g, "\n  ")}`);
    }
    sections.push("");
  }

  sections.push("---", "", "## Chats", "");
  if (input.chats.length === 0) {
    sections.push("_No visible chats in this project._", "");
  } else {
    for (const chat of input.chats) {
      sections.push(`### ${chat.title || "Untitled chat"}`, "");
      sections.push(`_Updated ${chat.updatedAt}_`, "");
      if (chat.messages.length === 0) {
        sections.push("_No messages recorded._", "");
      } else {
        for (const msg of chat.messages) {
          const speaker = msg.role === "user" ? "User" : "Assistant";
          sections.push(`#### ${speaker}`, "", msg.text.trim() || "_(empty)_", "");
        }
      }
      sections.push("---", "");
    }
  }

  return sections.join("\n");
}

/**
 * Builds a complete Markdown or ZIP export bundle for a Local Chat project scope, including
 * instructions, sources manifest, memories/notes, and visible chat transcripts while strictly
 * excluding temporary chats, hidden variant siblings, deleted threads, and other scopes.
 */
export const buildProjectExportBundle = Effect.fn("LocalChat.buildProjectExportBundle")(function* (
  sql: SqlClient.SqlClient,
  input: BuildProjectExportInput,
) {
  const scope = input.scope.trim();
  if (!scope || scope.length > 200) {
    return yield* new ProjectExportError({
      code: "invalid_input",
      message: "Provide a valid project scope to export.",
    });
  }

  const { folder, meta } = yield* getProjectFolderMeta(sql, scope);
  const sources = yield* listSources(sql, [scope]);
  const entries = yield* sql<EntryRow>`
    SELECT id, kind, body, origin_thread
    FROM lc_entries
    WHERE scope = ${scope} AND removed = 0
    ORDER BY rowid ASC
  `;

  const hiddenVariants = new Set(yield* hiddenVariantThreads(sql));
  const rawThreads = yield* sql<ThreadRow>`
    SELECT t.thread_id, t.title, t.created_at, t.updated_at
    FROM orchestration_v2_projection_threads t
    JOIN lc_thread_scope ts ON ts.thread_id = t.thread_id
    WHERE ts.scope = ${scope}
      AND t.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id = t.thread_id
      )
    ORDER BY t.updated_at DESC, t.thread_id ASC
  `;

  const visibleThreads = rawThreads.filter((thread) => !hiddenVariants.has(thread.thread_id));

  const chats: ChatTranscript[] = [];
  for (const thread of visibleThreads) {
    const messages = yield* sql<MessageRow>`
      SELECT
        message_id,
        role,
        created_at,
        json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${thread.thread_id}
        AND role IN ('user', 'assistant')
        AND streaming = 0
      ORDER BY created_at ASC, message_id ASC
    `;
    chats.push({
      threadId: thread.thread_id,
      title: thread.title,
      createdAt: thread.created_at,
      updatedAt: thread.updated_at,
      messages: messages.map((msg) => ({
        role: msg.role,
        createdAt: msg.created_at,
        text: msg.text ?? "",
      })),
    });
  }

  const title = folder?.title.trim() || scope;
  const now = yield* DateTime.now;
  const exportedAt = DateTime.formatIso(now);
  const modifiedAt = DateTime.toDateUtc(now);
  const baseSlug = slugify(title, "project-export");

  const stats: ProjectExportStats = {
    title,
    sourceCount: sources.length,
    memoryCount: entries.length,
    chatCount: chats.length,
  };

  if (input.format === "markdown") {
    const markdown = renderCombinedMarkdown({
      title,
      scope,
      exportedAt,
      isolated: meta.isolated,
      spaceAccess: meta.spaceAccess,
      instructions: meta.instructions,
      sources,
      entries,
      chats,
    });
    return {
      filename: `${baseSlug}.md`,
      mimeType: "text/markdown;charset=utf-8",
      content: new TextEncoder().encode(markdown),
      text: markdown,
      stats,
    } satisfies ProjectExportBundle;
  }

  const chatEntries = allocateChatFilenames(chats);
  const zipEntries: ZipEntryInput[] = [
    {
      name: "README.md",
      data: renderReadmeDoc({
        title,
        scope,
        exportedAt,
        isolated: meta.isolated,
        spaceAccess: meta.spaceAccess,
        sourceCount: sources.length,
        memoryCount: entries.length,
        chatEntries,
      }),
      modifiedAt,
    },
    {
      name: "instructions.md",
      data: renderInstructionsDoc(title, meta.instructions),
      modifiedAt,
    },
    {
      name: "sources-manifest.md",
      data: renderSourcesManifestDoc(title, sources),
      modifiedAt,
    },
    {
      name: "memories.md",
      data: renderMemoriesDoc(title, entries),
      modifiedAt,
    },
    ...chatEntries.map((item) => ({
      name: item.path,
      data: renderChatTranscriptDoc(item.chat),
      modifiedAt,
    })),
  ];

  return {
    filename: `${baseSlug}.zip`,
    mimeType: "application/zip",
    content: createZipBuffer(zipEntries),
    stats,
  } satisfies ProjectExportBundle;
});
