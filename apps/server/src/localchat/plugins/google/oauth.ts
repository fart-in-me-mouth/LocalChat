// @effect-diagnostics nodeBuiltinImport:off -- PKCE code_verifier, SHA-256 challenge, and random state use synchronous node:crypto.
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as LocalChatEvents from "../../LocalChatEvents.ts";
import type * as LocalChatSecrets from "../../LocalChatSecrets.ts";

export const GOOGLE_OAUTH_CLIENT_SECRET_NAME = "google-oauth-client";
export const GOOGLE_OAUTH_TOKENS_SECRET_NAME = "google-oauth-tokens";

const GOOGLE_SERVICES = ["gmail", "google-drive", "google-calendar"] as const;
export type GoogleServiceId = (typeof GOOGLE_SERVICES)[number];

export const GOOGLE_USERINFO_EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_COMPOSE_SCOPE = "https://www.googleapis.com/auth/gmail.compose";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const CALENDAR_READONLY_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
export const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";

const GOOGLE_WRITE_SCOPES: ReadonlySet<string> = new Set([
  GMAIL_COMPOSE_SCOPE,
  GMAIL_SEND_SCOPE,
  DRIVE_FILE_SCOPE,
  CALENDAR_EVENTS_SCOPE,
]);

const DEFAULT_AUTH_URI = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const USERINFO_URI = "https://www.googleapis.com/oauth2/v2/userinfo";

const ALLOWED_GOOGLE_OAUTH_HOSTS = new Set([
  "accounts.google.com",
  "oauth2.googleapis.com",
  "www.googleapis.com",
]);

export const PKCE_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 64;
const REFRESH_BUFFER_MS = 60 * 1000; // Refresh if expiring within 60 seconds

export type GoogleFetch = typeof fetch;

let googleFetchOverride: GoogleFetch | undefined;

/** Overrides the fetch implementation used for outbound Google OAuth/API calls (for unit tests). */
export function setGoogleFetchForTesting(fetchImpl: GoogleFetch | undefined): void {
  googleFetchOverride = fetchImpl;
}

export function getGoogleFetch(): GoogleFetch {
  return googleFetchOverride ?? globalThis.fetch;
}

export type GoogleOAuthErrorCode =
  | "invalid_client"
  | "missing_client"
  | "invalid_state"
  | "expired_state"
  | "token_exchange_failed"
  | "disconnected"
  | "missing_scope"
  | "refresh_failed"
  | "storage_error";

export class GoogleOAuthError extends Schema.TaggedError<GoogleOAuthError>()("GoogleOAuthError", {
  code: Schema.Literals([
    "invalid_client",
    "missing_client",
    "invalid_state",
    "expired_state",
    "token_exchange_failed",
    "disconnected",
    "missing_scope",
    "refresh_failed",
    "storage_error",
  ]),
  message: Schema.String,
}) {}

export const isGoogleOAuthError = Schema.is(GoogleOAuthError);

export interface GoogleOAuthClientConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authUri: string;
  readonly tokenUri: string;
}

export interface GoogleOAuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: number;
  readonly scopes: ReadonlyArray<string>;
  readonly email: string;
}

export interface PendingGoogleOAuthState {
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly services: ReadonlyArray<GoogleServiceId>;
  readonly includeWrites: boolean;
  readonly expiresAt: number;
}

export interface GoogleOAuthStatus {
  readonly hasClient: boolean;
  readonly clientIdHint?: string;
  readonly connected: boolean;
  readonly email?: string;
  readonly scopes: ReadonlyArray<string>;
  readonly includeWrites: boolean;
  readonly protection: "os-keystore" | "file";
}

export interface StartGoogleOAuthResult {
  readonly authUrl: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly scopes: ReadonlyArray<string>;
}

export interface CompleteGoogleOAuthResult {
  readonly email: string;
  readonly scopes: ReadonlyArray<string>;
  readonly services: ReadonlyArray<GoogleServiceId>;
  readonly includeWrites: boolean;
}

export interface GoogleAccessTokenResult {
  readonly accessToken: string;
  readonly email: string;
  readonly scopes: ReadonlyArray<string>;
}

