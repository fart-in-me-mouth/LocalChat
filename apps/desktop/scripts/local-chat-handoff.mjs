import * as NodeAssert from "node:assert/strict";
const assert = NodeAssert.default;
import * as NodeSqlite from "node:sqlite";
const { DatabaseSync } = NodeSqlite;
import * as NodeTimersPromises from "node:timers/promises";
const { setTimeout: delay } = NodeTimersPromises;
import * as NodeFS from "node:fs";
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = NodeFS;
import * as NodeOS from "node:os";
const { tmpdir } = NodeOS;
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
const { fileURLToPath } = NodeURL;
import { _electron } from "playwright-core";
import electron from "electron";
const fixture = fileURLToPath(
  new URL("../../../scripts/fixtures/local-chat-acp.mjs", import.meta.url),
);
const profile = mkdtempSync(NodePath.join(tmpdir(), "lc-acp-"));
const records = NodePath.join(profile, "test-inputs.ndjson");
const names = ["Alpha", "Bravo", "Charlie", "Delta"];
mkdirSync(NodePath.join(profile, "userdata"));
const settings = {
  defaultModelSelection: { instanceId: "test-alpha", model: "fixture-alpha" },
  providerInstances: Object.fromEntries(
    names.map((n) => [
      "test-" + n.toLowerCase(),
      {
        driver: "acpRegistry",
        displayName: n,
        enabled: true,
        config: {
          source: "local",
          commandPath: process.execPath,
          commandArgs: [fixture, n, records],
        },
      },
    ]),
  ),
};
writeFileSync(NodePath.join(profile, "userdata", "settings.json"), JSON.stringify(settings));
const env = { ...process.env, LOCALCHAT_PROFILE: profile };
delete env.ELECTRON_RUN_AS_NODE;
const upstreamHost =
  process.env.LOCALCHAT_BENCH === "1" ? process.env.LOCALCHAT_BENCH_HOST : undefined;
const launch = () =>
  _electron.launch({
    executablePath: process.env.LOCALCHAT_EXE || electron,
    args: process.env.LOCALCHAT_EXE
      ? []
      : [upstreamHost ?? fileURLToPath(new URL("../local-chat.cjs", import.meta.url))],
    env,
  });
