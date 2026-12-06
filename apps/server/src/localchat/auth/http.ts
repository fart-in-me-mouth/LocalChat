import {
  AuthAdministrativeClientScopes,
  AuthSessionId,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import { localChatDesktop, localChatVault } from "@t3tools/provider-core/server/localChatMode";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Cookies from "effect/http/Cookies";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import { deriveAuthClientMetadata } from "../../auth/utils.ts";
import * as ServerConfig from "../../config.ts";
import { authenticateRawRouteWithScope } from "../../http.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { localChatRoute, readBody } from "../http/guard.ts";
import {
  MAX_CONFIGURED_PORT,
  MAX_PASSWORD_LENGTH,
  MAX_SESSION_DAYS,
  MIN_CONFIGURED_PORT,
  MIN_SESSION_DAYS,
  hashPassword,
  isAllowedLocalChatHostAndOrigin,
  isLoopbackRequestHost,
  loginRateLimiter,
  readAccessConfigSync,
  readConfiguredPortSync,
  readRemoteBindEnabledSync,
  resolveClientRateLimitKey,
  validatePasswordStrength,
  verifyPassword,
  writeAccessConfigSync,
  writeConfiguredPortSync,
  writeRemoteBindEnabledSync,
} from "./passwordAuth.ts";

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

const LOGIN_MAX_BODY_BYTES = 16 * 1024;

function sessionCookieOptions(request: HttpServerRequest.HttpServerRequest) {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "lax" as const,
    secure: Option.exists(requestUrl(request), (url) => url.protocol === "https:"),
  };
}

const LoginBody = Schema.Struct({
  password: Schema.String.check(Schema.isMaxLength(MAX_PASSWORD_LENGTH)),
  rememberDevice: Schema.optional(Schema.Boolean),
});

const SetPasswordBody = Schema.Struct({
  currentPassword: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_PASSWORD_LENGTH))),
  newPassword: Schema.String.check(Schema.isMaxLength(MAX_PASSWORD_LENGTH)),
  remoteEnabled: Schema.optional(Schema.Boolean),
  sessionDays: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: MIN_SESSION_DAYS, maximum: MAX_SESSION_DAYS })),
  ),
  revokeOthers: Schema.optional(Schema.Boolean),
});

const UpdateSettingsBody = Schema.Struct({
  remoteEnabled: Schema.optional(Schema.Boolean),
  sessionDays: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: MIN_SESSION_DAYS, maximum: MAX_SESSION_DAYS })),
  ),
  configuredPort: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ minimum: MIN_CONFIGURED_PORT, maximum: MAX_CONFIGURED_PORT }),
    ),
  ),
  bindAllInterfaces: Schema.optional(Schema.Boolean),
});

const DisablePasswordBody = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMaxLength(MAX_PASSWORD_LENGTH)),
});

const RevokeSessionsBody = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  allOthers: Schema.optional(Schema.Boolean),
});

/** Public unauthenticated check used by the `/pair` lock screen to know whether password unlock is active. */
const statusRoute = HttpRouter.add(
  "GET",
  "/api/localchat/auth/status",
  Effect.gen(function* () {
    if (!localChatDesktop) {
      return HttpServerResponse.empty({ status: 403, headers: NO_STORE_HEADERS });
    }
    const config = yield* ServerConfig.ServerConfig;
    const access = readAccessConfigSync(config.stateDir);
    const passwordEnabled = !localChatVault && access.passwordHash !== null;
    return HttpServerResponse.jsonUnsafe(
      {
        passwordEnabled,
        remoteEnabled: passwordEnabled && access.remoteEnabled,
        vault: localChatVault,
      },
      { headers: NO_STORE_HEADERS },
    );
  }),
);