export type ParseGoogleClientInput =
  | string
  | {
      readonly rawJson?: string | undefined;
      readonly clientId?: string | undefined;
      readonly clientSecret?: string | undefined;
      readonly installed?: unknown;
      readonly web?: unknown;
    };

type Secrets = LocalChatSecrets.LocalChatSecrets["Service"];
type Events = LocalChatEvents.LocalChatEvents["Service"];

const pendingStates = new Map<string, PendingGoogleOAuthState>();

const encodeJson = (value: unknown) => JSON.stringify(value);

function parseStoredClient(raw: string): GoogleOAuthClientConfig | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      typeof parsed.clientId === "string" &&
      parsed.clientId.trim().length > 0
    ) {
      return {
        clientId: parsed.clientId.trim(),
        clientSecret: typeof parsed.clientSecret === "string" ? parsed.clientSecret : "",
        authUri: validateGoogleOAuthEndpoint(parsed.authUri, DEFAULT_AUTH_URI, "auth_uri"),
        tokenUri: validateGoogleOAuthEndpoint(parsed.tokenUri, DEFAULT_TOKEN_URI, "token_uri"),
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseStoredTokens(raw: string): GoogleOAuthTokens | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      typeof parsed.accessToken === "string" &&
      parsed.accessToken.length > 0 &&
      typeof parsed.expiresAt === "number" &&
      Array.isArray(parsed.scopes) &&
      typeof parsed.email === "string"
    ) {
      return {
        accessToken: parsed.accessToken,
        refreshToken:
          typeof parsed.refreshToken === "string" && parsed.refreshToken.length > 0
            ? parsed.refreshToken
            : null,
        expiresAt: parsed.expiresAt,
        scopes: parsed.scopes.filter((s): s is string => typeof s === "string"),
        email: parsed.email,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateGoogleOAuthEndpoint(raw: unknown, fallback: string, label: string): string {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string") {
    throw new GoogleOAuthError({
      code: "invalid_client",
      message: `Invalid ${label} in Google OAuth client configuration.`,
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new GoogleOAuthError({
      code: "invalid_client",
      message: `Invalid ${label} URL in Google OAuth client configuration.`,
    });
  }
  if (parsed.protocol !== "https:" || !ALLOWED_GOOGLE_OAUTH_HOSTS.has(parsed.hostname)) {
    throw new GoogleOAuthError({
      code: "invalid_client",
      message: `Unsupported ${label} host "${parsed.hostname}". Only official Google OAuth endpoints are allowed.`,
    });
  }
  return parsed.toString();
}

/**
 * Parses a Google Cloud Console Desktop OAuth `client_secret_*.json` or manual `{ clientId, clientSecret }`.
 * Rejects Web application OAuth clients with a clear, friendly error.
 */
export function parseGoogleClientJson(input: ParseGoogleClientInput): GoogleOAuthClientConfig {
  let candidate: unknown = input;

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new GoogleOAuthError({
        code: "invalid_client",
        message: "Paste or drop a Google Desktop OAuth JSON file, or enter a Client ID.",
      });
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      throw new GoogleOAuthError({
        code: "invalid_client",
        message:
          "The uploaded file is not valid JSON. Download a fresh client_secret_*.json from Google Cloud Console.",
      });
    }
  } else if (
    isRecord(input) &&
    typeof input.rawJson === "string" &&
    input.rawJson.trim().length > 0
  ) {
    return parseGoogleClientJson(input.rawJson);
  }

  if (!isRecord(candidate)) {
    throw new GoogleOAuthError({
      code: "invalid_client",
      message: "Invalid Google OAuth client JSON.",
    });
  }

  if (
    "web" in candidate &&
    candidate.web !== undefined &&
    candidate.web !== null &&
    !("installed" in candidate)
  ) {
    throw new GoogleOAuthError({
      code: "invalid_client",
      message:
        "This file is a Web application OAuth client. Create a Desktop app OAuth client in Google Cloud Console instead.",
    });
  }

  if (
    "installed" in candidate &&
    candidate.installed !== undefined &&
    candidate.installed !== null
  ) {
    if (!isRecord(candidate.installed)) {
      throw new GoogleOAuthError({
        code: "invalid_client",
        message: 'Malformed "installed" section in Google OAuth JSON.',
      });
    }
    const installed = candidate.installed;
    const rawClientId = typeof installed.client_id === "string" ? installed.client_id.trim() : "";
    if (!rawClientId) {
      throw new GoogleOAuthError({
        code: "invalid_client",
        message: 'Google OAuth JSON is missing "installed.client_id".',
      });
    }
    const rawClientSecret =
      typeof installed.client_secret === "string" ? installed.client_secret.trim() : "";
    const parsedAuthUri = validateGoogleOAuthEndpoint(
      installed.auth_uri,
      DEFAULT_AUTH_URI,
      "auth_uri",
    );
    const authUri =
      parsedAuthUri === "https://accounts.google.com/o/oauth2/auth"
        ? DEFAULT_AUTH_URI
        : parsedAuthUri;
    const tokenUri = validateGoogleOAuthEndpoint(
      installed.token_uri,
      DEFAULT_TOKEN_URI,
      "token_uri",
    );

    return {
      clientId: rawClientId,
      clientSecret: rawClientSecret,
      authUri,
      tokenUri,
    };
  }

  const manualClientId = typeof candidate.clientId === "string" ? candidate.clientId.trim() : "";
  const manualClientSecret =
    typeof candidate.clientSecret === "string" ? candidate.clientSecret.trim() : "";

  if (manualClientId) {
    return {
      clientId: manualClientId,
      clientSecret: manualClientSecret,
      authUri: DEFAULT_AUTH_URI,
      tokenUri: DEFAULT_TOKEN_URI,
    };
  }

  throw new GoogleOAuthError({
    code: "invalid_client",
    message:
      'Expected a Google Desktop OAuth JSON file (containing an "installed" object) or a manual Client ID.',
  });
}

function maskGoogleClientId(clientId: string): string {
  const trimmed = clientId.trim();
  if (trimmed.length <= 18) return "••••••••";
  return `${trimmed.slice(0, 10)}…${trimmed.slice(-14)}`;
}

function normalizeGoogleServices(raw?: ReadonlyArray<string>): ReadonlyArray<GoogleServiceId> {
  if (!raw || raw.length === 0) return [...GOOGLE_SERVICES];
  const allowed = new Set<string>(GOOGLE_SERVICES);
  const deduped: GoogleServiceId[] = [];
  for (const item of raw) {
    if (allowed.has(item) && !deduped.includes(item as GoogleServiceId)) {
      deduped.push(item as GoogleServiceId);
    }
  }
  return deduped.length > 0 ? deduped : [...GOOGLE_SERVICES];
}

function scopesForGoogleServices(
  services: ReadonlyArray<GoogleServiceId>,
  includeWrites: boolean,
): ReadonlyArray<string> {
  const scopes = new Set<string>([GOOGLE_USERINFO_EMAIL_SCOPE]);
  for (const service of services) {
    switch (service) {
      case "gmail":
        scopes.add(GMAIL_READONLY_SCOPE);
        if (includeWrites) {
          scopes.add(GMAIL_COMPOSE_SCOPE);
          scopes.add(GMAIL_SEND_SCOPE);
        }
        break;
      case "google-drive":
        scopes.add(DRIVE_READONLY_SCOPE);
        if (includeWrites) {
          scopes.add(DRIVE_FILE_SCOPE);
        }
        break;
      case "google-calendar":
        scopes.add(CALENDAR_READONLY_SCOPE);
        if (includeWrites) {
          scopes.add(CALENDAR_EVENTS_SCOPE);
        }
        break;
    }
  }
  return Array.from(scopes);
}

function evictExpiredStates(nowMs: number): void {
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= nowMs) {
      pendingStates.delete(key);
    }
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (oldestKey === undefined) break;
    pendingStates.delete(oldestKey);
  }
}