const started = Date.now();
let app = await launch();
let page;
try {
  page = await app.firstWindow();
  const edit = () => page.locator('[contenteditable="true"]:visible').last();
  const picker = () => page.locator("[data-chat-provider-model-picker]:visible").last();
  const settled = async (text) => {
    const d = new DatabaseSync(NodePath.join(profile, "userdata", "statev2.sqlite"), {
      readOnly: true,
    });
    try {
      for (let i = 0; i < 150; i++) {
        const r = d
          .prepare(
            "SELECT r.status FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_messages m ON m.message_id=json_extract(r.payload_json,'$.userMessageId') WHERE json_extract(m.payload_json,'$.text')=?",
          )
          .get(text);
        if (r?.status === "completed") return;
        if (r?.status === "failed") throw Error("Fixture turn failed");
        await delay(200);
      }
      throw Error("Fixture turn did not settle");
    } finally {
      d.close();
    }
  };
  const send = async (text, reply) => {
    await edit().fill(text);
    await edit().press("Enter");
    await page.getByText(reply, { exact: true }).last().waitFor({ timeout: 45000 });
    await settled(text);
  };
  if (upstreamHost) {
    const start = page.getByRole("button", { name: "Start", exact: true });
    const scratch = page.getByRole("button", { name: "Start without a project", exact: true });
    await Promise.race([
      start.waitFor({ timeout: 60000 }),
      scratch.waitFor({ timeout: 60000 }),
      edit().waitFor({ timeout: 60000 }),
    ]);
    if (await start.isVisible()) await start.click({ timeout: 25000 });
    await Promise.race([scratch.waitFor({ timeout: 45000 }), edit().waitFor({ timeout: 45000 })]);
    if (await scratch.isVisible()) await scratch.click();
  }
  await edit().waitFor({ timeout: 60000 });
  async function select(n) {
    const search = page.getByPlaceholder("Search models...");
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!(await search.isVisible())) await picker().click();
      try {
        await search.fill("Fixture " + n, { timeout: 3500 });
        await page
          .getByRole("option")
          .filter({ hasText: "Fixture " + n })
          .first()
          .click({ timeout: 4500 });
        await picker()
          .filter({ hasText: "Fixture " + n })
          .waitFor({ timeout: 3500 });
        return;
      } catch (e) {
        if (attempt === 2) throw e;
        await page.keyboard.press("Escape");
      }
    }
  }
  if (!(await picker().innerText()).toLowerCase().includes("alpha")) await select("Alpha");
  if (process.env.LOCALCHAT_BENCH === "1") {
    const { measureTree } = await import("./local-chat-processes.mjs");
    console.log("Fresh launch to editable composer (ms)", Date.now() - started);
    await delay(2500);
    console.log("Idle process tree", JSON.stringify(measureTree(app.process().pid)));
    const n = Number(process.env.LOCALCHAT_BENCH_TURNS || 80);
    for (let i = 0; i < n; i++) {
      const text = "BENCH-FIXTURE-" + String(i).padStart(3, "0");
      await edit().fill(text);
      await edit().press("Enter");
      await settled(text);
    }
    const scroll = await page.evaluate(async () => {
      const el = Array.from(document.querySelectorAll("*"))
        .filter(
          (e) =>
            e.scrollHeight > e.clientHeight + 100 &&
            e.clientHeight > 200 &&
            /(auto|scroll)/.test(getComputedStyle(e).overflowY),
        )
        .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
      if (!el) throw Error("No transcript scroller");
      const range = el.scrollHeight - el.clientHeight,
        gaps = [];
      for (let i = 0; i < 30; i++) {
        const a = performance.now();
        el.scrollTop = range * (1 - i / 29);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        gaps.push(performance.now() - a);
      }
      return { range, p50ms: gaps.sort((a, b) => a - b)[15], p95ms: gaps[28] };
    });
    console.log("Scroll sample", JSON.stringify(scroll));
    const db = new DatabaseSync(NodePath.join(profile, "userdata", "statev2.sqlite"), {
      readOnly: true,
    });
    const q = db.prepare(
      "SELECT count(*) n FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH ?",
    );
    let t = performance.now();
    for (let i = 0; i < 100; i++) assert.ok(q.get('"BENCH-FIXTURE"').n >= n);
    console.log("Local FTS mean ms", (performance.now() - t) / 100, "turns", n);
    db.close();
    await edit().fill("HOLD-FIXTURE");
    await edit().press("Enter");
    await page.getByText("Fixture partial", { exact: true }).last().waitFor({ timeout: 30000 });
    console.log("Active process tree", JSON.stringify(measureTree(app.process().pid)));
    await page.getByRole("button", { name: "Stop generation", exact: true }).last().click();
    console.log("PASS: seeded synthetic long chat.");
  } else {
    const prompts = [
      "The test flower is ORCHID-749.",
      "Change the test flower to VIOLET-802.",
      "Summarize the latest flower.",
      "Report the corrected flower.",
      "Final check for original agent.",
    ];
    await send(prompts[0], "Receipt Alpha: ORCHID-749");
    for (const [i, n] of names.slice(1).entries()) {
      await select(n);
      await send(prompts[i + 1], "Receipt " + n + ": VIOLET-802");
    }
    await select("Alpha");
    await send(prompts[4], "Receipt Alpha: VIOLET-802");
    const log = () => readFileSync(records, "utf8").trim().split("\n").map(JSON.parse);
    const final = log().filter(
      (r) => r.event === "prompt" && r.text.includes("Final check for original agent."),
    );
    assert.equal(final.length, 1);
    const delivered = log().filter((r) => r.event === "prompt");
    assert.equal(delivered.length, 5);
    for (const [i, turn] of delivered.entries()) {
      for (const prompt of prompts.slice(0, i + 1))
        assert.equal(
          turn.text.split(prompt).length - 1,
          1,
          "Duplicate or missing prompt on " + turn.label + ": " + prompt,
        );
    }
    assert.equal(
      new Set(delivered.map((r) => r.sessionId)).size,
      5,
      "A cold connection without loadSession must get a new native session",
    );
    // Check the real wire request, not just a provenance row or renderer label.
    const api = (a) =>
      page.evaluate(async (payload) => {
        const r = await fetch("/api/localchat/library", {
          method: "POST",
          headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!r.ok)
          throw Error(
            "Library " +
              payload.action +
              " returned " +
              r.status +
              ": " +
              (await r.text()).slice(0, 180),
          );
        return r.json();
      }, a);
    await api({ action: "add", text: "Preference: EMERALD-071.", mode: "memory" });
    await send("Check my preferences.", "Receipt Alpha: VIOLET-802");
    assert.ok(log().at(-1).text.includes("EMERALD-071"), "personal memory must reach ACP");
    const url = page.url();
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.locator('[contenteditable="true"]:visible').last().waitFor({ timeout: 60000 });
    await page.goto(url);
    await page
      .getByText("Final check for original agent.", { exact: true })
      .last()
      .waitFor({ timeout: 30000 });
    const threadId = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
    const exportData = await api({ action: "transcript", id: threadId });
    assert.ok(
      exportData.messages.some(
        (m) => m.role === "assistant" && m.instance === "test-bravo" && m.model === "fixture-bravo",
      ),
    );
    const answer = exportData.messages.find((m) => m.role === "assistant");
    await api({ action: "saveAnswer", id: answer.id, scope: exportData.project });
    const snap = await api({ action: "list" });
    assert.ok(snap.entries.some((e) => e.kind === "source" && e.origin_message === answer.id));
    // Use the draft's real mode control, then inspect what reached the ACP agent and the search index.
    const checkDb = (q, args = []) => {
      const d = new DatabaseSync(NodePath.join(profile, "userdata", "statev2.sqlite"), {
        readOnly: true,
      });
      try {
        return d.prepare(q).all(...args);
      } finally {
        d.close();
      }
    };
    const newChat = async (mode) => {
      await page.getByRole("button", { name: "New chat", exact: true }).last().click();
      const field = page.getByRole("combobox", { name: "Chat mode" });
      await field.selectOption(mode, { timeout: 20000 });
      await page.waitForFunction((v) => {
        const e = document.querySelector('select[aria-label="Chat mode"]');
        return e?.value === v && !e.disabled;
      }, mode);
      await select("Alpha");
    };
    const wireSend = async (text) => {
      await edit().fill(text);
      await edit().press("Enter");
      await settled(text);
      const request = log()
        .filter((row) => row.event === "prompt")
        .at(-1);
      assert.ok(request?.text.includes(text));
      return request;
    };
    // Exercise both accessible move and drag/drop controls; the canonical chat/project stay put.
    await page.getByRole("button", { name: "Memory & library" }).click();
    const folders = page.getByRole("dialog", { name: "Memory and library" });
    await folders.getByRole("button", { name: "Folders", exact: true }).click();
    const field = (label) => folders.getByLabel(label, { exact: true });
    await field("Name").fill("QA notebooks");
    await folders.getByRole("button", { name: "Save folder" }).click();
    await field("Parent").selectOption({ label: "QA notebooks" });
    await field("Name").fill("Nested QA");
    await folders.getByRole("button", { name: "Save folder" }).click();
    const childOption = field("Folder").locator("option").filter({ hasText: "Nested QA" });
    await childOption.waitFor({ state: "attached" });
    const childId = await childOption.getAttribute("value");
    await field("Folder").selectOption(childId);
    await field("Chat").selectOption(threadId);
    const move = folders.getByRole("button", { name: /Move to .*Nested QA/ });
    await move.focus();
    await page.keyboard.press("Enter");
    const nested = folders
      .locator("article")
      .filter({ has: page.locator("strong").filter({ hasText: "Nested QA" }) });
    const chatButton = nested.getByRole("button").first();
    await chatButton.waitFor();
    const parentArticle = folders
      .locator("article")
      .filter({ has: page.getByText("QA notebooks", { exact: true }).and(page.locator("strong")) });
    await chatButton.dragTo(parentArticle);
    await parentArticle.getByRole("button").first().waitFor();
    assert.equal(
      (await api({ action: "folderIndex" })).members.find((r) => r.thread_id === threadId).folder,
      (await api({ action: "folderIndex" })).folders.find((f) => f.title === "QA notebooks").id,
    );
    assert.equal((await api({ action: "transcript", id: threadId })).project, exportData.project);
    await page.keyboard.press("Escape");
    await folders.waitFor({ state: "hidden" });
    await newChat("regular");
    await wireSend("Remember that quiz batches use QUARTZ-128.");
    await newChat("regular");
    await select("Bravo");
    const firstRecall = await wireSend("What do you remember about me?");
    assert.ok(firstRecall.text.includes("QUARTZ-128"));
    const readerUrl = page.url();
    await newChat("regular");
    await select("Charlie");
    await wireSend("Correct that to quiz batches use OPAL-396.");
    await page.goto(readerUrl);
    await edit().waitFor({ timeout: 20000 });
    const corrected = await wireSend("Review my adjusted quiz preference.");
    assert.ok(corrected.text.includes("OPAL-396") && !corrected.text.includes("QUARTZ-128"));
    assert.notEqual(firstRecall.sessionId, corrected.sessionId);
    await newChat("regular");
    await select("Delta");
    await wireSend("Forget OPAL-396");
    await page.goto(readerUrl);
    await edit().waitFor({ timeout: 20000 });
    const forgotten = await wireSend("Review my remaining quiz preferences.");
    assert.ok(!forgotten.text.includes("OPAL-396") && !forgotten.text.includes("QUARTZ-128"));
    assert.notEqual(corrected.sessionId, forgotten.sessionId);
    await newChat("regular");
    const freshRecall = await wireSend("Review preferences on a fresh connection.");
    assert.ok(!freshRecall.text.includes("OPAL-396") && !freshRecall.text.includes("QUARTZ-128"));
    await newChat("regular");
    await wireSend("My favorite constellation is SABLE-618.");
    await api({ action: "preferences", mode: "history", flag: true });
    await newChat("regular");
    await select("Bravo");
    const rememberedHistory = await wireSend("What constellation do I like?");
    assert.ok(rememberedHistory.text.includes("SABLE-618"));
    await api({ action: "preferences", mode: "history", flag: false });
    const blockedHistory = await wireSend("Check my constellation preference again.");
    assert.ok(!blockedHistory.text.includes("SABLE-618"));
    assert.ok(blockedHistory.text.includes("EMERALD-071"));
    console.log(
      "PASS: remembered preference, cross-provider correction and forget on fresh/resumed sessions; history toggle independent of saved memory.",
    );
    await api({
      action: "add",
      scope: exportData.project,
      mode: "source",
      text: "CITRINE-311 is the workbook title.",
    });
    await page.goto(url);
    await edit().waitFor({ timeout: 20000 });
    const sourced = await wireSend("Look up the workbook title.");
    assert.ok(sourced.text.includes("CITRINE-311"));
    const inspectedState = await api({ action: "list" });
    const sourceId = inspectedState.entries.find((e) => e.body.includes("CITRINE-311")).id;
    const usedRun = inspectedState.used.find(
      (r) => r.thread_id === threadId && JSON.parse(r.sources).some((ref) => ref.id === sourceId),
    ).run_id;
    assert.ok(
      (await api({ action: "reference", thread: usedRun, id: sourceId })).body.includes(
        "CITRINE-311",
      ),
    );
    await api({ action: "remove", id: sourceId });
    await assert.rejects(api({ action: "reference", thread: usedRun, id: sourceId }), /404/);
    const revoked = await wireSend("Look up the workbook title after removal.");
    assert.ok(!revoked.text.includes("CITRINE-311"));
    console.log(
      "PASS: source inspection works before removal; revoked citations and native requests cannot retrieve removed material.",
    );
    for (const mode of ["plain", "personalized"]) {
      await newChat(mode);
      const text = "Remember that TMP-COPPER-" + mode;
      await edit().fill(text);
      await edit().press("Enter");
      await settled(text);
      const req = log()
        .filter((r) => r.event === "prompt")
        .at(-1);
      assert.equal(req.text.includes("EMERALD-071"), mode === "personalized");
      const s = await api({ action: "list" });
      assert.ok(!s.entries.some((e) => e.body.includes("TMP-COPPER")));
      assert.equal(
        checkDb(
          "SELECT count(*) n FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH ?",
          ['"TMP-COPPER"'],
        )[0].n,
        mode === "plain" ? 0 : 1,
      );
      const id = s.temporary[0].thread_id;
      if (mode === "plain") {
        await api({ action: "temporary", id, mode: "regular" });
        assert.equal((await api({ action: "transcript", id })).messages[0].text, text);
      } else {
        await api({ action: "discardTemporary", id });
        assert.equal(
          checkDb("SELECT count(*) n FROM orchestration_v2_projection_messages WHERE thread_id=?", [
            id,
          ])[0].n,
          0,
        );
      }
    }
    const statusOf = (text) =>
      checkDb(
        "SELECT r.status FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_messages m ON m.message_id=json_extract(r.payload_json,'$.userMessageId') WHERE json_extract(m.payload_json,'$.text')=?",
        [text],
      )[0]?.status;
    async function waitStatus(text, statuses) {
      for (let i = 0; i < 150; i++) {
        if (statuses.includes(statusOf(text))) return;
        await delay(150);
      }
      throw Error("Unexpected fixture status: " + statusOf(text) + " for " + text);
    }
    await newChat("plain");
    await edit().fill("HOLD-FIXTURE");
    await edit().press("Enter");
    await page.getByText("Fixture partial", { exact: true }).last().waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "Stop generation", exact: true }).last().click();
    await waitStatus("HOLD-FIXTURE", ["interrupted", "cancelled", "completed"]);
    assert.ok(
      checkDb(
        "SELECT 1 FROM orchestration_v2_projection_messages WHERE json_extract(payload_json,'$.text') LIKE '%Fixture partial%'",
      ).length,
    );
    await newChat("plain");
    await edit().fill("DISCONNECT-FIXTURE");
    await edit().press("Enter");
    await waitStatus("DISCONNECT-FIXTURE", ["failed", "interrupted", "cancelled"]);
    assert.ok(
      checkDb(
        "SELECT 1 FROM orchestration_v2_projection_messages WHERE json_extract(payload_json,'$.text') LIKE '%Partial before disconnect%'",
      ).length,
    );
    assert.equal(
      log().filter((r) => r.event === "prompt" && r.text.endsWith("DISCONNECT-FIXTURE")).length,
      1,
    );
    await newChat("plain");
    const before = log().filter((r) => r.event === "prompt").length;
    await edit().fill("FAIL-QUOTA");
    await edit().press("Enter");
    await waitStatus("FAIL-QUOTA", ["failed"]);
    const attempts = log()
      .filter((r) => r.event === "prompt")
      .slice(before);
    assert.ok(attempts.length >= 1 && attempts.every((r) => r.label === "Alpha"));
    await api({ action: "discardTemporary" });
    await api({ action: "createProject", text: "Test notebook" });
    const project = checkDb(
      "SELECT project_id AS id FROM projection_projects WHERE title='Test notebook'",
    )[0];
    assert.ok(project);
    await api({ action: "renameProject", scope: project.id, text: "Renamed notebook" });
    assert.equal(
      checkDb("SELECT title FROM projection_projects WHERE project_id=?", [project.id])[0].title,
      "Renamed notebook",
    );
    await newChat("regular");
    await select("Delta");
    const input = page.locator("input[type=file][multiple]").last();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1MAAAAASUVORK5CYII=",
      "base64",
    );
    await input.setInputFiles({ name: "one-pixel.png", mimeType: "image/png", buffer: png });
    await edit().fill("Inspect attached fixture image.");
    await edit().press("Enter");
    await settled("Inspect attached fixture image.");
    const imageCall = log()
      .filter((r) => r.event === "prompt")
      .at(-1);
    assert.equal(imageCall.images, 1);
    const files = (await api({ action: "files" })).files;
    assert.ok(files.some((f) => f.name === "one-pixel.png"));
    await page.getByRole("button", { name: "Memory & library" }).click();
    const fileDialog = page.getByRole("dialog", { name: "Memory and library" });
    await fileDialog.getByRole("button", { name: "Files", exact: true }).click();
    await fileDialog.getByText("one-pixel.png", { exact: false }).first().waitFor();
    await fileDialog
      .getByRole("button", { name: /attach|reuse/i })
      .first()
      .click();
    await fileDialog.waitFor({ state: "hidden", timeout: 10000 });
    assert.equal((await wireSend("Inspect the reused fixture file.")).images, 1);

    await newChat("plain");
    await input.setInputFiles({ name: "not-readable.png", mimeType: "image/png", buffer: png });
    await edit().fill("Inspect unsupported fixture image.");
    await edit().press("Enter");
    await waitStatus("Inspect unsupported fixture image.", ["failed"]);
    assert.ok(
      !log().some(
        (r) => r.event === "prompt" && r.text.includes("Inspect unsupported fixture image."),
      ),
    );
    await api({ action: "discardTemporary" });
    console.log(
      "PASS: supported ACP receives the image, file library finds it, unsupported ACP gets no request.",
    );
    const second = exportData.messages.find((m) => m.role === "user" && m.text === prompts[1]);
    assert.ok(second);
    const target = crypto.randomUUID(),
      newText = "An alternate flower is SILVER-019.";
    await api({ action: "preferences", mode: "history", flag: true });
    await api({
      action: "variant",
      id: second.id,
      parent: target,
      thread: threadId,
      text: newText,
    });
    await settled(newText);
    const wire = log()
      .filter((r) => r.event === "prompt" && r.text.includes(newText))
      .at(-1);
    assert.ok(wire);
    assert.equal(wire.label, "Bravo");
    assert.ok(wire.text.includes("ORCHID-749"));
    assert.ok(!wire.text.includes("VIOLET-802"));
    assert.ok(!wire.text.includes(prompts[4]));
    const oldPath = await api({ action: "transcript", id: threadId });
    assert.ok(oldPath.messages.some((m) => m.text === prompts[1]));
    assert.ok(oldPath.alternatives.some((a) => a.id === target));
    assert.ok(!oldPath.messages.some((m) => m.text === newText));
    const forkExport = await api({ action: "transcript", id: target });
    assert.equal(forkExport.messages[0].text, prompts[0]);
    assert.equal(forkExport.messages[0].inherited, 1);
    assert.equal(forkExport.messages.filter((m) => m.text === prompts[0]).length, 1);
    assert.ok(forkExport.messages.some((m) => m.text === newText && !m.inherited));
    assert.ok(!forkExport.messages.some((m) => m.text === prompts[1] || m.text === prompts[4]));
    const regen = crypto.randomUUID();
    await api({ action: "variant", id: answer.id, parent: regen, thread: threadId });
    for (let i = 0; i < 150; i++) {
      if (
        checkDb(
          "SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=? AND status='completed'",
          [regen],
        ).length
      )
        break;
      await delay(150);
    }
    assert.ok(
      checkDb(
        "SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=? AND status='completed'",
        [regen],
      ).length,
    );
    console.log(
      "PASS: editing an early turn and regenerating the first reply retain the original; wire excludes sibling-only history.",
    );
    await api({ action: "moveProject", scope: project.id, thread: threadId });
    const scopedExport = await api({ action: "transcript", id: target });
    assert.ok(!scopedExport.messages.some((m) => m.inherited || m.text === prompts[0]));
    assert.ok(scopedExport.messages.some((m) => m.text === newText));
    assert.equal(
      checkDb("SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=?", [
        threadId,
      ])[0].project_id,
      project.id,
    );
    await api({ action: "project", scope: project.id, flag: true, text: "Only use this project." });
    const descendantUrl = new URL(url);
    descendantUrl.pathname = descendantUrl.pathname.replace(/[^/]+$/, target);
    await page.goto(descendantUrl.href);
    await edit().waitFor({ timeout: 20000 });
    const afterMove = await wireSend("Recheck the alternate flower path.");
    assert.ok(!afterMove.text.includes(prompts[0]), "A moved ancestor was sent to a child session");
    await page.goto(url);
    await edit().waitFor({ timeout: 20000 });
    const beforePrivate = log().filter((r) => r.event === "prompt").length;
    await edit().fill("PRIVATE-CANARY-447");
    await edit().press("Enter");
    await waitStatus("PRIVATE-CANARY-447", ["failed"]);
    assert.equal(
      log().filter((r) => r.event === "prompt").length,
      beforePrivate,
      "unverified runtime received a private prompt",
    );
    console.log(
      "PASS: moving the same ID across projects changes the server boundary; prohibited private send emitted no ACP request.",
    );
    console.log(
      "PASS: keyboard/drag folder moves preserve identity; cancelled and disconnected streams retain partial text; disconnect is not resent; quota failure does not switch providers.",
    );
    console.log(
      "PASS: source provenance, attributed export, two temporary modes on wire, FTS exclusion, conversion and discard.",
    );
    console.log(
      "PASS: four named ACP connections, return to original connection, transcript after process restart.",
    );
  }
} catch (e) {
  console.error("Fixture test failed:", e.stack || String(e));
  if (page)
    console.error(
      (
        await page
          .locator("body")
          .innerText({ timeout: 3000 })
          .catch(() => "")
      ).slice(-1800),
    );
  console.error("Synthetic recording:", records);
  process.exitCode = 1;
} finally {
  await app.close();
}