/** Unauthenticated password unlock route issuing a persistent signed `HttpOnly` browser session cookie. */
const loginRoute = HttpRouter.add(
  "POST",
  "/api/localchat/auth/login",
  Effect.gen(function* () {
    if (!localChatDesktop || localChatVault) {
      return HttpServerResponse.empty({ status: 403, headers: NO_STORE_HEADERS });
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const config = yield* ServerConfig.ServerConfig;
    const access = readAccessConfigSync(config.stateDir);
    if (access.passwordHash === null) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Password sign-in is not configured." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    const loopback = isLoopbackRequestHost(request);
    if (!loopback && !access.remoteEnabled) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Remote access is disabled." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    if (
      !isAllowedLocalChatHostAndOrigin(request, {
        method: "POST",
        allowRemote: access.remoteEnabled,
      })
    ) {
      return HttpServerResponse.empty({ status: 403, headers: NO_STORE_HEADERS });
    }

    const clientKey = resolveClientRateLimitKey(request);
    const rateCheck = loginRateLimiter.check(clientKey);
    if (!rateCheck.allowed) {
      return HttpServerResponse.jsonUnsafe(
        {
          error: `Too many failed attempts. Try again in ${rateCheck.retryAfterSec} seconds.`,
          retryAfterSec: rateCheck.retryAfterSec,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            "retry-after": String(rateCheck.retryAfterSec),
          },
        },
      );
    }

    const body = yield* Effect.result(
      readBody(LoginBody).pipe(
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(LOGIN_MAX_BODY_BYTES),
        ),
      ),
    );
    if (body._tag === "Failure") {
      return HttpServerResponse.setHeaders(body.failure, NO_STORE_HEADERS);
    }

    if (!verifyPassword(body.success.password, access.passwordHash)) {
      const failure = loginRateLimiter.recordFailure(clientKey);
      if (failure.locked) {
        return HttpServerResponse.jsonUnsafe(
          {
            error: `Too many failed attempts. Try again in ${failure.retryAfterSec} seconds.`,
            retryAfterSec: failure.retryAfterSec,
          },
          {
            status: 429,
            headers: {
              ...NO_STORE_HEADERS,
              "retry-after": String(failure.retryAfterSec),
            },
          },
        );
      }
      return HttpServerResponse.jsonUnsafe(
        { error: "Incorrect password." },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }

    loginRateLimiter.recordSuccess(clientKey);
    const sessions = yield* SessionStore.SessionStore;
    const rememberDevice = body.success.rememberDevice !== false;
    const ttl = rememberDevice ? Duration.days(access.sessionDays) : Duration.hours(12);
    const issued = yield* sessions
      .issue({
        method: "browser-session-cookie",
        subject: "localchat-password",
        scopes: AuthAdministrativeClientScopes,
        ttl,
        client: deriveAuthClientMetadata({ request }),
      })
      .pipe(
        Effect.mapError(() =>
          HttpServerResponse.jsonUnsafe(
            { error: "Could not start browser session." },
            { status: 500, headers: NO_STORE_HEADERS },
          ),
        ),
      );

    const cookieResult = Cookies.set(Cookies.empty, sessions.cookieName, issued.token, {
      ...sessionCookieOptions(request),
      expires: DateTime.toDate(issued.expiresAt),
    });
    if (cookieResult._tag === "Failure") {
      return HttpServerResponse.jsonUnsafe(
        { error: "Could not issue session cookie." },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }

    const response = HttpServerResponse.jsonUnsafe(
      {
        authenticated: true,
        expiresAt: DateTime.formatIso(issued.expiresAt),
      },
      { headers: NO_STORE_HEADERS },
    );
    return HttpServerResponse.mergeCookies(response, cookieResult.success);
  }).pipe(Effect.catch((response) => Effect.succeed(response))),
);

const configRoute = localChatRoute(
  "GET",
  "/api/localchat/auth/config",
  Effect.gen(function* () {
    const session = yield* authenticateRawRouteWithScope(AuthSettingsWriteScope);
    const config = yield* ServerConfig.ServerConfig;
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const access = readAccessConfigSync(config.stateDir);
    const configuredPort = readConfiguredPortSync(config.baseDir) ?? config.port;
    const bindAllInterfaces =
      access.passwordHash !== null &&
      access.remoteEnabled &&
      readRemoteBindEnabledSync(config.baseDir);
    const sessions = yield* serverAuth
      .listClientSessions(session.sessionId)
      .pipe(Effect.orElseSucceed(() => []));
    return HttpServerResponse.jsonUnsafe({
      passwordEnabled: access.passwordHash !== null,
      remoteEnabled: access.passwordHash !== null && access.remoteEnabled,
      sessionDays: access.sessionDays,
      updatedAt: access.updatedAt,
      listenPort: config.port,
      listenHost: config.host ?? "127.0.0.1",
      configuredPort,
      bindAllInterfaces,
      currentSessionId: session.sessionId,
      sessions: sessions.map((entry) => ({
        sessionId: entry.sessionId,
        subject: entry.subject,
        method: entry.method,
        label: entry.client.label ?? null,
        browser: entry.client.browser ?? null,
        os: entry.client.os ?? null,
        deviceType: entry.client.deviceType,
        ipAddress: entry.client.ipAddress ?? null,
        issuedAt: DateTime.formatIso(entry.issuedAt),
        expiresAt: DateTime.formatIso(entry.expiresAt),
        lastConnectedAt: entry.lastConnectedAt ? DateTime.formatIso(entry.lastConnectedAt) : null,
        connected: entry.connected,
        current: entry.current,
      })),
    });
  }),
  { vault: "refuse" },
);

