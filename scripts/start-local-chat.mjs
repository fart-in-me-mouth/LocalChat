import * as NodeModule from "node:module";
const { createRequire } = NodeModule;
import * as NodeChildProcess from "node:child_process";
const { spawn } = NodeChildProcess;
import * as NodePath from "node:path";
const desktop = NodePath.resolve(import.meta.dirname, "../apps/desktop");
const require = createRequire(NodePath.join(desktop, "package.json"));
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const child = spawn(require("electron"), [NodePath.join(desktop, "local-chat.cjs")], {
  env,
  windowsHide: true,
  stdio: "inherit",
});
child.once("error", (e) => {
  console.error(e.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
