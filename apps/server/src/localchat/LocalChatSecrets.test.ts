import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as LocalChatSecrets from "./LocalChatSecrets.ts";

const KEY_A = "a1".repeat(32);
const KEY_B = "b2".repeat(32);

const storeLayer = ServerSecretStore.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "lc-secrets-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const withKey = <A, E>(
  key: string | undefined,
  use: (secrets: LocalChatSecrets.LocalChatSecrets["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    return yield* use(yield* LocalChatSecrets.LocalChatSecrets);
  }).pipe(
    Effect.provide(key === undefined ? LocalChatSecrets.layer : LocalChatSecrets.layerTest(key)),
  );
const recordPath = (name: string) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return (yield* Path.Path).join(config.secretsDir, `lc-secret-${name}.bin`);
  });
const reveal = (value: Option.Option<Redacted.Redacted<string>>) =>
  Option.getOrUndefined(Option.map(value, Redacted.value));

const suite = it.layer(storeLayer);
suite("LocalChatSecrets", (it) => {
  it.effect("round-trips a secret and never stores it in the clear", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* withKey(KEY_A, (secrets) =>
        Effect.gen(function* () {
          assert.strictEqual(secrets.protection, "os-keystore");
          assert.strictEqual(yield* secrets.status("google"), "missing");
          assert.isTrue(Option.isNone(yield* secrets.get("google")));
          yield* secrets.set("google", Redacted.make("refresh-token-ÿ-✓"));
          assert.strictEqual(yield* secrets.status("google"), "ok");
          assert.strictEqual(reveal(yield* secrets.get("google")), "refresh-token-ÿ-✓");
        }),
      );
      const bytes = Buffer.from(yield* fs.readFile(yield* recordPath("google")));
      assert.strictEqual(bytes[0], 1);
      assert.isFalse(bytes.includes(Buffer.from("refresh-token")));
      // A second process with the same key reads it back.
      assert.strictEqual(
        reveal(yield* withKey(KEY_A, (secrets) => secrets.get("google"))),
        "refresh-token-ÿ-✓",
      );
      yield* withKey(KEY_A, (secrets) => secrets.remove("google"));
      assert.strictEqual(yield* withKey(KEY_A, (secrets) => secrets.status("google")), "missing");
    }),
  );

  it.effect("reports key-mismatch for another key without failing", () =>
    Effect.gen(function* () {
      yield* withKey(KEY_A, (secrets) => secrets.set("tavily", Redacted.make("tvly-1")));
      yield* withKey(KEY_B, (secrets) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* secrets.status("tavily"), "key-mismatch");
          assert.isTrue(Option.isNone(yield* secrets.get("tavily")));
          // Reconnecting under the new key replaces the record.
          yield* secrets.set("tavily", Redacted.make("tvly-2"));
          assert.strictEqual(reveal(yield* secrets.get("tavily")), "tvly-2");
        }),
      );
      assert.strictEqual(
        yield* withKey(KEY_A, (secrets) => secrets.status("tavily")),
        "key-mismatch",
      );
    }),
  );

  it.effect("rejects a flipped byte and a record moved to another name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* withKey(KEY_A, (secrets) => secrets.set("brave", Redacted.make("brave-key")));
      const source = yield* recordPath("brave");
      const original = yield* fs.readFile(source);
      // The name is authenticated: the same bytes under another name do not open.
      yield* fs.writeFile(yield* recordPath("exa"), original);
      for (const index of [9, 21, original.length - 1]) {
        const flipped = Uint8Array.from(original);
        flipped[index] = flipped[index]! ^ 0x01;
        yield* fs.writeFile(source, flipped);
        yield* withKey(KEY_A, (secrets) =>
          Effect.gen(function* () {
            assert.strictEqual(yield* secrets.status("brave"), "key-mismatch");
            assert.isTrue(Option.isNone(yield* secrets.get("brave")));
          }),
        );
      }
      yield* fs.writeFile(source, original);
      yield* withKey(KEY_A, (secrets) =>
        Effect.gen(function* () {
          assert.strictEqual(reveal(yield* secrets.get("brave")), "brave-key");
          assert.strictEqual(yield* secrets.status("exa"), "key-mismatch");
          assert.isTrue(Option.isNone(yield* secrets.get("exa")));
        }),
      );
    }),
  );

  it.effect("falls back to a key in the secret store when the launcher sent none", () =>
    Effect.gen(function* () {
      yield* withKey(undefined, (secrets) =>
        Effect.gen(function* () {
          assert.strictEqual(secrets.protection, "file");
          yield* secrets.set("image", Redacted.make("sk-image"));
        }),
      );
      assert.strictEqual(
        reveal(yield* withKey(undefined, (secrets) => secrets.get("image"))),
        "sk-image",
      );
      assert.strictEqual(
        yield* withKey(KEY_A, (secrets) => secrets.status("image")),
        "key-mismatch",
      );
    }),
  );
});
