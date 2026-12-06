// Package the already built local server with the installed Electron runtime. No account data is an input.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
const { createHash } = NodeCrypto;
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
const { createRequire } = NodeModule;
import * as NodeChildProcess from "node:child_process";
const { execFileSync } = NodeChildProcess;
import { selectCliRuntimeExternalDependencies } from "./lib/cli-external-packages.ts";
// oxlint-disable-next-line t3code/no-global-process-runtime -- Package only native dependencies for this host.
const hostPlatform = NodeOS.platform();
// oxlint-disable-next-line t3code/no-global-process-runtime -- Do not stage native modules built for another architecture.
const hostArch = NodeOS.arch();
const root = NodePath.resolve(import.meta.dirname, "..");
const fromRoot = (p) => NodePath.join(root, p);
const manifest = (p) => JSON.parse(NodeFS.readFileSync(p, "utf8"));
const release = fromRoot("release");
NodeFS.mkdirSync(release, { recursive: true });
// oxlint-disable-next-line t3code/no-global-process-runtime -- This distribution builder selects native files for the actual host OS and architecture.
if (process.platform !== "win32")
  throw Error(
    "This portable packager targets Windows. Use chat:start from source on other systems.",
  );
// oxlint-disable-next-line t3code/no-global-process-runtime -- This distribution builder selects native files for the actual host OS and architecture.
const output = NodeFS.mkdtempSync(NodePath.join(release, "LocalChat-" + process.arch + "-"));
const dest = (...args) => NodePath.join(output, ...args);
const serverDir = fromRoot("apps/server"),
  desktopDir = fromRoot("apps/desktop");
const resolveDir = (pkg, owner) => {
  const r = createRequire(NodePath.join(owner, "package.json"));
  for (const dir of r.resolve.paths(pkg) || []) {
    const candidate = NodePath.join(dir, pkg);
    if (NodeFS.existsSync(NodePath.join(candidate, "package.json")))
      return NodeFS.realpathSync(candidate);
  }
};
function copy(src, to, filter) {
  NodeFS.cpSync(src, to, { recursive: true, dereference: true, filter });
}
const electron = resolveDir("electron", desktopDir);
copy(NodePath.join(electron, "dist"), output);
NodeFS.renameSync(dest("electron.exe"), dest("Local Chat.exe"));
const app = dest("resources", "app");
NodeFS.mkdirSync(app, { recursive: true });
NodeFS.copyFileSync(NodePath.join(desktopDir, "local-chat.cjs"), NodePath.join(app, "main.cjs"));
NodeFS.copyFileSync(NodePath.join(desktopDir, "vault.cjs"), NodePath.join(app, "vault.cjs"));
NodeFS.copyFileSync(
  NodePath.join(desktopDir, "vault-transfer.cjs"),
  NodePath.join(app, "vault-transfer.cjs"),
);
NodeFS.writeFileSync(
  dest("Open encrypted workspace.cmd"),
  '@echo off\r\nstart "" "%~dp0Local Chat.exe" --open-encrypted-workspace\r\n',
);
NodeFS.writeFileSync(
  NodePath.join(app, "package.json"),
  JSON.stringify({
    name: "local-chat-desktop",
    productName: "Local Chat",
    version: "0.1.0",
    main: "main.cjs",
  }),
);
const stage = dest("resources", "server"),
  nm = NodePath.join(stage, "node_modules");
NodeFS.mkdirSync(nm, { recursive: true });
copy(
  NodePath.join(serverDir, "dist"),
  NodePath.join(stage, "apps/server/dist"),
  (p) => !p.endsWith(".map"),
);
NodeFS.copyFileSync(
  NodePath.join(serverDir, "package.json"),
  NodePath.join(stage, "apps/server/package.json"),
);
const assigned = new Map();
function stageDep(name, owner, nested = nm, optional = false) {
  const src = resolveDir(name, owner);
  if (!src) {
    if (optional) return;
    throw Error("Missing runtime dependency: " + name);
  }
  const pkg = manifest(NodePath.join(src, "package.json"));
  if ((pkg.os && !pkg.os.includes(hostPlatform)) || (pkg.cpu && !pkg.cpu.includes(hostArch)))
    return;
  let to = NodePath.join(nm, name);
  if (assigned.has(to) && assigned.get(to) !== src) to = NodePath.join(nested, name);
  if (assigned.get(to) === src) return;
  assigned.set(to, src);
  copy(src, to, (p) => {
    const rel = NodePath.relative(src, p);
    return !rel.split(NodePath.sep).includes("node_modules") && !rel.endsWith(".map");
  });
  for (const dep of Object.keys(pkg.dependencies || {}))
    stageDep(dep, src, NodePath.join(to, "node_modules"), !!pkg.optionalDependencies?.[dep]);
  for (const dep of Object.keys(pkg.optionalDependencies || {}))
    stageDep(dep, src, NodePath.join(to, "node_modules"), true);
}
const roots = selectCliRuntimeExternalDependencies(
  manifest(NodePath.join(serverDir, "package.json")).dependencies,
);
for (const name of Object.keys(roots)) stageDep(name, serverDir);
// Also stage native runtime addons the server imports through transitive packages.
for (const name of ["@napi-rs/keyring", "bufferutil", "utf-8-validate"])
  stageDep(name, name.startsWith("@") ? desktopDir : serverDir, nm, true);
copy(fromRoot("third-party-licenses"), dest("third-party-licenses"));
for (const name of ["LICENSE", "TRADEMARK.md", "README.md"])
  NodeFS.copyFileSync(fromRoot(name), dest(name === "LICENSE" ? "LICENSE-T3.txt" : name));
NodeFS.mkdirSync(dest("docs"), { recursive: true });
NodeFS.copyFileSync(
  fromRoot("docs/local-chat-verification.md"),
  dest("docs", "local-chat-verification.md"),
);
console.log("Portable executable:", dest("Local Chat.exe"));
if (!process.argv.includes("--no-zip")) {
  const zip = output + ".zip";
  // Git Bash puts GNU tar first on PATH; it reads "C:" as a remote host. Windows' own bsdtar writes ZIPs.
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  execFileSync(
    NodePath.join(systemRoot, "System32", "tar.exe"),
    ["-a", "-cf", zip, "-C", NodePath.dirname(output), NodePath.basename(output)],
    {
      stdio: "inherit",
    },
  );
  const hash = createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(zip)) hash.update(chunk);
  NodeFS.writeFileSync(zip + ".sha256", hash.digest("hex") + "  " + NodePath.basename(zip) + "\n");
  console.log("Share this ZIP:", zip);
}