const setPasswordRoute = localChatRoute(
  "POST",
  "/api/localchat/auth/password",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(SetPasswordBody));
    if (body._tag === "Failure") return body.failure;
    const session = yield* authenticateRawRouteWithScope(AuthSettingsWriteScope);
    const config = yield* ServerConfig.ServerConfig;
    const current = readAccessConfigSync(config.stateDir);
    const strengthError = validatePasswordStrength(body.success.newPassword);
    if (strengthError !== null) {
      return HttpServerResponse.jsonUnsafe({ error: strengthError }, { status: 400 });
    }
    if (current.passwordHash !== null) {
      const provided = body.success.currentPassword ?? "";
      if (!verifyPassword(provided, current.passwordHash)) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Current password is incorrect." },
          { status: 401 },
        );
      }
    }

    const next = writeAccessConfigSync(config.stateDir, {
      passwordHash: hashPassword(body.success.newPassword),
      remoteEnabled: body.success.remoteEnabled ?? true,
      sessionDays: body.success.sessionDays ?? current.sessionDays,
    });
    loginRateLimiter.reset();

    let revokedOthers = 0;
    if (current.passwordHash !== null && body.success.revokeOthers !== false) {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      revokedOthers = yield* serverAuth
        .revokeOtherClientSessions(session.sessionId)
        .pipe(Effect.orElseSucceed(() => 0));
    }

    const events = yield* Effect.serviceOption(LocalChatEvents.LocalChatEvents);
    if (Option.isSome(events)) {
      yield* events.value.publish({ topic: "auth" });
    }

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      passwordEnabled: true,
      remoteEnabled: next.remoteEnabled,
      sessionDays: next.sessionDays,
      revokedOthers,
    });
  }),
  { vault: "refuse" },
);

const updateSettingsRoute = localChatRoute(
  "POST",
  "/api/localchat/auth/settings",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(UpdateSettingsBody));
    if (body._tag === "Failure") return body.failure;
    const config = yield* ServerConfig.ServerConfig;
    const current = readAccessConfigSync(config.stateDir);

    const nextRemote =
      body.success.remoteEnabled !== undefined ? body.success.remoteEnabled : current.remoteEnabled;
    if (nextRemote && current.passwordHash === null) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Set a password before enabling remote access." },
        { status: 400 },
      );
    }

    if (body.success.bindAllInterfaces === true && (!nextRemote || current.passwordHash === null)) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Enable password protection and remote access before binding all interfaces." },
        { status: 400 },
      );
    }
    const nextBindAll = !nextRemote
      ? false
      : body.success.bindAllInterfaces !== undefined
        ? body.success.bindAllInterfaces
        : readRemoteBindEnabledSync(config.baseDir);

    const next = writeAccessConfigSync(config.stateDir, {
      passwordHash: current.passwordHash,
      remoteEnabled: nextRemote,
      sessionDays: body.success.sessionDays ?? current.sessionDays,
    });

    let restartRequired = false;
    if (body.success.configuredPort !== undefined) {
      writeConfiguredPortSync(config.baseDir, body.success.configuredPort);
      if (body.success.configuredPort !== config.port) {
        restartRequired = true;
      }
    }

    const effectiveBindAll = next.remoteEnabled && nextBindAll;
    const previousBindAll = readRemoteBindEnabledSync(config.baseDir);
    if (effectiveBindAll !== previousBindAll || body.success.bindAllInterfaces !== undefined) {
      writeRemoteBindEnabledSync(config.baseDir, effectiveBindAll);
      const currentlyListeningAll = (config.host ?? "127.0.0.1") === "0.0.0.0";
      if (effectiveBindAll !== currentlyListeningAll) {
        restartRequired = true;
      }
    }

    const events = yield* Effect.serviceOption(LocalChatEvents.LocalChatEvents);
    if (Option.isSome(events)) {
      yield* events.value.publish({ topic: "auth" });
    }

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      passwordEnabled: next.passwordHash !== null,
      remoteEnabled: next.remoteEnabled,
      sessionDays: next.sessionDays,
      configuredPort: readConfiguredPortSync(config.baseDir) ?? config.port,
      bindAllInterfaces: effectiveBindAll,
      restartRequired,
    });
  }),
  { vault: "refuse" },
);

