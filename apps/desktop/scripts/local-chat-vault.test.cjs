const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkRoot, isEligible, verify, openVault } = require("../vault.cjs");
test("rejects ordinary folders, system drive and malformed volume requests without touching disk", () => {
  for (const root of [
    process.env.SystemDrive || "C:",
    "../",
    "Z:/somewhere",
    "http://host",
    "\\\\server\\share",
    "Z:;Write-Output 1",
  ])
    assert.throws(() => checkRoot(root));
  assert.throws(() => verify(process.env.SystemDrive || "C:"));
});
test("fails closed for incomplete encryption, auto unlock, unverified or physical drives", () => {
  const good = {
    bus: 15,
    data: true,
    protected: true,
    full: true,
    open: true,
    manual: true,
    uid: "sample",
  };
  assert.equal(isEligible(good), true);
  for (const [k, val] of Object.entries({
    bus: 1,
    data: false,
    protected: false,
    full: false,
    open: false,
    manual: false,
    uid: "",
  }))
    assert.equal(isEligible({ ...good, [k]: val }), false);
  assert.equal(isEligible(null), false);
});

test(
  "cancelling either vault prompt does not open a disk or start another app",
  { skip: require("node:path").sep !== "\\" },
  async () => {
    await openVault({ dialog: { showMessageBox: async () => ({ response: 0 }) } });
    await openVault({
      dialog: {
        showMessageBox: async () => ({ response: 1 }),
        showOpenDialog: async () => ({ canceled: true }),
      },
    });
  },
);

test(
  "trusted encrypted-host lifecycle keeps data under the volume and requests lock even after a failed launch",
  { skip: require("node:path").sep !== "\\" },
  async (t) => {
    const fs = require("node:fs"),
      path = require("node:path"),
      os = require("node:os");
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lc-synthetic-volume-"));
    const dialog = {
      showMessageBox: async () => ({ response: 1 }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [fakeRoot] }),
    };
    const inspect = () => ({ root: fakeRoot, uid: "synthetic-disk" });
    let locks = 0;
    const lock = (root) => {
      assert.equal(root, fakeRoot);
      locks++;
    };
    const launch = async (_app, profile, root, tmp) => {
      assert.equal(root, fakeRoot);
      assert.equal(profile, path.join(root, "LocalChatVault"));
      assert.equal(tmp, path.join(profile, "tmp"));
      assert.equal(fs.readFileSync(path.join(profile, "vault.version"), "utf8"), "1\n");
    };
    await openVault({ app: {}, dialog }, { inspect, launch, lock });
    assert.equal(locks, 1);
    await assert.rejects(
      openVault(
        { app: {}, dialog },
        {
          inspect,
          launch: async () => {
            throw Error("launch failure");
          },
          lock,
        },
      ),
      /launch failure/,
    );
    assert.equal(locks, 2);
    let phases = 0;
    await assert.rejects(
      openVault(
        { app: {}, dialog },
        {
          inspect: () => ({ root: fakeRoot, uid: ++phases === 1 ? "original" : "replacement" }),
          launch,
          lock,
        },
      ),
      /did not confirm/,
    );
    assert.equal(locks, 2);
    // Remove only exact synthetic files/directories made by the test; never follow or delete a user volume.
    t.after(() => {
      const p = path.join(fakeRoot, "LocalChatVault");
      fs.unlinkSync(path.join(p, "vault.version"));
      if (fs.existsSync(path.join(p, "active.lease"))) fs.unlinkSync(path.join(p, "active.lease"));
      fs.rmdirSync(path.join(p, "tmp"));
      fs.rmdirSync(p);
      fs.rmdirSync(fakeRoot);
    });
  },
);
