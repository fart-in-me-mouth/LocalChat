import { _electron } from "playwright-core";
import electron from "electron";
import * as NodeFS from "node:fs";
const { mkdtempSync } = NodeFS;
import * as NodeOS from "node:os";
const { tmpdir } = NodeOS;
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
const { fileURLToPath } = NodeURL;
const profile =
  process.env.LOCALCHAT_SMOKE_PROFILE || mkdtempSync(NodePath.join(tmpdir(), "local-chat-smoke-"));
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const start = Date.now();
const app = await _electron.launch({
  executablePath: process.env.LOCALCHAT_EXE || electron,
  args: process.env.LOCALCHAT_EXE
    ? []
    : [fileURLToPath(new URL("../local-chat.cjs", import.meta.url))],
  env: { ...env, LOCALCHAT_PROFILE: profile },
  timeout: 90000,
});
try {
  const page = await app.firstWindow({ timeout: 90000 });
  console.log("First window ms:", Date.now() - start);
  page.on("pageerror", (e) =>
    console.log("Renderer error:", e.message.replace(/(token=)[^ &]+/g, "$1[redacted]")),
  );
  await page.waitForLoadState("domcontentloaded");
  const edit = page.locator('[contenteditable="true"]:visible').last();
  await edit.waitFor({ timeout: 40000 }).catch(() => {});
  const body = (await page.locator("body").innerText()).slice(0, 1800);
  console.log("Rendered:", body);
  if (process.env.LOCALCHAT_BASELINE !== "1") {
    if (!(await edit.count())) throw Error("Missing chat composer");
    // The sidebar and composer open the library through this window event.
    await page.evaluate(() => window.dispatchEvent(new Event("localchat:library")));
    const library = page.getByRole("dialog", { name: "Library" });
    await library.waitFor();
    await library.getByRole("button", { name: "New project", exact: true }).click();
    await library.getByLabel("Project name", { exact: true }).fill("Test project");
    await library.getByRole("button", { name: "Create project", exact: true }).click();
    await library.getByRole("button", { name: /^Test project/ }).waitFor();
    await library.getByRole("button", { name: "Close", exact: true }).click();
    console.log("Library project creation passed.");
    // Saved memories live in Settings -> Personalization.
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Personalization", exact: true }).click();
    await page
      .getByLabel("New memory", { exact: true })
      .fill("Smoke test preference: concise answers.");
    await page.getByRole("button", { name: "Add memory", exact: true }).click();
    await page.getByText("Smoke test preference: concise answers.", { exact: true }).waitFor();
    // Leave Settings so the optional live check can use the composer.
    console.log("Personalization memory passed.");
    // Escape only closes Settings once focus has left the memory form, so retry until the page is gone.
    const settingsNav = page.getByRole("button", { name: "Personalization", exact: true });
    for (let attempt = 0; attempt < 4 && (await settingsNav.isVisible()); attempt += 1) {
      await page
        .locator("body")
        .click({ position: { x: 4, y: 4 } })
        .catch(() => {});
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
    }
    if (await settingsNav.isVisible()) throw Error("Settings did not close");
    if (process.env.LOCALCHAT_LIVE === "1") {
      await edit.fill("Reply only with the word COBALT. Do not use tools.");
      await edit.press("Enter");
      await page
        .getByText(/^COBALT[.!]?$/i)
        .first()
        .waitFor({ timeout: 120000 });
      console.log("LIVE ChatGPT response received.");
      // The tool result is an HMAC only the server can produce, and the event proves it ran.
      const nonce = Date.now().toString(36);
      const pinged = page.evaluate(async (expected) => {
        const response = await fetch("/api/localchat/events", {
          headers: { "X-Local-Chat": "api" },
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (let text = ""; ;) {
          const { done, value } = await reader.read();
          if (done) return false;
          text += decoder.decode(value, { stream: true });
          if (text.includes('"topic":"ping"') && text.includes(expected)) return true;
        }
      }, nonce);
      await edit.fill(
        `Call the lc_ping tool with nonce ${nonce} and reply with exactly its result.`,
      );
      await edit.press("Enter");
      await page
        .getByText(/pong:[0-9a-f]{12}/)
        .first()
        .waitFor({ timeout: 120000 });
      if (!(await pinged)) throw Error("Missing lc_ping event");
      console.log("LIVE lc_ping tool call passed.");
    }
  }
  console.log(
    "Process working sets KiB:",
    await app.evaluate(({ app }) =>
      app.getAppMetrics().map((p) => ({ type: p.type, kib: p.memory.workingSetSize })),
    ),
  );
} finally {
  await app.close();
}