const disablePasswordRoute = localChatRoute(
  "POST",
  "/api/localchat/auth/disable",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(DisablePasswordBody));
    if (body._tag === "Failure") return body.failure;
    const session = yield* authenticateRawRouteWithScope(AuthSettingsWriteScope);
    const config = yield* ServerConfig.ServerConfig;
    const current = readAccessConfigSync(config.stateDir);
    if (current.passwordHash === null) {
      return HttpServerResponse.jsonUnsafe({ ok: true, revokedOthers: 0 });
    }
    if (!verifyPassword(body.success.currentPassword, current.passwordHash)) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Current password is incorrect." },
        { status: 401 },
      );
    }

    writeAccessConfigSync(config.stateDir, {
      passwordHash: null,
      remoteEnabled: false,
      sessionDays: current.sessionDays,
    });
    writeRemoteBindEnabledSync(config.baseDir, false);
    loginRateLimiter.reset();

    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const revokedOthers = yield* serverAuth
      .revokeOtherClientSessions(session.sessionId)
      .pipe(Effect.orElseSucceed(() => 0));

    const events = yield* Effect.serviceOption(LocalChatEvents.LocalChatEvents);
    if (Option.isSome(events)) {
      yield* events.value.publish({ topic: "auth" });
    }

    return HttpServerResponse.jsonUnsafe({ ok: true, revokedOthers });
  }),
  { vault: "refuse" },
);

const logoutRoute = localChatRoute(
  "POST",
  "/api/localchat/auth/logout",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const session = yield* authenticateRawRouteWithScope(AuthSettingsWriteScope);
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    yield* serverAuth.revokeSession(session.sessionId).pipe(Effect.ignore);

    const expiredCookie = Cookies.expireCookie(
      Cookies.empty,
      sessions.cookieName,
      sessionCookieOptions(request),
    );
    const response = HttpServerResponse.jsonUnsafe({ ok: true });
    return expiredCookie._tag === "Success"
      ? HttpServerResponse.mergeCookies(response, expiredCookie.success)
      : response;
  }),
);

const revokeSessionsRoute = localChatRoute(
  "POST",
  "/api/localchat/auth/sessions/revoke",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(RevokeSessionsBody));
    if (body._tag === "Failure") return body.failure;
    const session = yield* authenticateRawRouteWithScope(AuthSettingsWriteScope);
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;

    if (body.success.allOthers === true) {
      const revokedCount = yield* serverAuth
        .revokeOtherClientSessions(session.sessionId)
        .pipe(Effect.orElseSucceed(() => 0));
      const events = yield* Effect.serviceOption(LocalChatEvents.LocalChatEvents);
      if (Option.isSome(events)) {
        yield* events.value.publish({ topic: "auth" });
      }
      return HttpServerResponse.jsonUnsafe({ ok: true, revokedCount });
    }

    const targetId = body.success.sessionId?.trim();
    if (!targetId) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Select a session to revoke." },
        { status: 400 },
      );
    }
    if (targetId === session.sessionId) {
      return HttpServerResponse.jsonUnsafe(
        { error: "Use Sign out to end your current session." },
        { status: 400 },
      );
    }

    const revoked = yield* serverAuth
      .revokeClientSession(session.sessionId, AuthSessionId.make(targetId))
      .pipe(Effect.orElseSucceed(() => false));
    const events = yield* Effect.serviceOption(LocalChatEvents.LocalChatEvents);
    if (Option.isSome(events)) {
      yield* events.value.publish({ topic: "auth" });
    }
    return HttpServerResponse.jsonUnsafe({ ok: revoked });
  }),
  { vault: "refuse" },
);

export const authHttpLayer = Layer.mergeAll(
  statusRoute,
  loginRoute,
  configRoute,
  setPasswordRoute,
  updateSettingsRoute,
  disablePasswordRoute,
  logoutRoute,
  revokeSessionsRoute,
);
