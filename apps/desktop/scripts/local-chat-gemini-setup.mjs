// Opt-in smoke: installs the official managed Gemini runtime through the real UI.
// It stops before OAuth; do not automate account selection or copy vendor credentials.
import { _electron } from "playwright-core";
import electron from "electron";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

if (process.env.LOCALCHAT_INSTALL_GEMINI !== "1")
  throw Error("Set LOCALCHAT_INSTALL_GEMINI=1 to allow the vendor runtime download.");
const profile =
  process.env.LOCALCHAT_SETUP_PROFILE ||
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "local-chat-google-"));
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
  const page = await app.firstWindow();
  await page.locator('[contenteditable="true"]:visible').last().waitFor({ timeout: 60000 });
  await page.goto(new URL("/settings/providers?instanceId=antigravity", page.url()).href);
  const install = page.getByRole("button", {
    name: /^(Install Antigravity|Install managed runtime|Retry installation)$/,
  });
  const already = page.getByRole("button", { name: /^(Reinstall|Update) Antigravity$/ });
  if (!(await already.isVisible())) {
    try {
      await install.waitFor({ timeout: 30000 });
    } catch (e) {
      const labels = await page.getByRole("button").allTextContents();
      console.error(
        "Visible setup controls:",
        labels
          .filter((s) =>
            /enable|setup|runtime|connect|install|provider|gemini|antigravity/i.test(s),
          )
          .map((s) => s.trim().slice(0, 95))
          .join(" · "),
      );
      throw e;
    }
    await install.click();
  }
  await already.waitFor({ timeout: 240000 });
  console.log(
    "PASS: Settings → Providers installed the managed Google Antigravity runtime. OAuth and live response are separate checks.",
  );
} finally {
  await app.close();
}
