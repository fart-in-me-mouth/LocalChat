// Real Electron menu → real server import/purge, with a simulated *mount* on this PC.
// Every profile and byte is synthetic. No OS volumes are created, formatted, locked, or unlocked.
import { _electron } from "playwright-core";
import electron from "electron";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeSqlite from "node:sqlite";
import * as NodeAssert from "node:assert/strict";
import * as NodeTimersPromises from "node:timers/promises";
const assert = NodeAssert.default,
  { DatabaseSync } = NodeSqlite;
const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lc-vault-e2e-"));
const desktop = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const main = NodePath.join(desktop, "local-chat.cjs"),
  vault = NodePath.join(desktop, "vault.cjs");
const regular = NodePath.join(base, "ordinary"),
  volume = NodePath.join(base, "synthetic-volume"),
  target = NodePath.join(volume, "LocalChatVault");
for (const dir of [NodePath.join(regular, "userdata"), volume])
  NodeFS.mkdirSync(dir, { recursive: true });
const fixture = NodeURL.fileURLToPath(
  new URL("../../../scripts/fixtures/local-chat-acp.mjs", import.meta.url),
);
const records = NodePath.join(base, "fixture-records.ndjson");
NodeFS.writeFileSync(
  NodePath.join(regular, "userdata", "settings.json"),
  JSON.stringify({
    defaultModelSelection: { instanceId: "test-delta", model: "fixture-delta" },
    providerInstances: {
      "test-delta": {
        driver: "acpRegistry",
        displayName: "Delta",
        enabled: true,
        config: {
          source: "local",
          commandPath: process.execPath,
          commandArgs: [fixture, "Delta", records],
        },
      },
    },
  }),
);
const child = NodePath.join(base, "private-host.cjs"),
  parent = NodePath.join(base, "ordinary-host.cjs"),
  errors = NodePath.join(base, "errors.txt");
