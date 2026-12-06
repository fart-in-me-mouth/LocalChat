// @effect-diagnostics nodeBuiltinImport:off -- temporary directories for password auth tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { it as effectIt } from "@effect/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest } from "effect/http";

let desktopMode = true;
let vaultMode = false;
vi.mock("@t3tools/provider-core/server/localChatMode", () => ({
  get localChatDesktop() {
    return desktopMode;
  },
  get localChatVault() {
    return vaultMode;
  },
  localChatSmoke: false,
}));

import * as ServerConfig from "../../config.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PairingGrantStore from "../../auth/PairingGrantStore.ts";
import * as AuthPairingLinks from "../../persistence/AuthPairingLinks.ts";
import * as AuthConnectDevices from "../../persistence/AuthConnectDevices.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as EnvironmentAuthPolicy from "../../auth/EnvironmentAuthPolicy.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { authHttpLayer } from "./http.ts";
import {
  PasswordRateLimiter,
  clearAccessConfigCache,
  hashPassword,
  isAllowedLocalChatHostAndOrigin,
  isLoopbackRequestHost,
  isRemoteAccessActive,
  loginRateLimiter,
  readAccessConfigSync,
  readConfiguredPortSync,
  readRemoteBindEnabledSync,
  validatePasswordStrength,
  verifyPassword,
  writeAccessConfigSync,
  writeConfiguredPortSync,
  writeRemoteBindEnabledSync,
} from "./passwordAuth.ts";

const tempDirs: Array<string> = [];

function makeTempDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lc-auth-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  desktopMode = true;
  vaultMode = false;
  loginRateLimiter.reset();
  clearAccessConfigCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("passwordAuth primitives", () => {
  it("hashes and verifies passwords using salted scrypt without storing plaintext", () => {
    const hashA = hashPassword("correct-horse-battery-staple");
    const hashB = hashPassword("correct-horse-battery-staple");
    expect(hashA).not.toBe(hashB);
    expect(hashA.startsWith("scrypt$")).toBe(true);
    expect(hashA).not.toContain("correct-horse");
    expect(verifyPassword("correct-horse-battery-staple", hashA)).toBe(true);
    expect(verifyPassword("wrong-password", hashA)).toBe(false);
    expect(verifyPassword("", hashA)).toBe(false);
    expect(verifyPassword("correct-horse-battery-staple", "plain$bad")).toBe(false);
  });

  it("enforces password strength limits", () => {
    expect(validatePasswordStrength("short")).not.toBeNull();
    expect(validatePasswordStrength("12345678")).toBeNull();
    expect(validatePasswordStrength("x".repeat(257))).not.toBeNull();
  });

  it("persists access config, port, and remote bind atomically and blocks remote without password", () => {
    const dir = makeTempDir();
    const stateDir = NodePath.join(dir, "userdata");
    NodeFS.mkdirSync(stateDir, { recursive: true });

    expect(isRemoteAccessActive(stateDir)).toBe(false);
    // Attempting to enable remote without a password must remain false.
    writeAccessConfigSync(stateDir, {
      passwordHash: null,
      remoteEnabled: true,
      sessionDays: 90,
    });
    clearAccessConfigCache(stateDir);
    expect(readAccessConfigSync(stateDir).remoteEnabled).toBe(false);
    expect(isRemoteAccessActive(stateDir)).toBe(false);

    const hash = hashPassword("super-secret-99");
    writeAccessConfigSync(stateDir, {
      passwordHash: hash,
      remoteEnabled: true,
      sessionDays: 60,
    });
    clearAccessConfigCache(stateDir);
    const loaded = readAccessConfigSync(stateDir);
    expect(loaded.passwordHash).toBe(hash);
    expect(loaded.remoteEnabled).toBe(true);
    expect(loaded.sessionDays).toBe(60);
    expect(isRemoteAccessActive(stateDir)).toBe(true);

    // Vault mode always disables remote access.
    vaultMode = true;
    expect(isRemoteAccessActive(stateDir)).toBe(false);
    vaultMode = false;

    writeConfiguredPortSync(dir, 3773);
    expect(readConfiguredPortSync(dir)).toBe(3773);
    writeRemoteBindEnabledSync(dir, true);
    expect(readRemoteBindEnabledSync(dir)).toBe(true);
  });

  it("applies progressive rate limiting on consecutive failed password attempts", () => {
    const limiter = new PasswordRateLimiter();
    let now = 1_000_000;
    for (let i = 0; i < 4; i++) {
      expect(limiter.check("203.0.113.5", now).allowed).toBe(true);
      const res = limiter.recordFailure("203.0.113.5", now);
      expect(res.locked).toBe(false);
    }
    const fifth = limiter.recordFailure("203.0.113.5", now);
    expect(fifth.locked).toBe(true);
    expect(fifth.retryAfterSec).toBe(30);
    expect(limiter.check("203.0.113.5", now + 10_000).allowed).toBe(false);
    expect(limiter.check("203.0.113.5", now + 31_000).allowed).toBe(true);
    limiter.recordSuccess("203.0.113.5");
    expect(limiter.check("203.0.113.5", now + 31_000).allowed).toBe(true);
  });

  it("validates loopback vs forwarded same-origin hosts and rejects cross-site origins", () => {
    const req = (headers: Record<string, string>, method = "POST") =>
      HttpServerRequest.fromWeb(
        new Request("http://127.0.0.1:3773/api/localchat/test", { method, headers }),
      );

    // Loopback-only mode rejects forwarded hosts.
    expect(
      isAllowedLocalChatHostAndOrigin(
        req({
          host: "chat.example.com",
          origin: "https://chat.example.com",
          "x-forwarded-proto": "https",
          "x-local-chat": "api",
        }),
        { method: "POST", allowRemote: false },
      ),
    ).toBe(false);

    // Remote mode accepts matching forwarded origin over HTTPS.
    expect(
      isAllowedLocalChatHostAndOrigin(
        req({
          host: "chat.example.com",
          origin: "https://chat.example.com",
          "x-forwarded-proto": "https, http",
          "x-local-chat": "api",
        }),
        { method: "POST", allowRemote: true },
      ),
    ).toBe(true);

    // Remote mode accepts when proxy rewrites Host to loopback and sets X-Forwarded-Host.
    expect(
      isAllowedLocalChatHostAndOrigin(
        req({
          host: "127.0.0.1:3773",
          "x-forwarded-host": "chat.example.com",
          "x-forwarded-proto": "https",
          origin: "https://chat.example.com",
          "x-local-chat": "api",
        }),
        { method: "POST", allowRemote: true },
      ),
    ).toBe(true);

    // Remote mode rejects mismatched cross-site Origin.
    expect(
      isAllowedLocalChatHostAndOrigin(
        req({
          host: "chat.example.com",
          origin: "https://evil.example.net",
          "x-forwarded-proto": "https",
          "x-local-chat": "api",
        }),
        { method: "POST", allowRemote: true },
      ),
    ).toBe(false);

    // Remote mode rejects HTTP origin when X-Forwarded-Proto is HTTPS.
    expect(
      isAllowedLocalChatHostAndOrigin(
        req({
          host: "chat.example.com",
          origin: "http://chat.example.com",
          "x-forwarded-proto": "https",
          "x-local-chat": "api",
        }),
        { method: "POST", allowRemote: true },
      ),
    ).toBe(false);

    // Loopback-only check for /mcp/lc rejects public hosts.
    expect(isLoopbackRequestHost(req({ host: "127.0.0.1:3773" }))).toBe(true);
    expect(isLoopbackRequestHost(req({ host: "chat.example.com" }))).toBe(false);
  });
});

