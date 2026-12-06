// @effect-diagnostics nodeBuiltinImport:off -- HKDF and AES-GCM are synchronous node:crypto primitives.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

/** `key-mismatch`: a record exists but this key cannot open it (profile moved to another OS
 * account, or the file was tampered with). The owner shows "Reconnect". */
export type LocalChatSecretStatus = "ok" | "missing" | "key-mismatch";

/** Encrypts LocalChat credentials (plugin tokens, API keys) before they reach the secret store. */
export class LocalChatSecrets extends Context.Service<
  LocalChatSecrets,
  {
    /** `os-keystore`: the launcher unwrapped the master key. `file`: it lives beside the data, protected only by file permissions. */
    readonly protection: "os-keystore" | "file";
    /** Never fails: an unreadable or unopenable record is `None`, so a turn is never broken by it. */
    readonly get: (name: string) => Effect.Effect<Option.Option<Redacted.Redacted<string>>>;
    readonly set: (
      name: string,
      value: Redacted.Redacted<string>,
    ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    readonly remove: (name: string) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    readonly status: (name: string) => Effect.Effect<LocalChatSecretStatus>;
  }
>()("t3/localchat/LocalChatSecrets") {}

const VERSION = 1;
const KID_BYTES = 8;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + KID_BYTES + IV_BYTES + TAG_BYTES;
const FALLBACK_MASTER_KEY = "localchat-master-key";
const storeName = (name: string) => `lc-secret-${name}`;

const deriveDataKey = (master: Uint8Array) => {
  const key = Buffer.from(
    NodeCrypto.hkdfSync("sha256", master, new Uint8Array(0), "lc-secrets-v1", 32),
  );
  const kid = NodeCrypto.createHash("sha256").update(key).digest().subarray(0, KID_BYTES);
  return { key, kid };
};

// Record: 0x01 | kid(8) | iv(12) | tag(16) | ciphertext. The name is the AAD, so a record moved
// to another name does not open.
const seal = (data: ReturnType<typeof deriveDataKey>, name: string, value: string) => {
  const iv = NodeCrypto.randomBytes(IV_BYTES);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", data.key, iv).setAAD(Buffer.from(name));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), data.kid, iv, cipher.getAuthTag(), body]);
};

const open = (
  data: ReturnType<typeof deriveDataKey>,
  name: string,
  record: Uint8Array,
): string | undefined => {
  const bytes = Buffer.from(record);
  if (bytes.length < HEADER_BYTES || bytes[0] !== VERSION) return undefined;
  if (!bytes.subarray(1, 1 + KID_BYTES).equals(data.kid)) return undefined;
  const iv = bytes.subarray(1 + KID_BYTES, 1 + KID_BYTES + IV_BYTES);
  try {
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", data.key, iv)
      .setAAD(Buffer.from(name))
      .setAuthTag(bytes.subarray(1 + KID_BYTES + IV_BYTES, HEADER_BYTES));
    return Buffer.concat([
      decipher.update(bytes.subarray(HEADER_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return undefined;
  }
};

const make = Effect.fn("LocalChatSecrets.make")(function* (fixedKey?: string) {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const supplied =
    fixedKey ??
    Option.match(yield* Effect.serviceOption(ServerConfig.ServerConfig), {
      onNone: () => undefined,
      onSome: (config) =>
        config.localChatMasterKey === undefined
          ? undefined
          : Redacted.value(config.localChatMasterKey),
    });
  // Dev servers, tests and machines without an OS keystore keep the key beside the data,
  // which is the protection provider credentials already have.
  const dataKey = yield* Effect.cached(
    supplied === undefined
      ? store.getOrCreateRandom(FALLBACK_MASTER_KEY, 32).pipe(Effect.map(deriveDataKey))
      : Effect.succeed(deriveDataKey(Buffer.from(supplied, "hex"))),
  );

  const read = Effect.fn("LocalChatSecrets.read")(function* (name: string) {
    const record = yield* store.get(storeName(name));
    if (Option.isNone(record)) return { status: "missing" as const };
    const value = open(yield* dataKey, name, record.value);
    return value === undefined
      ? { status: "key-mismatch" as const }
      : { status: "ok" as const, value };
  });
  const readSafely = (name: string) =>
    read(name).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read a LocalChat secret.", { name, cause }).pipe(
          Effect.as({ status: "missing" as const }),
        ),
      ),
    );

  return LocalChatSecrets.of({
    protection: supplied === undefined ? "file" : "os-keystore",
    get: Effect.fn("LocalChatSecrets.get")(function* (name) {
      const result = yield* readSafely(name);
      return result.status === "ok" ? Option.some(Redacted.make(result.value)) : Option.none();
    }),
    set: Effect.fn("LocalChatSecrets.set")(function* (name, value) {
      yield* store.set(storeName(name), seal(yield* dataKey, name, Redacted.value(value)));
    }),
    remove: Effect.fn("LocalChatSecrets.remove")(function* (name) {
      yield* store.remove(storeName(name));
    }),
    status: Effect.fn("LocalChatSecrets.status")(function* (name) {
      return (yield* readSafely(name)).status;
    }),
  });
});

export const layer = Layer.effect(LocalChatSecrets, make());

/** A fixed 64-hex master key, for tests that compare keys. */
export const layerTest = (key: string) => Layer.effect(LocalChatSecrets, make(key));
