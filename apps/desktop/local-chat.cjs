// Minimal single-user host. The renderer and server are the same T3 applications as web mode.
const { app, BrowserWindow, dialog, Menu, safeStorage, shell } = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes, createHmac, createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const os = require("node:os");

const { snapshotChat } = require("./vault-transfer.cjs");
const { verify, openVault } = require("./vault.cjs");
const vaultLauncher = process.argv.includes("--open-encrypted-workspace");
const vaultRoot = process.env.LOCALCHAT_VAULT_ROOT;
if (vaultRoot && !vaultLauncher) {
  try {
    const { root } = verify(vaultRoot);
    if (
      path.resolve(process.env.LOCALCHAT_PROFILE || "").toLowerCase() !==
      path.join(root, "LocalChatVault").toLowerCase()
    )
      throw Error("Vault profile mismatch");
  } catch {
    dialog.showErrorBox("Encrypted workspace", "Vault verification failed. No chat was opened.");
    process.exit(1);
  }
}
const profile = path.resolve(
  process.env.LOCALCHAT_PROFILE || path.join(os.homedir(), ".local-chat"),
);
app.setName(vaultRoot ? "Local Chat · Encrypted workspace" : "Local Chat");
if (vaultRoot) {
  for (const [key, dir] of [
    ["temp", "tmp"],
    ["crashDumps", "crash-dumps"],
    ["sessionData", "desktop"],
  ]) {
    const at = path.join(profile, dir);
    fs.mkdirSync(at, { recursive: true });
    app.setPath(key, at);
  }
  app.commandLine.appendSwitch("disable-breakpad");
}

app.setPath("userData", path.join(profile, vaultLauncher ? "vault-launcher" : "desktop"));
app.setAppUserModelId("org.localchat.desktop");
let backend;
let closing = false;
app.on("before-quit", () => {
  closing = true;
  backend?.kill();
});
app.on("window-all-closed", () => app.quit());

// The key that encrypts stored credentials, wrapped by the OS keystore (DPAPI on Windows).
// Without a keystore the server keeps its own key beside the data.
function masterKey() {
  if (!safeStorage.isEncryptionAvailable()) return undefined;
  const file = path.join(profile, "master-key.dpapi");
  if (fs.existsSync(file)) {
    try {
      const key = safeStorage.decryptString(Buffer.from(fs.readFileSync(file, "utf8"), "base64"));
      if (/^[0-9a-f]{64}$/.test(key)) return key;
    } catch {}
    // A profile copied from another account cannot be unwrapped. Keep the old file: secrets
    // sealed with it then show as "Reconnect" instead of being silently replaced.
    fs.renameSync(file, file + ".lost-" + Date.now());
  }
  const key = randomBytes(32).toString("hex");
  const pending = file + ".tmp-" + process.pid;
  fs.writeFileSync(pending, safeStorage.encryptString(key).toString("base64"), { mode: 0o600 });
  fs.renameSync(pending, file);
  return key;
}

function hasPasswordRemoteEnabled(profileDir) {
  if (vaultRoot) return false;
  try {
    const file = path.join(profileDir, "userdata", "localchat-access.json");
    if (!fs.existsSync(file)) return false;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return (
      typeof parsed?.passwordHash === "string" &&
      parsed.passwordHash.startsWith("scrypt$") &&
      parsed.remoteEnabled === true
    );
  } catch {
    return false;
  }
}

function wantsRemoteBind(profileDir) {
  if (!hasPasswordRemoteEnabled(profileDir)) return false;
  if (process.env.LOCALCHAT_BIND_HOST === "0.0.0.0") return true;
  try {
    const file = path.join(profileDir, "remote-bind.json");
    if (!fs.existsSync(file)) return false;
    return JSON.parse(fs.readFileSync(file, "utf8"))?.bindAllInterfaces === true;
  } catch {
    return false;
  }
}