describe("LocalChat password HTTP flow", () => {
  const makeTestEnv = () => {
    const dir = makeTempDir();
    const baseLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const configLayer = ServerConfig.layerTest(dir, dir).pipe(Layer.provide(baseLayer));
    const dbLayer = SqlitePersistence.layerMemory.pipe(Layer.provide(baseLayer));
    const secretStoreLayer = ServerSecretStore.layer.pipe(
      Layer.provide(configLayer),
      Layer.provide(baseLayer),
    );
    const envIdentityLayer = ServerEnvironment.layerIdentity.pipe(
      Layer.provide(configLayer),
      Layer.provide(baseLayer),
    );
    const policyLayer = EnvironmentAuthPolicy.layer.pipe(
      Layer.provide(configLayer),
      Layer.provide(envIdentityLayer),
    );
    const authSessionsLayer = AuthSessions.layer.pipe(Layer.provide(dbLayer));
    const sessionStoreLayer = SessionStore.layer.pipe(
      Layer.provide(configLayer),
      Layer.provide(envIdentityLayer),
      Layer.provide(secretStoreLayer),
      Layer.provide(authSessionsLayer),
      Layer.provide(baseLayer),
    );
    const pairingLinksLayer = AuthPairingLinks.layer.pipe(Layer.provide(dbLayer));
    const connectDevicesLayer = AuthConnectDevices.layer.pipe(Layer.provide(dbLayer));
    const pairingGrantStoreLayer = PairingGrantStore.layer.pipe(
      Layer.provide(configLayer),
      Layer.provide(secretStoreLayer),
      Layer.provide(pairingLinksLayer),
      Layer.provide(connectDevicesLayer),
      Layer.provide(baseLayer),
    );
    const envAuthLayer = EnvironmentAuth.layer.pipe(
      Layer.provide(policyLayer),
      Layer.provide(pairingGrantStoreLayer),
      Layer.provide(sessionStoreLayer),
      Layer.provide(secretStoreLayer),
      Layer.provide(envIdentityLayer),
      Layer.provide(configLayer),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(dbLayer),
      Layer.provide(baseLayer),
    );
    const fullLayer = Layer.mergeAll(
      configLayer,
      secretStoreLayer,
      policyLayer,
      sessionStoreLayer,
      envAuthLayer,
      LocalChatEvents.layer,
      baseLayer,
    ).pipe(Layer.provideMerge(envIdentityLayer), Layer.provideMerge(dbLayer));
    return { dir, fullLayer };
  };

  effectIt.live(
    "supports password setup, remote forwarded login with persistent cookie, rate limiting, authenticated access, and logout",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { fullLayer } = makeTestEnv();
          const call = (
            handler: (
              req: Request,
              context?: Parameters<ReturnType<typeof HttpRouter.toWebHandler>["handler"]>[1],
            ) => Promise<Response>,
            req: Request,
            context?: Parameters<ReturnType<typeof HttpRouter.toWebHandler>["handler"]>[1],
          ) => Effect.promise(() => handler(req, context));
          const readJson = <T = unknown>(res: Response) =>
            Effect.promise(() => res.json() as Promise<T>);
          const scope = yield* Effect.scope;
          const memoMap = yield* Layer.makeMemoMap;
          const services = yield* Layer.buildWithMemoMap(fullLayer, memoMap, scope);
          const web = yield* Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(authHttpLayer.pipe(Layer.provideMerge(fullLayer)), {
                memoMap,
                disableLogger: true,
              }),
            ),
            (handle) => Effect.promise(() => handle.dispose()),
          );
          const handler = (req: Request) => web.handler(req, services);
          const config = yield* Effect.provide(ServerConfig.ServerConfig, services);
          const serverAuth = yield* Effect.provide(EnvironmentAuth.EnvironmentAuth, services);
          const sessions = yield* Effect.provide(SessionStore.SessionStore, services);

          // Bootstrap one local owner session (simulating desktop Electron window).
          const issued = yield* serverAuth.issueStartupPairingCredential();
          const browser = yield* serverAuth.createBrowserSession(issued.credential, {
            deviceType: "desktop",
          });
          const ownerCookie = `${sessions.cookieName}=${browser.sessionToken}`;

          // Initially password is disabled.
          const status0 = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/status`, {
              headers: { host: `127.0.0.1:${config.port}` },
            }),
          );
          expect(status0.status).toBe(200);
          expect(yield* readJson(status0)).toEqual({
            passwordEnabled: false,
            remoteEnabled: false,
            vault: false,
          });

          // Unauthenticated caller cannot access /config.
          const unauthConfig = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/config`, {
              headers: {
                host: `127.0.0.1:${config.port}`,
                "x-local-chat": "api",
              },
            }),
          );
          expect(unauthConfig.status).toBe(401);

          // Owner sets a password (which enables remote access by default).
          const setPw = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/password`, {
              method: "POST",
              headers: {
                host: `127.0.0.1:${config.port}`,
                origin: `http://127.0.0.1:${config.port}`,
                "x-local-chat": "api",
                "content-type": "application/json",
                cookie: ownerCookie,
              },
              body: JSON.stringify({
                newPassword: "My-Strong-GCP-Password-42!",
                remoteEnabled: true,
                sessionDays: 90,
              }),
            }),
          );
          expect(setPw.status).toBe(200);
          const setPwJson = yield* readJson<{ passwordEnabled: boolean; remoteEnabled: boolean }>(
            setPw,
          );
          expect(setPwJson.passwordEnabled).toBe(true);
          expect(setPwJson.remoteEnabled).toBe(true);

          // Remote visitor sees passwordEnabled: true via Google Cloud forwarded HTTPS domain.
          const remoteStatus = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/status", {
              headers: {
                host: "mychat.example.com",
                "x-forwarded-proto": "https",
              },
            }),
          );
          expect(remoteStatus.status).toBe(200);
          expect(yield* readJson(remoteStatus)).toEqual({
            passwordEnabled: true,
            remoteEnabled: true,
            vault: false,
          });

          // Cross-site login attempt is blocked with 403.
          const crossSiteLogin = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/login", {
              method: "POST",
              headers: {
                host: "mychat.example.com",
                origin: "https://evil.example.net",
                "x-forwarded-proto": "https",
                "x-local-chat": "api",
                "content-type": "application/json",
              },
              body: JSON.stringify({ password: "My-Strong-GCP-Password-42!" }),
            }),
          );
          expect(crossSiteLogin.status).toBe(403);

          // Wrong password over forwarded origin returns 401; 5th failure returns 429.
          for (let attempt = 1; attempt <= 5; attempt++) {
            const badLogin = yield* call(
              handler,
              new Request("http://127.0.0.1/api/localchat/auth/login", {
                method: "POST",
                headers: {
                  host: "mychat.example.com",
                  origin: "https://mychat.example.com",
                  "x-forwarded-proto": "https",
                  "x-forwarded-for": "198.51.100.99",
                  "x-local-chat": "api",
                  "content-type": "application/json",
                },
                body: JSON.stringify({ password: "wrong-password" }),
              }),
            );
            expect(badLogin.status).toBe(attempt < 5 ? 401 : 429);
            if (attempt === 5) {
              expect(Number(badLogin.headers.get("retry-after"))).toBeGreaterThan(0);
            }
          }

          // Correct password from a clean IP over forwarded HTTPS origin sets Secure HttpOnly persistent cookie.
          const goodLogin = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/login", {
              method: "POST",
              headers: {
                host: "mychat.example.com",
                origin: "https://mychat.example.com",
                "x-forwarded-proto": "https",
                "x-forwarded-for": "198.51.100.77",
                "x-local-chat": "api",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                password: "My-Strong-GCP-Password-42!",
                rememberDevice: true,
              }),
            }),
          );
          expect(goodLogin.status).toBe(200);
          const setCookie = goodLogin.headers.get("set-cookie") ?? "";
          expect(setCookie).toContain(`${sessions.cookieName}=`);
          expect(setCookie).toMatch(/HttpOnly/i);
          expect(setCookie).toMatch(/Secure/i);
          expect(setCookie).toMatch(/SameSite=Lax/i);
          const remoteCookie = setCookie.split(";")[0]!;

          // Remote browser uses cached cookie on subsequent forwarded request (no password re-entry!).
          const remoteConfig = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/config", {
              headers: {
                host: "mychat.example.com",
                origin: "https://mychat.example.com",
                "x-forwarded-proto": "https",
                "x-local-chat": "api",
                cookie: remoteCookie,
              },
            }),
          );
          expect(remoteConfig.status).toBe(200);
          const remoteConfigJson = yield* readJson<{
            passwordEnabled: boolean;
            remoteEnabled: boolean;
            sessions: ReadonlyArray<unknown>;
          }>(remoteConfig);
          expect(remoteConfigJson.passwordEnabled).toBe(true);
          expect(remoteConfigJson.remoteEnabled).toBe(true);
          expect(remoteConfigJson.sessions.length).toBeGreaterThanOrEqual(2);

          // Logout revokes the remote session immediately.
          const logoutRes = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/logout", {
              method: "POST",
              headers: {
                host: "mychat.example.com",
                origin: "https://mychat.example.com",
                "x-forwarded-proto": "https",
                "x-local-chat": "api",
                cookie: remoteCookie,
              },
            }),
          );
          expect(logoutRes.status).toBe(200);

          // Reusing the revoked cookie is now rejected with 401!
          const afterLogout = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/config", {
              headers: {
                host: "mychat.example.com",
                origin: "https://mychat.example.com",
                "x-forwarded-proto": "https",
                "x-local-chat": "api",
                cookie: remoteCookie,
              },
            }),
          );
          expect(afterLogout.status).toBe(401);
        }),
      ),
  );

  effectIt.live(
    "supports password change, settings updates, session revocation, and disabling password",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { fullLayer } = makeTestEnv();
          const call = (handler: (req: Request) => Promise<Response>, req: Request) =>
            Effect.promise(() => handler(req));
          const readJson = <T = unknown>(res: Response) =>
            Effect.promise(() => res.json() as Promise<T>);
          const scope = yield* Effect.scope;
          const memoMap = yield* Layer.makeMemoMap;
          const services = yield* Layer.buildWithMemoMap(fullLayer, memoMap, scope);
          const web = yield* Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(authHttpLayer.pipe(Layer.provideMerge(fullLayer)), {
                memoMap,
                disableLogger: true,
              }),
            ),
            (handle) => Effect.promise(() => handle.dispose()),
          );
          const handler = (req: Request) => web.handler(req, services);
          const config = yield* Effect.provide(ServerConfig.ServerConfig, services);
          const serverAuth = yield* Effect.provide(EnvironmentAuth.EnvironmentAuth, services);
          const sessions = yield* Effect.provide(SessionStore.SessionStore, services);

          const issued = yield* serverAuth.issueStartupPairingCredential();
          const browser = yield* serverAuth.createBrowserSession(issued.credential, {
            deviceType: "desktop",
          });
          const ownerCookie = `${sessions.cookieName}=${browser.sessionToken}`;
          const localHeaders = {
            host: `127.0.0.1:${config.port}`,
            origin: `http://127.0.0.1:${config.port}`,
            "x-local-chat": "api",
            "content-type": "application/json",
            cookie: ownerCookie,
          };

          // Enable password + remote access.
          const enableRes = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/password`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({
                newPassword: "initial-password-123",
                remoteEnabled: true,
                sessionDays: 90,
              }),
            }),
          );
          expect(enableRes.status).toBe(200);

          // Remote user logs in.
          const remoteLogin = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/login", {
              method: "POST",
              headers: {
                host: "chat.example.com",
                origin: "https://chat.example.com",
                "x-forwarded-proto": "https",
                "x-local-chat": "api",
                "content-type": "application/json",
              },
              body: JSON.stringify({ password: "initial-password-123", rememberDevice: true }),
            }),
          );
          expect(remoteLogin.status).toBe(200);
          const remoteCookie = (remoteLogin.headers.get("set-cookie") ?? "").split(";")[0]!;

          // Changing password with wrong current password returns 401.
          const badChange = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/password`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({
                currentPassword: "wrong-current-password",
                newPassword: "updated-password-456",
              }),
            }),
          );
          expect(badChange.status).toBe(401);

          // Changing password with right current password succeeds.
          const goodChange = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/password`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({
                currentPassword: "initial-password-123",
                newPassword: "updated-password-456",
              }),
            }),
          );
          expect(goodChange.status).toBe(200);

          // Update settings: fixed port, bindAllInterfaces=true while remoteEnabled=true, sessionDays=30.
          const settingsOnRes = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/settings`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({
                sessionDays: 30,
                configuredPort: 3774,
                bindAllInterfaces: true,
              }),
            }),
          );
          expect(settingsOnRes.status).toBe(200);
          const settingsOnJson = yield* readJson<{
            remoteEnabled: boolean;
            sessionDays: number;
            configuredPort: number;
            bindAllInterfaces: boolean;
          }>(settingsOnRes);
          expect(settingsOnJson.remoteEnabled).toBe(true);
          expect(settingsOnJson.sessionDays).toBe(30);
          expect(settingsOnJson.configuredPort).toBe(3774);
          expect(settingsOnJson.bindAllInterfaces).toBe(true);

          // Explicitly requesting bindAllInterfaces=true while disabling remoteEnabled is rejected.
          const invalidBindRes = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/settings`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({
                bindAllInterfaces: true,
                remoteEnabled: false,
              }),
            }),
          );
          expect(invalidBindRes.status).toBe(400);

          // Disabling remoteEnabled automatically turns off bindAllInterfaces.
          const settingsRes = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/settings`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({
                remoteEnabled: false,
              }),
            }),
          );
          expect(settingsRes.status).toBe(200);
          const settingsJson = yield* readJson<{
            remoteEnabled: boolean;
            sessionDays: number;
            configuredPort: number;
            bindAllInterfaces: boolean;
          }>(settingsRes);
          expect(settingsJson.remoteEnabled).toBe(false);
          expect(settingsJson.sessionDays).toBe(30);
          expect(settingsJson.configuredPort).toBe(3774);
          expect(settingsJson.bindAllInterfaces).toBe(false);

          // Forwarded remote requests are now immediately rejected with 403!
          const blockedRemote = yield* call(
            handler,
            new Request("http://127.0.0.1/api/localchat/auth/config", {
              headers: {
                host: "chat.example.com",
                origin: "https://chat.example.com",
                "x-forwarded-proto": "https",
                "x-local-chat": "api",
                cookie: remoteCookie,
              },
            }),
          );
          expect(blockedRemote.status).toBe(403);

          // Disabling password requires the current password.
          const badDisable = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/disable`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({ currentPassword: "wrong-password" }),
            }),
          );
          expect(badDisable.status).toBe(401);

          const goodDisable = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/disable`, {
              method: "POST",
              headers: localHeaders,
              body: JSON.stringify({ currentPassword: "updated-password-456" }),
            }),
          );
          expect(goodDisable.status).toBe(200);
          const disableJson = yield* readJson<{
            ok: boolean;
            revokedOthers: number;
          }>(goodDisable);
          expect(disableJson.ok).toBe(true);

          const postDisableConfig = yield* call(
            handler,
            new Request(`http://127.0.0.1:${config.port}/api/localchat/auth/config`, {
              headers: localHeaders,
            }),
          );
          expect(postDisableConfig.status).toBe(200);
          const postDisableJson = yield* readJson<{
            passwordEnabled: boolean;
            remoteEnabled: boolean;
            sessions: ReadonlyArray<unknown>;
          }>(postDisableConfig);
          expect(postDisableJson.passwordEnabled).toBe(false);
          expect(postDisableJson.remoteEnabled).toBe(false);
          // Other sessions were revoked when disabling password.
          expect(postDisableJson.sessions.length).toBe(1);
        }),
      ),
  );
});
