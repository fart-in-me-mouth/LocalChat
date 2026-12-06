// Dev helper: launch Local Chat on an isolated profile and save screenshots.
// usage: node apps/desktop/scripts/local-chat-screenshot.mjs <outDir> [stepsModule]
// LOCALCHAT_EXE points it at a packaged Local Chat.exe instead of the dev build.
import { _electron } from "playwright-core";
import electron from "electron";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
const outDir = NodePath.resolve(process.argv[2] || "screenshots");
NodeFS.mkdirSync(outDir, { recursive: true });
const profile =
  process.env.LOCALCHAT_SMOKE_PROFILE ||
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "local-chat-shot-"));
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const app = await _electron.launch({
  executablePath: process.env.LOCALCHAT_EXE || electron,
  args: process.env.LOCALCHAT_EXE
    ? []
    : [NodeURL.fileURLToPath(new URL("../local-chat.cjs", import.meta.url))],
  env: { ...env, LOCALCHAT_PROFILE: profile },
  timeout: 90000,
});
try {
  const page = await app.firstWindow({ timeout: 90000 });
  page.on("pageerror", (e) => console.log("Renderer error:", e.message));
  // Resize the real window. Playwright's setViewportSize would pin the page to a fixed
  // emulated viewport, so the window would stop following manual resizes.
  const browserWindow = await app.browserWindow(page);
  const resize = (width, height) =>
    browserWindow.evaluate(
      (win, size) => {
        if (win.isMaximized()) win.unmaximize();
        if (win.isFullScreen()) win.setFullScreen(false);
        win.setContentSize(size[0], size[1]);
      },
      [width, height],
    );
  await resize(1440, 900);
  await page.waitForLoadState("domcontentloaded");
  await page
    .locator('[contenteditable="true"]:visible')
    .last()
    .waitFor({ timeout: 40000 })
    .catch(() => {});
  await page.waitForTimeout(1500);
  const shot = async (name) => {
    const file = NodePath.join(outDir, `${name}.png`);
    await page.screenshot({ path: file });
    console.log("Saved", file);
  };
  await shot("01-home");
  if (process.argv[3]) {
    const steps = await import(NodeURL.pathToFileURL(NodePath.resolve(process.argv[3])).href);
    await steps.default({ page, shot, app, browserWindow, resize });
  }
} finally {
  await app.close();
}
