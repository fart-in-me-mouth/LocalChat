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
    await page.getByRole("button", { name: "Memory & library" }).click();
    const library = page.getByRole("dialog", { name: "Memory and library" });
    await library.getByLabel("New memory").fill("Smoke test preference: concise answers.");
    await library.getByRole("button", { name: "Save item" }).click();
    await library
      .getByText("Smoke test preference: concise answers.", { exact: true })
      .first()
      .waitFor();
    await library.getByRole("button", { name: "Folders", exact: true }).click();
    await library.getByLabel("Name", { exact: true }).fill("Test folder");
    await library.getByRole("button", { name: "Save folder", exact: true }).click();
    await library.getByText("Test folder", { exact: true }).last().waitFor();
    await library.getByRole("button", { name: "Close library" }).click();
    console.log("Library and folder edits passed.");
    if (process.env.LOCALCHAT_LIVE === "1") {
      await edit.fill("Reply only with the word COBALT. Do not use tools.");
      await edit.press("Enter");
      await page
        .getByText(/^COBALT[.!]?$/i)
        .first()
        .waitFor({ timeout: 120000 });
      console.log("LIVE ChatGPT response received.");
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