/** Consumes a pending OAuth state without exchanging a code (e.g., when Google returns `?error=...`). */
export function consumeGoogleOAuthState(state: string): boolean {
  return pendingStates.delete(state);
}

/** Clears all pending in-memory OAuth PKCE states (for deterministic tests). */
export function clearPendingGoogleOAuthStates(): void {
  pendingStates.clear();
}

const readGoogleOAuthClient = Effect.fn("GoogleOAuth.readClient")(function* (secrets: Secrets) {
  const raw = yield* secrets.get(GOOGLE_OAUTH_CLIENT_SECRET_NAME);
  if (Option.isNone(raw)) return undefined;
  return parseStoredClient(Redacted.value(raw.value));
});

export const saveGoogleOAuthClient = Effect.fn("GoogleOAuth.saveClient")(function* (
  secrets: Secrets,
  input: ParseGoogleClientInput,
) {
  const parsed = yield* Effect.try({
    try: () => parseGoogleClientJson(input),
    catch: (error) =>
      isGoogleOAuthError(error)
        ? error
        : new GoogleOAuthError({
            code: "invalid_client",
            message: error instanceof Error ? error.message : "Invalid Google OAuth client.",
          }),
  });

  yield* secrets.set(GOOGLE_OAUTH_CLIENT_SECRET_NAME, Redacted.make(encodeJson(parsed))).pipe(
    Effect.mapError(
      (error) =>
        new GoogleOAuthError({
          code: "storage_error",
          message: `Could not save Google OAuth client credentials: ${error.message}`,
        }),
    ),
  );

  return {
    client: parsed,
    clientIdHint: maskGoogleClientId(parsed.clientId),
  };
});

