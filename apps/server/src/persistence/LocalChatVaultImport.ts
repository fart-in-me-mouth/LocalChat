import {
  ChatAttachmentId,
  ChatFileAttachment,
  ChatImageAttachment,
  CommandId,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import { ProjectService } from "../project/ProjectService.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";
import {
  attachmentFileExtension,
  createDeterministicAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";

const Capsule = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    threadId: ThreadId,
    title: Schema.String,
    selected: ModelSelection,
    messages: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        role: Schema.Literals(["user", "assistant"]),
        text: Schema.String,
        createdAt: Schema.String,
        instance: Schema.NullOr(Schema.String),
        model: Schema.NullOr(Schema.String),
        attachments: Schema.Array(Schema.Union([ChatImageAttachment, ChatFileAttachment])),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    blobs: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        extension: Schema.String,
        sha256: Schema.String,
        data: Schema.String,
      }),
    ),
  }),
);
class ImportError extends Schema.TaggedError<ImportError>()("VaultTransferRejected", {
  message: Schema.String,
}) {}
const reject = (message: string) => new ImportError({ message });
const asciiDigest = /^[a-f0-9]{64}$/;
const decodeCapsule = Schema.decodeEffect(Capsule);
export const restorePrivateConversation = Effect.fn("LocalChat.restorePrivateConversation")(
  function* (digest: string) {
    if (!asciiDigest.test(digest)) return yield* reject("Invalid transfer receipt.");
    const cfg = yield* ServerConfig,
      db = yield* SqlClient.SqlClient,
      fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path,
      codec = yield* Digest.Digest;
    const sha = (b: Uint8Array) => codec.digest(Digest.sha256, b).pipe(Effect.map(Hex.encode));
    // The route only accepts the transfer selected by the native verified-volume launcher.
    const incoming = path.join(cfg.baseDir, "incoming", digest + ".json");
    const stat = yield* fs.stat(incoming);
    if (stat.type !== "File" || Number(stat.size) > 94 * 1024 * 1024)
      return yield* reject("Invalid transfer size.");
    const bytes = yield* fs.readFile(incoming);
    if ((yield* sha(bytes)) !== digest) return yield* reject("Transfer was not intact.");
    const doc = yield* decodeCapsule(new TextDecoder().decode(bytes));
    if (!/^[a-zA-Z0-9:_-]{1,120}$/.test(doc.threadId))
      return yield* reject("Unsupported conversation identity.");
    const prior = (yield* db<{
      digest: string;
    }>`SELECT digest FROM lc_vault_imports WHERE thread_id=${doc.threadId}`)[0];
    if (prior && prior.digest !== digest)
      return yield* reject("An earlier private copy already exists. It will not be overwritten.");
    if (
      !prior &&
      (yield* db`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${doc.threadId}`)
        .length
    )
      return yield* reject("The destination identity is already in use.");
    const projectId = ProjectId.make("vault-" + doc.threadId);
    if (!(yield* db`SELECT 1 FROM projection_projects WHERE project_id=${projectId}`).length) {
      const projects = yield* ProjectService;
      yield* projects.create({
        commandId: CommandId.make("vault-project-" + digest),
        projectId,
        title: "Private conversation",
        workspaceRoot: path.join(cfg.baseDir, "projects", digest),
        createWorkspaceRootIfMissing: true,
      });
    }
    yield* db`INSERT OR IGNORE INTO lc_projects(id,isolated,instructions) VALUES(${projectId},1,'')`;
    const blobs = new Map(doc.blobs.map((b) => [b.id, b]));
    const history: ImportedHistoryMessage[] = [];
    yield* fs.makeDirectory(cfg.attachmentsDir, { recursive: true });
    for (const [i, m] of doc.messages.entries()) {
      if (!Number.isFinite(Date.parse(m.createdAt)) || m.text.length > 200000)
        return yield* reject("Unsupported message.");
      const attachments = [];
      for (const [j, a] of m.attachments.entries()) {
        const blob = blobs.get(a.id);
        if (!blob || !asciiDigest.test(blob.sha256)) return yield* reject("Missing attachment.");
        const data = Buffer.from(blob.data, "base64");
        if (data.byteLength !== a.sizeBytes || (yield* sha(data)) !== blob.sha256)
          return yield* reject("Incomplete attachment.");
        const movedId = createDeterministicAttachmentId(
          doc.threadId,
          i + ":" + j + ":" + blob.sha256,
          a.type === "file" ? attachmentFileExtension(a.name) : undefined,
        );
        if (!movedId) return yield* reject("Unsupported attachment identity.");
        const attachment = { ...a, id: ChatAttachmentId.make(movedId) };
        const target = resolveAttachmentPath({ attachmentsDir: cfg.attachmentsDir, attachment });
        if (!target) return yield* reject("Unsupported attachment path.");
        if (!(yield* fs.exists(target))) yield* fs.writeFile(target, data, { flag: "wx" });
        if ((yield* sha(yield* fs.readFile(target))) !== blob.sha256)
          return yield* reject("Attachment verification failed.");
        attachments.push(attachment);
      }
      history.push({
        role: m.role,
        text: m.text,
        createdAt: m.createdAt,
        attachments,
        ...(m.instance ? { label: [m.instance, m.model].filter(Boolean).join(" · ") } : {}),
      });
    }
    yield* db`INSERT OR IGNORE INTO lc_vault_imports(thread_id,digest) VALUES(${doc.threadId},${digest})`;
    const imports = yield* ThreadImportService;
    yield* imports.importThread({
      source: {
        environmentId: EnvironmentId.make("local-chat-private-transfer"),
        threadId: doc.threadId,
        handoffId: digest,
      },
      projectId,
      title: doc.title,
      modelSelection: doc.selected,
      runtimeMode: "approval-required",
      interactionMode: "default",
      linkOrigin: undefined,
      messages: [],
      vaultHistory: { id: doc.threadId, messages: history },
    });
    yield* db.withTransaction(
      Effect.gen(function* () {
        for (const [i, m] of doc.messages.entries()) {
          const id = doc.threadId + ":" + String(i).padStart(6, "0");
          const written = (yield* db<{
            text: string;
            role: string;
            count: number;
          }>`SELECT json_extract(payload_json,'$.text') AS text,role,json_array_length(payload_json,'$.attachments') AS count FROM orchestration_v2_projection_messages WHERE message_id=${id} AND thread_id=${doc.threadId}`)[0];
          if (
            !written ||
            written.role !== m.role ||
            written.text !== m.text ||
            written.count !== m.attachments.length
          )
            return yield* reject("Imported history could not be verified.");
          yield* db`INSERT OR REPLACE INTO lc_import_labels(message_id,instance,model) VALUES(${id},${m.instance},${m.model})`;
        }
      }),
    );
    return { threadId: doc.threadId, messages: history.length, digest };
  },
);
