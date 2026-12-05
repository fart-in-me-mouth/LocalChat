// Native-only preparation for transferring a visible branch into a verified encrypted workspace.
// Reads an app-scoped SQLite connection. No vendor session, tool call, credential, sibling
// conversation, or global memory is copied. All text and bytes stay in memory until vault write.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const maxBytes = 64 * 1024 * 1024;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function snapshotChat(db, attachmentsDir, threadId, transcript) {
  const thread = db
    .prepare(
      "SELECT project_id,title,payload_json,updated_at FROM orchestration_v2_projection_threads WHERE thread_id=? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM lc_temporary WHERE thread_id=?)",
    )
    .get(threadId, threadId);
  if (!thread || transcript.project !== thread.project_id || transcript.title !== thread.title)
    throw Error("Chat changed. Close this dialog and retry.");
  if (
    db
      .prepare(
        "SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=? AND status NOT IN ('completed','cancelled','interrupted','failed','rolled_back') LIMIT 1",
      )
      .get(threadId)
  )
    throw Error("Finish or stop the active reply before transferring.");
  const modelSelection = JSON.parse(thread.payload_json).modelSelection;
  if (!modelSelection?.instanceId || !modelSelection.model)
    throw Error("Cannot preserve this chat's selected connection.");
  if (!transcript.messages.length || transcript.messages.length > 2000)
    throw Error("Encrypted transfer supports 1–2,000 visible messages.");
  const rowFor = db.prepare(
    "SELECT m.thread_id,t.project_id,m.role,json_extract(m.payload_json,'$.text') AS text,json_extract(m.payload_json,'$.attachments') AS attachments,m.created_at FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id WHERE m.message_id=? AND m.streaming=0 AND t.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM lc_temporary WHERE thread_id=m.thread_id)",
  );
  const blobs = new Map();
  let size = 0,
    names;
  const messages = transcript.messages.map((m) => {
    const row = rowFor.get(m.id);
    if (
      !row ||
      !["user", "assistant"].includes(row.role) ||
      row.project_id !== thread.project_id ||
      row.text !== m.text ||
      row.role !== m.role ||
      row.text.length > 200000
    )
      throw Error(
        "Cannot safely transfer an incomplete, redacted, or out-of-scope message. The original is unchanged.",
      );
    size += Buffer.byteLength(row.text);
    const attachments = JSON.parse(row.attachments || "[]").map((a) => {
      if (
        !["image", "file"].includes(a.type) ||
        typeof a.id !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(a.id) ||
        typeof a.name !== "string" ||
        typeof a.mimeType !== "string"
      )
        throw Error("An attachment is not portable; the original is unchanged.");
      if (!blobs.has(a.id)) {
        names ??= fs.readdirSync(attachmentsDir);
        const matches = names.filter(
          (n) => n.startsWith(a.id + ".") && /^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(n),
        );
        if (matches.length !== 1)
          throw Error("An attachment is missing or ambiguous; the original is unchanged.");
        const entry = path.join(attachmentsDir, matches[0]);
        if (fs.realpathSync.native(entry).toLowerCase() !== path.resolve(entry).toLowerCase())
          throw Error("Linked attachments cannot be transferred.");
        const stat = fs.lstatSync(entry);
        if (!stat.isFile() || stat.size !== a.sizeBytes || size + stat.size > maxBytes)
          throw Error("Unsupported attachment size or changed file; the original is unchanged.");
        const bytes = fs.readFileSync(entry);
        size += bytes.length;
        blobs.set(a.id, {
          id: a.id,
          extension: path.extname(entry).slice(1).toLowerCase(),
          sha256: hash(bytes),
          data: bytes.toString("base64"),
        });
      }
      return { type: a.type, id: a.id, name: a.name, mimeType: a.mimeType, sizeBytes: a.sizeBytes };
    });
    if (size > maxBytes)
      throw Error("Encrypted transfer is limited to 64 MiB; the original is unchanged.");
    return {
      id: m.id,
      role: m.role,
      text: row.text,
      createdAt: row.created_at,
      instance: m.instance,
      model: m.model,
      attachments,
    };
  });
  return {
    version: 1,
    threadId,
    sourceUpdatedAt: thread.updated_at,
    title: thread.title,
    selected: { instanceId: modelSelection.instanceId, model: modelSelection.model },
    messages,
    blobs: Array.from(blobs.values()),
  };
}
module.exports = { snapshotChat };