const readGoogleOAuthTokens = Effect.fn("GoogleOAuth.readTokens")(function* (secrets: Secrets) {
  const raw = yield* secrets.get(GOOGLE_OAUTH_TOKENS_SECRET_NAME);
  if (Option.isNone(raw)) return undefined;
  return parseStoredTokens(Redacted.value(raw.value));
});

export const getGoogleOAuthStatus = Effect.fn("GoogleOAuth.getStatus")(function* (
  secrets: Secrets,
) {
  const client = yield* readGoogleOAuthClient(secrets);
  const tokens = yield* readGoogleOAuthTokens(secrets);
  const scopes = tokens?.scopes ?? [];
  const includeWrites = scopes.some((scope) => GOOGLE_WRITE_SCOPES.has(scope));

  return {
    hasClient: client !== undefined,
    ...(client !== undefined ? { clientIdHint: maskGoogleClientId(client.clientId) } : {}),
    connected: tokens !== undefined,
    ...(tokens !== undefined ? { email: tokens.email } : {}),
    scopes,
    includeWrites,
    protection: secrets.protection,
  } satisfies GoogleOAuthStatus;
});

export const startGoogleOAuth = Effect.fn("GoogleOAuth.start")(function* (input: {
  readonly secrets: Secrets;
  readonly host: string;
  readonly services?: ReadonlyArray<string> | undefined;
  readonly includeWrites?: boolean | undefined;
  readonly now?: (() => number) | undefined;
}) {
  if (!/^127\.0\.0\.1:\d+$/.test(input.host)) {
    return yield* new GoogleOAuthError({
      code: "invalid_state",
      message: "Google OAuth callback must bind to a loopback 127.0.0.1:<port> host.",
    });
  }

  const client = yield* readGoogleOAuthClient(input.secrets);
  if (client === undefined) {
    return yield* new GoogleOAuthError({
      code: "missing_client",
      message:
        "Save your Google Desktop app OAuth client credentials before signing in with Google.",
    });
  }

  const nowMs = (input.now ?? Date.now)();
  evictExpiredStates(nowMs);

  const services = normalizeGoogleServices(input.services);
  const includeWrites = input.includeWrites === true;
  const scopes = scopesForGoogleServices(services, includeWrites);
  const state = NodeCrypto.randomBytes(32).toString("hex");
  const codeVerifier = NodeCrypto.randomBytes(32).toString("base64url");
  const codeChallenge = NodeCrypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const redirectUri = `http://${input.host}/api/localchat/oauth/google/callback`;

  pendingStates.set(state, {
    codeVerifier,
    redirectUri,
    services,
    includeWrites,
    expiresAt: nowMs + PKCE_STATE_TTL_MS,
  });

  const authUrl = new URL(DEFAULT_AUTH_URI);
  authUrl.searchParams.set("client_id", client.clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", scopes.join(" "));
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");

  return {
    authUrl: authUrl.toString(),
    redirectUri,
    state,
    scopes,
  } satisfies StartGoogleOAuthResult;
});

interface GoogleTokenEndpointResponse {
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly expires_in?: number;
  readonly scope?: string;
  readonly error?: string;
  readonly error_description?: string;
}

interface GoogleUserinfoResponse {
  readonly email?: string;
}

export const completeGoogleOAuth = Effect.fn("GoogleOAuth.complete")(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly secrets: Secrets;
  readonly events: Events;
  readonly state: string;
  readonly code: string;
  readonly fetchImpl?: GoogleFetch | undefined;
  readonly now?: (() => number) | undefined;
}) {
  const nowMs = (input.now ?? Date.now)();
  // Atomic single-use lookup and deletion: replays always fail even on expired or errored states.
  const entry = pendingStates.get(input.state);
  pendingStates.delete(input.state);
  evictExpiredStates(nowMs);

  if (entry === undefined) {
    return yield* new GoogleOAuthError({
      code: "invalid_state",
      message: "Invalid or already-used OAuth state. Start sign-in again from Local Chat.",
    });
  }

  if (entry.expiresAt <= nowMs) {
    return yield* new GoogleOAuthError({
      code: "expired_state",
      message: "This Google sign-in session expired. Start sign-in again from Local Chat.",
    });
  }

  const client = yield* readGoogleOAuthClient(input.secrets);
  if (client === undefined) {
    return yield* new GoogleOAuthError({
      code: "missing_client",
      message: "Google OAuth client credentials are missing. Re-upload client_secret_*.json.",
    });
  }

  const fetchFn = input.fetchImpl ?? getGoogleFetch();
  const form = new URLSearchParams({
    code: input.code,
    client_id: client.clientId,
    redirect_uri: entry.redirectUri,
    grant_type: "authorization_code",
    code_verifier: entry.codeVerifier,
  });
  if (client.clientSecret.length > 0) {
    form.set("client_secret", client.clientSecret);
  }

  const tokenPayload = yield* Effect.tryPromise({
    try: async () => {
      const response = await fetchFn(client.tokenUri, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: form.toString(),
      });
      const json = (await response.json().catch(() => ({}))) as GoogleTokenEndpointResponse;
      if (!response.ok || typeof json.access_token !== "string" || !json.access_token) {
        const detail =
          json.error_description ?? json.error ?? `Token endpoint returned HTTP ${response.status}`;
        throw new GoogleOAuthError({
          code: "token_exchange_failed",
          message: `Google token exchange failed: ${detail}`,
        });
      }
      return json;
    },
    catch: (error) =>
      isGoogleOAuthError(error)
        ? error
        : new GoogleOAuthError({
            code: "token_exchange_failed",
            message: `Google token exchange failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
  });

  const userinfo = yield* Effect.tryPromise({
    try: async () => {
      const response = await fetchFn(USERINFO_URI, {
        method: "GET",
        headers: {
          authorization: `Bearer ${tokenPayload.access_token!}`,
          accept: "application/json",
        },
      });
      const json = (await response.json().catch(() => ({}))) as GoogleUserinfoResponse;
      if (!response.ok || typeof json.email !== "string" || !json.email.trim()) {
        throw new GoogleOAuthError({
          code: "token_exchange_failed",
          message: `Could not fetch Google account email (HTTP ${response.status}).`,
        });
      }
      return json.email.trim();
    },
    catch: (error) =>
      isGoogleOAuthError(error)
        ? error
        : new GoogleOAuthError({
            code: "token_exchange_failed",
            message: `Could not fetch Google account profile: ${error instanceof Error ? error.message : String(error)}`,
          }),
  });

  const existingTokens = yield* readGoogleOAuthTokens(input.secrets);
  const scopes =
    typeof tokenPayload.scope === "string" && tokenPayload.scope.trim().length > 0
      ? tokenPayload.scope.trim().split(/\s+/)
      : [...scopesForGoogleServices(entry.services, entry.includeWrites)];
  const expiresInSec =
    typeof tokenPayload.expires_in === "number" && Number.isFinite(tokenPayload.expires_in)
      ? tokenPayload.expires_in
      : 3600;
  const refreshToken =
    typeof tokenPayload.refresh_token === "string" && tokenPayload.refresh_token.length > 0
      ? tokenPayload.refresh_token
      : (existingTokens?.refreshToken ?? null);

  const storedTokens: GoogleOAuthTokens = {
    accessToken: tokenPayload.access_token!,
    refreshToken,
    expiresAt: nowMs + expiresInSec * 1000,
    scopes,
    email: userinfo,
  };

  yield* input.secrets
    .set(GOOGLE_OAUTH_TOKENS_SECRET_NAME, Redacted.make(encodeJson(storedTokens)))
    .pipe(
      Effect.mapError(
        (error) =>
          new GoogleOAuthError({
            code: "storage_error",
            message: `Could not store encrypted Google OAuth tokens: ${error.message}`,
          }),
      ),
    );

  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const pluginConfig = encodeJson({
    scopes,
    includeWrites: entry.includeWrites,
  });

  for (const serviceId of entry.services) {
    yield* input.sql`INSERT INTO lc_plugins(id, kind, enabled, status, config, secret, account, error, updated_at)
      VALUES(${serviceId}, 'builtin', 1, 'ready', ${pluginConfig}, ${`plugin-${serviceId}`}, ${userinfo}, NULL, ${nowIso})
      ON CONFLICT(id) DO UPDATE SET
        enabled=1,
        status='ready',
        config=excluded.config,
        account=excluded.account,
        error=NULL,
        updated_at=excluded.updated_at`.pipe(
      Effect.mapError(
        (error) =>
          new GoogleOAuthError({
            code: "storage_error",
            message: `Could not update Google plugin state: ${error.message}`,
          }),
      ),
    );
  }

  yield* input.events.publish({ topic: "plugins" });

  return {
    email: userinfo,
    scopes,
    services: entry.services,
    includeWrites: entry.includeWrites,
  } satisfies CompleteGoogleOAuthResult;
});

export const getFreshGoogleAccessToken = Effect.fn("GoogleOAuth.getFreshAccessToken")(function* (
  secrets: Secrets,
  requiredScope?: string,
  options?: {
    readonly fetchImpl?: GoogleFetch | undefined;
    readonly now?: (() => number) | undefined;
  },
) {
  const tokenStatus = yield* secrets.status(GOOGLE_OAUTH_TOKENS_SECRET_NAME);
  if (tokenStatus === "key-mismatch") {
    return yield* new GoogleOAuthError({
      code: "disconnected",
      message:
        "Google credentials exist but could not be decrypted with the current OS key. Ask the user to reconnect Google in Plugins.",
    });
  }

  const tokens = yield* readGoogleOAuthTokens(secrets);
  if (tokens === undefined) {
    return yield* new GoogleOAuthError({
      code: "disconnected",
      message: "Google account is not connected. Ask the user to sign in to Google in Plugins.",
    });
  }

  if (requiredScope !== undefined && !tokens.scopes.includes(requiredScope)) {
    const isWriteScope = GOOGLE_WRITE_SCOPES.has(requiredScope);
    return yield* new GoogleOAuthError({
      code: "missing_scope",
      message: isWriteScope
        ? `Google is connected in read-only mode (missing ${requiredScope}). Ask the user to reconnect Google in Plugins with write actions enabled.`
        : `Google is missing permission ${requiredScope}. Ask the user to reconnect Google in Plugins and enable this service.`,
    });
  }

  const nowMs = (options?.now ?? Date.now)();
  if (tokens.expiresAt - nowMs > REFRESH_BUFFER_MS) {
    return {
      accessToken: tokens.accessToken,
      email: tokens.email,
      scopes: tokens.scopes,
    } satisfies GoogleAccessTokenResult;
  }

  if (!tokens.refreshToken) {
    return yield* new GoogleOAuthError({
      code: "refresh_failed",
      message:
        "Google access token expired and no refresh token is available. Ask the user to reconnect Google in Plugins.",
    });
  }

  const client = yield* readGoogleOAuthClient(secrets);
  if (client === undefined) {
    return yield* new GoogleOAuthError({
      code: "missing_client",
      message:
        "Google OAuth client credentials are missing, so the access token cannot be refreshed. Ask the user to reconnect Google in Plugins.",
    });
  }

  const fetchFn = options?.fetchImpl ?? getGoogleFetch();
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: tokens.refreshToken,
    client_id: client.clientId,
  });
  if (client.clientSecret.length > 0) {
    form.set("client_secret", client.clientSecret);
  }

  const refreshed = yield* Effect.tryPromise({
    try: async () => {
      const response = await fetchFn(client.tokenUri, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: form.toString(),
      });
      const json = (await response.json().catch(() => ({}))) as GoogleTokenEndpointResponse;
      if (!response.ok || typeof json.access_token !== "string" || !json.access_token) {
        const detail =
          json.error_description ??
          json.error ??
          `Refresh endpoint returned HTTP ${response.status}`;
        throw new GoogleOAuthError({
          code: "refresh_failed",
          message: `Google token refresh failed (${detail}). If your Google Cloud OAuth app is in Testing mode, tokens expire every 7 days. Ask the user to reconnect Google in Plugins.`,
        });
      }
      return json;
    },
    catch: (error) =>
      isGoogleOAuthError(error)
        ? error
        : new GoogleOAuthError({
            code: "refresh_failed",
            message: `Google token refresh failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
  });

  const expiresInSec =
    typeof refreshed.expires_in === "number" && Number.isFinite(refreshed.expires_in)
      ? refreshed.expires_in
      : 3600;
  const nextScopes =
    typeof refreshed.scope === "string" && refreshed.scope.trim().length > 0
      ? refreshed.scope.trim().split(/\s+/)
      : tokens.scopes;
  const nextTokens: GoogleOAuthTokens = {
    accessToken: refreshed.access_token!,
    refreshToken:
      typeof refreshed.refresh_token === "string" && refreshed.refresh_token.length > 0
        ? refreshed.refresh_token
        : tokens.refreshToken,
    expiresAt: nowMs + expiresInSec * 1000,
    scopes: nextScopes,
    email: tokens.email,
  };

  yield* secrets.set(GOOGLE_OAUTH_TOKENS_SECRET_NAME, Redacted.make(encodeJson(nextTokens))).pipe(
    Effect.mapError(
      (error) =>
        new GoogleOAuthError({
          code: "storage_error",
          message: `Could not persist refreshed Google tokens: ${error.message}`,
        }),
    ),
  );

  return {
    accessToken: nextTokens.accessToken,
    email: nextTokens.email,
    scopes: nextTokens.scopes,
  } satisfies GoogleAccessTokenResult;
});

