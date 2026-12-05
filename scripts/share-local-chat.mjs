// Source distribution from a committed tree, never from the working directory or the user's profile.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
const { execFileSync } = NodeChildProcess;
import * as NodeCrypto from "node:crypto";
const { createHash } = NodeCrypto;
const cwd = NodePath.resolve(import.meta.dirname, "..");
const rev = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
  cwd,
  encoding: "utf8",
}).trim();
if (!/^[0-9a-f]{12}$/.test(rev)) throw Error("No committed source revision.");
if (
  execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
    cwd,
    encoding: "utf8",
  }).trim()
)
  throw Error(
    "Commit your intended source changes first. This exporter will not include uncommitted files.",
  );
const dir = NodePath.join(cwd, "release");
NodeFS.mkdirSync(dir, { recursive: true });
const out = NodePath.join(dir, "LocalChat-source-" + rev + ".zip");
execFileSync("git", ["archive", "--format=zip", "--prefix=LocalChat/", "-o", out, "HEAD"], {
  cwd,
  stdio: "inherit",
});
const hash = createHash("sha256");
for await (const chunk of NodeFS.createReadStream(out)) hash.update(chunk);
NodeFS.writeFileSync(out + ".sha256", hash.digest("hex") + "  " + NodePath.basename(out) + "\n");
console.log("Source only:", out);