const nativeMocks = `const fs=require('node:fs'),{app,dialog,BrowserWindow}=require('electron'); const mount=${JSON.stringify(volume)}, native=require(${JSON.stringify(vault)}); const inspect=()=>({root:mount,uid:'disposable-synthetic-id'});dialog.showErrorBox=(title,detail)=>fs.appendFileSync(${JSON.stringify(errors)},title+': '+detail+String.fromCharCode(10));`;
NodeFS.writeFileSync(
  child,
  nativeMocks +
    `native.verify=inspect;dialog.showMessageBox=async()=>({response:0});const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(NodePath.join(base, "close-private"))})){clearInterval(timer);BrowserWindow.getAllWindows()[0]?.close();}},200);require(${JSON.stringify(main)});`,
);
NodeFS.writeFileSync(
  parent,
  nativeMocks +
    `const oldOpen=native.openVault; native.openVault=(input,callbacks)=>oldOpen(input,{...callbacks,inspect,lock:()=>fs.writeFileSync(${JSON.stringify(NodePath.join(base, "lock-requested"))},"yes"),launch:(_app,profile,root,tmp,digest)=>new Promise((ok,no)=>{const p=require('node:child_process').spawn(process.execPath,[${JSON.stringify(child)}],{cwd:tmp,env:{...process.env,LOCALCHAT_PROFILE:profile,LOCALCHAT_VAULT_ROOT:root,LOCALCHAT_VAULT_IMPORT:digest,TMP:tmp,TEMP:tmp},stdio:'ignore',windowsHide:true});p.once('error',no);p.once('exit',c=>c===0?ok():no(Error('child failed')));})});dialog.showOpenDialog=async()=>({canceled:false,filePaths:[mount]});dialog.showMessageBox=async(...args)=>({response:args.at(-1).type==='question'?1:0});require(${JSON.stringify(main)});`,
);
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const app = await _electron.launch({
  executablePath: electron,
  args: [parent],
  env: { ...env, LOCALCHAT_PROFILE: regular },
  timeout: 60000,
});
const sql = (profile, q, ...args) => {
  const db = new DatabaseSync(NodePath.join(profile, "userdata", "statev2.sqlite"), {
    readOnly: true,
  });
  try {
    return db.prepare(q).all(...args);
  } finally {
    db.close();
  }
};
let faults = () => (NodeFS.existsSync(errors) ? NodeFS.readFileSync(errors, "utf8") : "");
async function until(check) {
  for (let t = 0; t < 500; t++) {
    if (faults()) throw Error(faults());
    if (await check()) return;
    await NodeTimersPromises.setTimeout(200);
  }
  throw Error("Timed out waiting for private migration.");
}
try {
  const page = await app.firstWindow();
  const edit = page.locator('[contenteditable="true"]:visible').last();
  await edit.waitFor({ timeout: 60000 });
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1MAAAAASUVORK5CYII=",
    "base64",
  );
  const text = "Synthetic locked recipe BLOOM-579";
  await edit.fill(text);
  await page
    .locator("input[type=file][multiple]")
    .last()
    .setInputFiles([
      { name: "private-image.png", mimeType: "image/png", buffer: image },
      {
        name: "private-note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("SYNTHETIC-PRIVATE-FILE-841"),
      },
    ]);
  // Documents are inline chips. Insert the prompt first: replacing contenteditable later
  // would deliberately remove the document mention, unlike typing beside an attachment.
  await page.getByText("private-note.txt", { exact: false }).first().waitFor({ timeout: 12000 });
  await edit.focus();
  await edit.press("End");
  await edit.press("Enter");
  await until(
    () =>
      sql(regular, "SELECT 1 FROM orchestration_v2_projection_runs WHERE status='completed'")
        .length,
  );
  const thread = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1));
  const ordinaryPost = (payload) =>
    page.evaluate(
      async (p) =>
        (
          await fetch("/api/localchat/library", {
            method: "POST",
            headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
            body: JSON.stringify(p),
          })
        ).status,
      payload,
    );
  const stamp = sql(
    regular,
    "SELECT updated_at FROM orchestration_v2_projection_threads WHERE thread_id=?",
    thread,
  )[0].updated_at;
  assert.equal(
    await ordinaryPost({
      action: "retireTransferred",
      id: thread,
      scope: stamp,
      text: "a".repeat(64),
    }),
    403,
  );
  assert.equal(
    await ordinaryPost({
      action: "retireTransferred",
      id: thread,
      scope: stamp,
      text: "a".repeat(64),
      parent: "2".repeat(64),
    }),
    403,
  );
  assert.equal(
    await ordinaryPost({
      action: "add",
      mode: "memory",
      text: "Unrelated recipe remains available.",
    }),
    200,
  );
  await page.evaluate(() =>
    localStorage.setItem("localchat-regression-other-draft", "unrelated draft"),
  );
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()
      .items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === "Lock current conversation…");
    if (!item) throw Error("Missing native lock control");
    item.click();
  });
  await until(
    () =>
      NodeFS.existsSync(NodePath.join(target, "receipts")) &&
      NodeFS.readdirSync(NodePath.join(target, "receipts")).length > 0,
  );
  const r = sql(
    target,
    "SELECT role,json_extract(payload_json,'$.text') text FROM orchestration_v2_projection_messages WHERE thread_id=? ORDER BY created_at",
    thread,
  );
  assert.ok(r[0].text.startsWith(text));
  assert.equal(
    r[0].text,
    sql(
      regular,
      "SELECT json_extract(payload_json,'$.text') text FROM orchestration_v2_projection_messages WHERE thread_id=? AND role='user'",
      thread,
    )[0].text,
  );
  assert.equal(r[1].role, "assistant");
  assert.equal(
    sql(target, "SELECT instance FROM lc_import_labels WHERE model='fixture-delta'")[0].instance,
    "test-delta",
  );
  const attachments = NodeFS.readdirSync(NodePath.join(target, "userdata", "attachments")).filter(
    (x) => x.endsWith(".png"),
  );
  assert.equal(attachments.length, 1);
  const txt = NodeFS.readdirSync(NodePath.join(target, "userdata", "attachments")).find((name) =>
    name.endsWith("-txt.txt"),
  );
  assert.ok(txt);
  assert.equal(
    NodeFS.readFileSync(NodePath.join(target, "userdata", "attachments", txt), "utf8"),
    "SYNTHETIC-PRIVATE-FILE-841",
  );
  assert.ok(
    NodeFS.readFileSync(NodePath.join(target, "userdata", "attachments", attachments[0])).equals(
      image,
    ),
  );
  assert.equal(
    sql(target, "SELECT count(*) n FROM orchestration_v2_projection_provider_sessions")[0].n,
    0,
  );
  assert.equal(
    sql(
      regular,
      "SELECT count(*) n FROM orchestration_v2_projection_messages WHERE thread_id=?",
      thread,
    )[0].n,
    2,
    "never remove the ordinary copy before receipt and verified close",
  );
  NodeFS.writeFileSync(NodePath.join(base, "close-private"), "close");
  await until(
    () =>
      NodeFS.existsSync(NodePath.join(base, "lock-requested")) &&
      !sql(regular, "SELECT 1 FROM orchestration_v2_projection_messages WHERE thread_id=?", thread)
        .length,
  );
  assert.equal(
    sql(
      regular,
      "SELECT count(*) n FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH ?",
      '"BLOOM-579"',
    )[0].n,
    0,
  );
  // Wait for both SQL compaction and renderer-cache clearing (not merely a missing projection row).
  const containsMarker = (dir) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const name = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (containsMarker(name)) return true;
      } else if (entry.isFile()) {
        try {
          const raw = NodeFS.readFileSync(name);
          if (
            raw.includes(image) ||
            [
              "BLOOM-579",
              "private-image.png",
              "private-note.txt",
              "SYNTHETIC-PRIVATE-FILE-841",
            ].some(
              (marker) =>
                raw.includes(Buffer.from(marker)) || raw.includes(Buffer.from(marker, "utf16le")),
            )
          )
            return true;
        } catch (e) {
          if (e.code !== "ENOENT" && e.code !== "EBUSY") throw e;
        }
      }
    }
    return false;
  };
  await until(() => !containsMarker(regular));
  await until(async () =>
    page
      .evaluate(
        () => localStorage.getItem("localchat-regression-other-draft") === "unrelated draft",
      )
      .catch(() => false),
  );
  assert.equal(
    sql(
      regular,
      "SELECT count(*) n FROM lc_entries WHERE body='Unrelated recipe remains available.'",
    )[0].n,
    1,
  );
  console.log(
    "PASS: verified private transfer preserved ID, text, attribution and attachment bytes; explicit retirement waited for lock confirmation and purged ordinary search. Volume lifecycle simulated, not a disk-encryption test.",
  );
} catch (error) {
  console.error(error);
  throw error;
} finally {
  NodeFS.writeFileSync(NodePath.join(base, "close-private"), "close");
  // Let the mock child close/receipt callback settle before asking the parent to exit.
  await NodeTimersPromises.setTimeout(700);
  await app.close();
}
