import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Db from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as LocalChatSecrets from "../localchat/LocalChatSecrets.ts";
import {
  parseCsv,
  validateReadOnlySql,
  verifyDataAnalysisEngine,
} from "../localchat/mcp/toolkits/plugins/handlers.ts";
import { runMigrations } from "./Migrations.ts";
import {
  BUILTIN_PLUGINS,
  addCustomPlugin,
  deleteCustomPlugin,
  getPlugin,
  isPluginEnabled,
  listGrants,
  listPlugins,
  revokeGrant,
  setPluginEnabled,
  updatePluginConfig,
} from "./LocalChatPlugins.ts";

const KEY = "c3".repeat(32);

const testLayer = Layer.mergeAll(
  Db.layer({ filename: ":memory:" }),
  LocalChatSecrets.layerTest(KEY).pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "lc-plugins-test-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);

const suite = it.layer(testLayer);

suite("LocalChatPlugins persistence", (it) => {
  it.effect("exposes the 7 built-in plugins and excludes iCloud, Outlook, and Zoom", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;

      const plugins = yield* listPlugins(sql, secrets);
      const ids = plugins.map((p) => p.id);
      assert.deepStrictEqual(ids, [
        "gmail",
        "google-drive",
        "google-calendar",
        "github",
        "web-search",
        "data-analysis",
        "image-gen",
      ]);

      const combinedText = BUILTIN_PLUGINS.map((p) => `${p.id} ${p.name} ${p.description}`)
        .join(" ")
        .toLowerCase();
      assert.notInclude(combinedText, "icloud");
      assert.notInclude(combinedText, "outlook");
      assert.notInclude(combinedText, "zoom");

      assert.isTrue(yield* isPluginEnabled(sql, "web-search"));
      assert.isTrue(yield* isPluginEnabled(sql, "data-analysis"));
      assert.isFalse(yield* isPluginEnabled(sql, "gmail"));
      assert.isFalse(yield* isPluginEnabled(sql, "image-gen"));

      const webSearch = plugins.find((p) => p.id === "web-search")!;
      assert.strictEqual(webSearch.status, "ready");
      assert.strictEqual(webSearch.config.provider, "builtin");
      assert.isFalse(webSearch.hasSecret);
    }),
  );

  it.effect(
    "toggles plugins and round-trips encrypted secrets without storing plaintext in SQLite",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;

        yield* setPluginEnabled(sql, "web-search", false);
        assert.isFalse(yield* isPluginEnabled(sql, "web-search"));
        yield* setPluginEnabled(sql, "web-search", true);
        assert.isTrue(yield* isPluginEnabled(sql, "web-search"));

        const updated = yield* updatePluginConfig(sql, secrets, "web-search", {
          config: { provider: "tavily" },
          secretValue: "tvly-super-secret-token-123",
        });
        assert.strictEqual(updated.config.provider, "tavily");
        assert.strictEqual(updated.status, "ready");
        assert.isTrue(updated.hasSecret);
        assert.strictEqual(updated.secretStatus, "ok");

        // Verify raw SQLite row stores only secret key name, never the plaintext API key
        const rawRow = (yield* sql<{
          config: string;
          secret: string | null;
        }>`SELECT config, secret FROM lc_plugins WHERE id='web-search'`)[0]!;
        assert.strictEqual(rawRow.secret, "plugin-web-search");
        assert.notInclude(rawRow.config, "tvly-super-secret-token-123");

        // Verify LocalChatSecrets decrypts the exact secret
        const stored = yield* secrets.get("plugin-web-search");
        if (!Option.isSome(stored)) {
          assert.fail("Expected plugin-web-search secret to be present");
        }
        assert.strictEqual(Redacted.value(stored.value), "tvly-super-secret-token-123");

        // Clearing secret removes it and transitions API-key provider to setup
        const cleared = yield* updatePluginConfig(sql, secrets, "web-search", {
          clearSecret: true,
        });
        assert.isFalse(cleared.hasSecret);
        assert.strictEqual(cleared.status, "setup");
        assert.isTrue(Option.isNone(yield* secrets.get("plugin-web-search")));
      }),
  );

  it.effect("manages custom Personal MCP plugins and cascades grant cleanup on delete", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;

      const httpPlugin = yield* addCustomPlugin(sql, secrets, {
        name: "My Linear MCP",
        description: "Team issue tracker",
        transport: "http",
        url: "https://mcp.example.com/linear",
        headersMeta: ["Authorization"],
        secretValue: "lin_api_secret_xyz",
      });
      assert.isTrue(httpPlugin.id.startsWith("mcp-"));
      assert.strictEqual(httpPlugin.kind, "mcp");
      assert.strictEqual(httpPlugin.name, "My Linear MCP");
      assert.strictEqual(httpPlugin.config.transport, "http");
      assert.strictEqual(httpPlugin.config.url, "https://mcp.example.com/linear");
      assert.isTrue(httpPlugin.hasSecret);
      assert.isTrue(httpPlugin.enabled);

      const stdioPlugin = yield* addCustomPlugin(sql, secrets, {
        name: "Local Notes",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@example/notes-mcp"],
        enabled: false,
      });
      assert.strictEqual(stdioPlugin.config.transport, "stdio");
      assert.strictEqual(stdioPlugin.config.command, "npx");
      assert.isFalse(stdioPlugin.enabled);

      // Seed grants for both a builtin and the custom MCP plugin
      yield* sql`INSERT INTO lc_plugin_grants(plugin, tool) VALUES ('gmail', 'lc_gmail_send')`;
      yield* sql`INSERT INTO lc_plugin_grants(plugin, tool) VALUES (${httpPlugin.id}, 'create_issue')`;

      const grantsBefore = yield* listGrants(sql);
      assert.strictEqual(grantsBefore.length, 2);

      // Revoke individual grant
      yield* revokeGrant(sql, "gmail", "lc_gmail_send");
      const grantsAfterRevoke = yield* listGrants(sql);
      assert.strictEqual(grantsAfterRevoke.length, 1);
      assert.strictEqual(grantsAfterRevoke[0]!.plugin, httpPlugin.id);

      // Built-in plugins cannot be deleted
      const builtinDelete = yield* Effect.result(deleteCustomPlugin(sql, secrets, "web-search"));
      assert.strictEqual(builtinDelete._tag, "Failure");

      // Deleting custom MCP removes secret and trigger deletes its remaining grant
      const secretKeyName = httpPlugin.secretName!;
      const deleted = yield* deleteCustomPlugin(sql, secrets, httpPlugin.id);
      assert.isTrue(deleted);
      assert.isTrue(Option.isNone(yield* secrets.get(secretKeyName)));
      assert.strictEqual((yield* listGrants(sql)).length, 0);

      // Deleted plugin is no longer retrievable
      const missing = yield* Effect.result(getPlugin(sql, secrets, httpPlugin.id));
      assert.strictEqual(missing._tag, "Failure");

      // Clean up second custom plugin
      assert.isTrue(yield* deleteCustomPlugin(sql, secrets, stdioPlugin.id));
    }),
  );

  it.effect("verifies Data Analysis CSV parser, read-only SQL guard, and node:sqlite engine", () =>
    Effect.sync(() => {
      const probe = verifyDataAnalysisEngine();
      assert.isTrue(probe.ok, probe.message);

      const csv = 'name,note,amount\r\n"Alice, A.","Line 1\nLine 2 ""quoted""",42\r\nBob,Plain,17';
      const parsed = parseCsv(csv);
      assert.deepStrictEqual(parsed, [
        ["name", "note", "amount"],
        ["Alice, A.", 'Line 1\nLine 2 "quoted"', "42"],
        ["Bob", "Plain", "17"],
      ]);

      assert.isTrue(validateReadOnlySql('SELECT name, SUM(amount) FROM "data" GROUP BY name;').ok);
      assert.isTrue(validateReadOnlySql('WITH cte AS (SELECT * FROM "data") SELECT * FROM cte').ok);
      assert.isFalse(validateReadOnlySql('SELECT 1; DROP TABLE "data"').ok);
      assert.isFalse(validateReadOnlySql("PRAGMA table_info(data)").ok);
      assert.isFalse(validateReadOnlySql("ATTACH DATABASE '/tmp/x.db' AS x").ok);
      assert.isFalse(validateReadOnlySql('DELETE FROM "data"').ok);
      assert.isFalse(validateReadOnlySql('INSERT INTO "data" VALUES (1)').ok);
      assert.isFalse(validateReadOnlySql('UPDATE "data" SET amount = 0').ok);
    }),
  );
});
