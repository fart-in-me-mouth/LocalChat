// Optional Windows volume-backed workspace. No password or recovery key passes through this app.
// Validation is read-only; the only requested disk operation is a non-forcing lock after close.
const { execFileSync, spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const message =
  "Choose the root of a dedicated, manually unlocked, fully BitLocker-encrypted VHD/VHDX data volume. The system drive, ordinary folders, auto-unlocked disks and unverified volumes are not allowed.";
function isEligible(v) {
  return (
    !!v &&
    v.bus === 15 &&
    v.data === true &&
    v.protected === true &&
    v.full === true &&
    v.open === true &&
    v.manual === true &&
    typeof v.uid === "string" &&
    v.uid.length > 0
  );
}
function checkRoot(input) {
  if (
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Only the host OS can verify Windows volume encryption.
    process.platform !== "win32" ||
    !/^([a-z]):[\\/]?$/i.test(input) ||
    input.slice(0, 2).toUpperCase() === (process.env.SystemDrive || "C:").toUpperCase()
  )
    throw Error(message);
  return input.slice(0, 2).toUpperCase() + "\\";
}
function power(drive, operation) {
  const exe = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return execFileSync(
    exe,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'; $d=$env:LOCALCHAT_CHECK_DRIVE; " + operation,
    ],
    {
      windowsHide: true,
      encoding: "utf8",
      timeout: 20000,
      env: { ...process.env, LOCALCHAT_CHECK_DRIVE: drive.slice(0, 2) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}
function verify(input) {
  const root = checkRoot(input);
  let v;
  try {
    v = JSON.parse(
      power(
        root,
        `$p=Get-Partition -DriveLetter $d[0];$disk=$p|Get-Disk;$b=Get-BitLockerVolume -MountPoint $d;[pscustomobject]@{bus=[int]$disk.BusType;uid=[string]$disk.UniqueId;data=([string]$b.VolumeType -eq 'Data');protected=([string]$b.ProtectionStatus -eq 'On');full=([string]$b.VolumeStatus -eq 'FullyEncrypted' -and $b.EncryptionPercentage -eq 100);open=([string]$b.LockStatus -eq 'Unlocked');manual=($b.AutoUnlockEnabled -eq $false)}|ConvertTo-Json -Compress`,
      ),
    );
  } catch {
    throw Error(message);
  }
  if (!isEligible(v)) throw Error(message);
  return { root, uid: v.uid };
}
// The trusted host supplies these callbacks. They are not renderer IPC or environment overrides.
function startVaultChild(app, profile, root, tmp, transferDigest) {
  const home = path.join(profile, "home");
  const dirs = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CLAUDE_CODE_TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    TMPDIR: tmp,
  };
  for (const dir of new Set(Object.values(dirs))) fs.mkdirSync(dir, { recursive: true });
  const args = app.isPackaged ? [] : [path.join(__dirname, "local-chat.cjs")];
  const child = spawn(process.execPath, args, {
    env: {
      ...process.env,
      ...dirs,
      LOCALCHAT_VAULT_IMPORT: transferDigest || "",
      LOCALCHAT_VAULT_ROOT: root,
      LOCALCHAT_PROFILE: profile,
    },
    cwd: tmp,
    stdio: "ignore",
    windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(Error("Encrypted workspace closed unexpectedly.")),
    );
  });
}
function lockVolume(root) {
  power(
    root,
    "$null=Lock-BitLocker -MountPoint $d -Confirm:$false;if([string](Get-BitLockerVolume -MountPoint $d).LockStatus -ne 'Locked'){throw 'not locked'}",
  );
}
function validateTree(profile) {
  const pending = [profile];
  while (pending.length) {
    const dir = pending.pop();
    if (fs.realpathSync.native(dir).toLowerCase() !== dir.toLowerCase())
      throw Error("A redirected vault directory is not supported.");
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error("A linked vault entry is not supported.");
      if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
    }
  }
}
async function openVault(
  { app, dialog },
  { inspect = verify, launch = startVaultChild, lock = lockVolume, prepare, confirmTransfer } = {},
) {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Only the host OS can verify Windows volume encryption.
  if (process.platform !== "win32")
    throw Error("This encrypted-volume launcher is available only on Windows.");
  const confirm = await dialog.showMessageBox({
    type: "question",
    title: "Encrypted workspace",
    message: "Open a dedicated encrypted chat volume?",
    detail: prepare
      ? "Choose your already-unlocked, dedicated BitLocker VHDX. The selected conversation will be imported and verified there before you are asked whether to remove the ordinary copy."
      : "First mount and unlock your dedicated BitLocker VHDX in Windows. Local Chat will use a separate profile there and request a non-forced volume lock after you quit it. No ordinary chats will be copied. Do not select a shared data volume.",
    buttons: ["Cancel", "Choose unlocked volume"],
    defaultId: 0,
    cancelId: 0,
  });
  if (confirm.response !== 1) return;
  const pick = await dialog.showOpenDialog({
    title: "Select the root of your dedicated encrypted virtual disk",
    properties: ["openDirectory"],
  });
  if (pick.canceled) return;
  const { root, uid } = inspect(pick.filePaths[0]);
  const profile = path.join(root, "LocalChatVault");
  const others = fs
    .readdirSync(root)
    .filter(
      (s) =>
        !["system volume information", "$recycle.bin", "localchatvault"].includes(s.toLowerCase()),
    );
  if (others.length) throw Error("This disk is not dedicated to Local Chat. Nothing was changed.");
  fs.mkdirSync(profile, { recursive: true });
  const marker = path.join(profile, "vault.version");
  if (fs.readdirSync(profile).length && !fs.existsSync(marker))
    throw Error("Existing folder is not a Local Chat vault; nothing was opened.");
  validateTree(profile);
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") !== "1\n")
    throw Error("Vault marker is not recognized. Nothing was changed.");
  fs.writeFileSync(marker, "1\n");
  const tmp = path.join(profile, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const lease = path.join(profile, "active.lease");
  try {
    fs.writeFileSync(lease, "active\n", { flag: "wx" });
  } catch {
    throw Error(
      "Another vault session may be open. If Windows previously crashed, first close all vault sessions and verify the volume is safe before removing LocalChatVault/active.lease.",
    );
  }
  let launchError, transferResult;
  try {
    const digest = prepare ? await prepare(profile) : undefined;
    await launch(app, profile, root, tmp, digest);
    if (confirmTransfer && digest) transferResult = await confirmTransfer(profile, digest);
  } catch (error) {
    launchError = error;
  }
  try {
    if (inspect(root).uid !== uid) throw Error();
    fs.unlinkSync(lease);
    lock(root);
  } catch {
    throw Error(
      "Windows did not confirm a lock. Close any other programs using the vault and lock or detach its VHDX in Windows. Do not leave the volume mounted unattended.",
    );
  }
  if (launchError) throw launchError;
  return transferResult;
}
module.exports = { checkRoot, isEligible, verify, openVault };