function probePort(desiredPort, bindHost) {
  return new Promise((ok, fail) => {
    const s = net.createServer();
    s.on("error", fail).listen(desiredPort, bindHost, () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
}

async function start() {
  const work = path.join(profile, "work");
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  const bundled = path.join(process.resourcesPath, "server", "apps/server/dist/bin.mjs");
  const entry = fs.existsSync(bundled) ? bundled : path.join(__dirname, "../server/dist/bin.mjs");
  if (!fs.existsSync(entry)) throw Error("Build the local server first (see README).");
  const listenHost = wantsRemoteBind(profile) ? "0.0.0.0" : "127.0.0.1";
  const portFile = path.join(profile, "desktop-port");
  const envPortRaw = Number(process.env.LOCALCHAT_PORT || 0);
  const envPort =
    Number.isInteger(envPortRaw) && envPortRaw >= 1024 && envPortRaw <= 65535 ? envPortRaw : 0;
  const savedRaw = fs.existsSync(portFile) ? Number(fs.readFileSync(portFile, "utf8").trim()) : 0;
  const savedPort =
    Number.isInteger(savedRaw) && savedRaw >= 1024 && savedRaw <= 65535 ? savedRaw : 0;
  const desiredPort = envPort || savedPort || 0;
  let port;
  try {
    port = await probePort(desiredPort, listenHost);
  } catch (err) {
    if (desiredPort !== 0 && envPort === 0 && err?.code === "EADDRINUSE") {
      port = await probePort(0, listenHost);
    } else {
      throw err;
    }
  }
  fs.writeFileSync(portFile, String(port));
  const origin = "http://127.0.0.1:" + port;
  const key = () => randomBytes(32).toString("hex");
  const token = key(),
    secret = key(),
    challenge = key();
  let localChatMasterKey;
  try {
    localChatMasterKey = masterKey();
  } catch {}
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    T3CODE_HOME: profile,
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_LAN: "false",
    LOCALCHAT_DESKTOP: "1",
  };
  for (const k of Object.keys(env))
    if (
      /^(OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|VITE_DEV_SERVER_URL|T3CODE_OTLP_.*|OTEL_EXPORTER_.*)$/.test(
        k,
      )
    )
      delete env[k];
  backend = spawn(process.execPath, [entry, "--bootstrap-fd", "0"], {
    cwd: work,
    env,
    windowsHide: true,
    stdio: ["pipe", "ignore", "pipe"],
  });
  // Do not persist vendor output, pairing credentials, or prompts in desktop logs.
  backend.stderr.resume();
  backend.on("error", () => {
    if (!closing) {
      dialog.showErrorBox("Local Chat", "Could not start the local server.");
      app.quit();
    }
  });
  backend.on("exit", () => {
    if (!closing) {
      dialog.showErrorBox(
        "Local Chat",
        "The local server stopped. Close and reopen Local Chat. No message will be resent automatically.",
      );
      app.quit();
    }
  });
  backend.stdin.on("error", () => {});
  backend.stdin.end(
    JSON.stringify({
      mode: "desktop",
      noBrowser: true,
      host: listenHost,
      port,
      t3Home: profile,
      desktopBootstrapToken: token,
      desktopReadinessSecret: secret,
      // Only on stdin: provider CLIs inherit the server's environment.
      ...(localChatMasterKey ? { localChatMasterKey } : {}),
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
    }) + "\n",
  );
  const proof = createHmac("sha256", secret)
    .update("t3-desktop-readiness:" + challenge)
    .digest("hex");
  const deadline = Date.now() + 90000;
  for (;;) {
    if (backend.exitCode !== null) throw Error("The server exited during startup.");
    const answer = await fetch(
      origin + "/.well-known/t3/desktop-readiness?challenge=" + challenge,
      { signal: AbortSignal.timeout(2000), redirect: "error" },
    )
      .then((r) => r.text())
      .catch(() => "");
    if (answer === proof) break;
    if (Date.now() >= deadline)
      throw Error(
        "The local server did not become ready. Check the profile directory and free disk space.",
      );
    await new Promise((r) => setTimeout(r, 150));
  }
  const win = new BrowserWindow({
    icon: path.join(
      path.dirname(entry),
      "client",
      // oxlint-disable-next-line t3code/no-global-process-runtime -- This native Electron entrypoint chooses the host icon before the Effect server starts.
      process.platform === "win32" ? "favicon.ico" : "icon-512x512.png",
    ),
    title: "Local Chat",
    width: 1210,
    height: 830,
    minWidth: 700,
    minHeight: 480,
    autoHideMenuBar: true,
    backgroundColor: "#212121",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
  });
  const openEncrypted = () => {
    const args = app.isPackaged ? [] : [path.join(__dirname, "local-chat.cjs")];
    const launcher = spawn(process.execPath, [...args, "--open-encrypted-workspace"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    launcher.once("error", () =>
      dialog.showErrorBox(
        "Encrypted workspace",
        "The encrypted workspace launcher could not be started.",
      ),
    );
    launcher.unref();
  };
  let transferring = false;
  const moveCurrentToVault = async () => {
    if (transferring || vaultRoot) return;
    const address = new URL(win.webContents.getURL());
    const match = /^\/[^/]+\/([^/]+)\/?$/.exec(address.pathname);
    if (!match || address.origin !== origin)
      return dialog.showErrorBox("Encrypted workspace", "Open a settled conversation first.");
    const threadId = decodeURIComponent(match[1]);
    const consent = await dialog.showMessageBox(win, {
      type: "question",
      title: "Lock this conversation",
      message: "Transfer this conversation to an encrypted workspace?",
      detail:
        "Copies this path's visible messages, model labels and attachments, not vendor sessions, other branches or saved memories. You can keep the original or delete it after the new copy is verified and the volume has locked. Earlier backups and vendor records cannot be retroactively encrypted.",
      buttons: ["Cancel", "Transfer visible conversation"],
      defaultId: 0,
      cancelId: 0,
    });
    if (consent.response !== 1) return;
    transferring = true;
    let capsule, digest;
    const capture = async () => {
      const transcript = await library({ action: "transcript", id: threadId });
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(path.join(profile, "userdata", "statev2.sqlite"), {
        readOnly: true,
      });
      try {
        return snapshotChat(
          db,
          path.join(profile, "userdata", "attachments"),
          threadId,
          transcript,
        );
      } finally {
        db.close();
      }
    };
    try {
      const result = await openVault(
        { app, dialog },
        {
          prepare: async (target) => {
            capsule = await capture();
            const contents = Buffer.from(
              JSON.stringify({ ...capsule, sourceUpdatedAt: undefined }),
            );
            digest = createHash("sha256").update(contents).digest("hex");
            const incoming = path.join(target, "incoming");
            fs.mkdirSync(incoming, { recursive: true });
            const file = path.join(incoming, digest + ".json");
            if (!fs.existsSync(file)) fs.writeFileSync(file, contents, { flag: "wx" });
            if (createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== digest)
              throw Error("The encrypted copy did not verify. The original was kept.");
            return digest;
          },
          confirmTransfer: (target, id) => {
            const receipt = JSON.parse(
              fs.readFileSync(path.join(target, "receipts", id + ".json"), "utf8"),
            );
            if (
              receipt.digest !== id ||
              receipt.threadId !== threadId ||
              receipt.messages !== capsule.messages.length
            )
              throw Error("No verified import receipt; the original was kept.");
            return receipt;
          },
        },
      );
      if (!result) return;
      const removal = await dialog.showMessageBox(win, {
        type: "question",
        title: "Encrypted copy verified",
        message: "The private copy was verified and the volume locked. Remove this ordinary copy?",
        detail:
          "Deleting removes this path from this app's ordinary history and search. Other branches, separately saved sources/memories, system backups and the original provider's records can still exist. Keep it if you need its original tool history or alternative paths.",
        buttons: ["Keep ordinary copy", "Delete ordinary copy"],
        defaultId: 0,
        cancelId: 0,
      });
      if (removal.response !== 1) return;
      const current = await capture();
      if (
        createHash("sha256")
          .update(JSON.stringify({ ...current, sourceUpdatedAt: undefined }))
          .digest("hex") !== digest
      )
        throw Error("The original changed during the transfer. Both copies were kept.");
      // Authorize only this user-confirmed snapshot. Never put the signing key in renderer JS.
      const seal = createHmac("sha256", secret)
        .update(
          "local-chat:retire-v1\0" +
            [threadId, current.sourceUpdatedAt, digest]
              .map((value) => value.length + ":" + value)
              .join(""),
        )
        .digest("hex");
      await library({
        action: "retireTransferred",
        parent: seal,
        id: threadId,
        scope: current.sourceUpdatedAt,
        text: digest,
      });
      // The regular renderer persisted opportunistic snapshots in IndexedDB. Remove that
      // cache after unloading, not just the React entry; preserve the pairing cookie and
      // localStorage (including other chats' unsent drafts and preferences).
      await win.loadURL("about:blank");
      await win.webContents.session.clearStorageData({
        origin,
        storages: ["indexdb", "cachestorage"],
      });
      await win.webContents.session.clearCache();
      await win.loadURL(origin);
    } catch (error) {
      dialog.showErrorBox(
        "Encrypted workspace",
        "Transfer did not finish. Verify the private copy and volume lock before removing anything. " +
          String(error.message).slice(0, 240),
      );
    } finally {
      transferring = false;
    }
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "File",
        submenu: [
          ...(path.sep === "\\"
            ? [
                vaultRoot
                  ? {
                      label: "Close and lock encrypted workspace",
                      accelerator: "CmdOrCtrl+Shift+L",
                      click: () => win.close(),
                    }
                  : {
                      label: "Open encrypted workspace…",
                      accelerator: "CmdOrCtrl+Shift+L",
                      click: openEncrypted,
                    },
              ]
            : []),
          ...(path.sep === "\\" && !vaultRoot
            ? [{ label: "Lock current conversation…", click: () => void moveCurrentToVault() }]
            : []),
          { role: "close" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (new URL(url).origin !== origin) e.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  // Ask before closing temporary chats. The server repeats discard on startup after a crash.
  let checked = false,
    checking = false;
  // Native requests must survive renderer redirects during pairing/import. Use only the
  // verified loopback origin, never send cookies on redirects, and never log this request.
  const library = async (payload) => {
    const cookies = await win.webContents.session.cookies.get({
      url: origin + "/api/localchat/library",
    });
    const response = await fetch(origin + "/api/localchat/library", {
      method: "POST",
      redirect: "error",
      headers: {
        Origin: origin,
        "X-Local-Chat": "library",
        "Content-Type": "application/json",
        Cookie: cookies.map((c) => c.name + "=" + c.value).join("; "),
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok)
      throw Error(
        (await response.json().catch(() => ({}))).error ||
          "Library unavailable (" + response.status + ").",
      );
    return response.json();
  };
  win.on("close", (event) => {
    if (transferring) {
      event.preventDefault();
      return;
    }
    if (checked || closing) return;
    event.preventDefault();
    if (checking) return;
    checking = true;
    void (async () => {
      const { ids } = await library({ action: "openTemporary" }).catch(() => ({ ids: [] }));
      if (ids.length) {
        const { response } = await dialog.showMessageBox(win, {
          type: "question",
          title: "Temporary conversations",
          message: "Save temporary conversations before closing?",
          detail:
            "Discard removes them from this app. It does not delete external provider records.",
          buttons: ["Keep window open", "Save as regular chats", "Discard and close"],
          defaultId: 0,
          cancelId: 0,
        });
        if (response === 0) return;
        if (response === 1)
          for (const id of ids) await library({ action: "temporary", mode: "regular", id });
        else await library({ action: "discardTemporary" });
      }
      checked = true;
      win.close();
    })()
      .catch(() =>
        dialog.showErrorBox(
          "Local Chat",
          "Could not finish saving or discarding. Your window is still open.",
        ),
      )
      .finally(() => {
        checking = false;
      });
  });
  await win.loadURL(origin + "/pair#token=" + token);
  const importId = process.env.LOCALCHAT_VAULT_IMPORT;
  if (vaultRoot && importId) {
    if (!/^[a-f0-9]{64}$/.test(importId)) throw Error("Unrecognized private transfer.");
    const stopAt = Date.now() + 45000;
    for (;;) {
      try {
        await library({ action: "list" });
        break;
      } catch {
        if (Date.now() >= stopAt)
          throw Error("Private profile did not finish authenticating. Original unchanged.");
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    const receipt = await library({ action: "vaultImport", id: importId });
    if (receipt.digest !== importId) throw Error("Private import did not verify.");
    const receipts = path.join(profile, "receipts");
    fs.mkdirSync(receipts, { recursive: true });
    fs.writeFileSync(path.join(receipts, importId + ".json"), JSON.stringify(receipt), {
      mode: 0o600,
    });
    // Remove the staging copy only after the native projection has verified its own durable rows and files.
    fs.unlinkSync(path.join(profile, "incoming", importId + ".json"));
    await win.loadURL(origin);
    await dialog.showMessageBox(win, {
      type: "info",
      title: "Private chat ready",
      message: "Your conversation is in the Private conversation project.",
      detail:
        "Select the chat in the sidebar. Chats on this volume stay separate from ordinary search. Close this window to request a volume lock.",
    });
  }
}
if (!app.requestSingleInstanceLock()) app.quit();
else if (vaultLauncher) {
  app
    .whenReady()
    .then(() => openVault({ app, dialog }))
    .catch((e) => dialog.showErrorBox("Encrypted workspace", e.message))
    .finally(() => app.quit());
} else {
  app.on("second-instance", () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      w.restore();
      w.focus();
    }
  });
  app
    .whenReady()
    .then(start)
    .catch((err) => {
      dialog.showErrorBox("Local Chat", err.message);
      app.quit();
    });
}