export const disconnectGoogle = Effect.fn("GoogleOAuth.disconnect")(function* (
  sql: SqlClient.SqlClient,
  secrets: Secrets,
  options?: { readonly clearClient?: boolean | undefined },
) {
  yield* secrets.remove(GOOGLE_OAUTH_TOKENS_SECRET_NAME).pipe(
    Effect.mapError(
      (error) =>
        new GoogleOAuthError({
          code: "storage_error",
          message: `Could not remove stored Google OAuth tokens: ${error.message}`,
        }),
    ),
  );

  if (options?.clearClient === true) {
    yield* secrets.remove(GOOGLE_OAUTH_CLIENT_SECRET_NAME).pipe(
      Effect.mapError(
        (error) =>
          new GoogleOAuthError({
            code: "storage_error",
            message: `Could not remove stored Google OAuth client: ${error.message}`,
          }),
      ),
    );
  }

  const nowIso = DateTime.formatIso(yield* DateTime.now);
  for (const serviceId of GOOGLE_SERVICES) {
    yield* sql`UPDATE lc_plugins
      SET status='setup', enabled=0, account=NULL, error=NULL, config='{}', updated_at=${nowIso}
      WHERE id=${serviceId}`.pipe(
      Effect.mapError(
        (error) =>
          new GoogleOAuthError({
            code: "storage_error",
            message: `Could not reset Google plugin state: ${error.message}`,
          }),
      ),
    );
  }
});
