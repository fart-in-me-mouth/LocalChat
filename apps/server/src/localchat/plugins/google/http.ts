import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatRoute, readBody } from "../../http/guard.ts";
import {
  completeGoogleOAuth,
  consumeGoogleOAuthState,
  disconnectGoogle,
  getGoogleOAuthStatus,
  isGoogleOAuthError,
  saveGoogleOAuthClient,
  startGoogleOAuth,
} from "./oauth.ts";

const CALLBACK_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function callbackHtmlResponse(input: {
  readonly status: number;
  readonly heading: string;
  readonly body: string;
  readonly detail?: string | undefined;
  readonly ok: boolean;
}) {
  const accent = input.ok ? "#16a34a" : "#dc2626";
  const badge = input.ok ? "Connected" : "Sign-in not completed";
  const detailBlock =
    input.detail !== undefined && input.detail.length > 0
      ? `<p class="detail">${escapeHtml(input.detail)}</p>`
      : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.heading)}</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f1115;
      color: #f4f4f5;
      padding: 24px;
    }
    .card {
      max-width: 440px;
      width: 100%;
      background: #181b22;
      border: 1px solid #2a2f3a;
      border-radius: 14px;
      padding: 24px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
    }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      color: ${accent};
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid ${accent};
      border-radius: 999px;
      padding: 2px 10px;
      margin-bottom: 12px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 18px;
      line-height: 1.35;
    }
    p {
      margin: 0;
      font-size: 14px;
      line-height: 1.5;
      color: #c7cbd4;
    }
    .detail {
      margin-top: 12px;
      font-size: 12px;
      color: #9ca3af;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">${escapeHtml(badge)}</div>
    <h1>${escapeHtml(input.heading)}</h1>
    <p>${escapeHtml(input.body)}</p>
    ${detailBlock}
  </main>
</body>
</html>`;

  return HttpServerResponse.text(html, {
    status: input.status,
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      "content-security-policy": CALLBACK_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

function parseSearchParams(request: HttpServerRequest.HttpServerRequest): URLSearchParams {
  try {
    return new URL(request.url, "http://127.0.0.1").searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function oauthErrorResponse(error: unknown, fallbackStatus = 500) {
  if (isGoogleOAuthError(error)) {
    const status =
      error.code === "invalid_client" ||
      error.code === "missing_client" ||
      error.code === "invalid_state" ||
      error.code === "expired_state"
        ? 400
        : error.code === "storage_error"
          ? 500
          : 502;
    return HttpServerResponse.jsonUnsafe({ error: error.message, code: error.code }, { status });
  }
  const message = error instanceof Error ? error.message : "Google OAuth request failed.";
  return HttpServerResponse.jsonUnsafe({ error: message }, { status: fallbackStatus });
}

const statusRoute = localChatRoute(
  "GET",
  "/api/localchat/oauth/google/status",
  Effect.gen(function* () {
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const status = yield* getGoogleOAuthStatus(secrets);
    return HttpServerResponse.jsonUnsafe(status);
  }),
  { vault: "refuse" },
);

const ClientBody = Schema.Struct({
  rawJson: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32_000))),
  clientId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  clientSecret: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
});

const clientRoute = localChatRoute(
  "POST",
  "/api/localchat/oauth/google/client",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(ClientBody));
    if (body._tag === "Failure") return body.failure;

    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const saved = yield* Effect.result(
      saveGoogleOAuthClient(secrets, {
        ...(body.success.rawJson !== undefined ? { rawJson: body.success.rawJson } : {}),
        ...(body.success.clientId !== undefined ? { clientId: body.success.clientId } : {}),
        ...(body.success.clientSecret !== undefined
          ? { clientSecret: body.success.clientSecret }
          : {}),
      }),
    );
    if (saved._tag === "Failure") return oauthErrorResponse(saved.failure);

    yield* events.publish({ topic: "plugins" });
    return HttpServerResponse.jsonUnsafe({
      ok: true,
      hasClient: true,
      clientIdHint: saved.success.clientIdHint,
    });
  }),
  { vault: "refuse" },
);

const StartBody = Schema.Struct({
  services: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(Schema.isMaxLength(10)),
  ),
  includeWrites: Schema.optionalKey(Schema.Boolean),
});

const startRoute = localChatRoute(
  "POST",
  "/api/localchat/oauth/google/start",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(StartBody));
    if (body._tag === "Failure") return body.failure;

    const request = yield* HttpServerRequest.HttpServerRequest;
    const host = request.headers.host;
    if (host === undefined) {
      return HttpServerResponse.jsonUnsafe({ error: "Missing Host header." }, { status: 400 });
    }

    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const started = yield* Effect.result(
      startGoogleOAuth({
        secrets,
        host,
        ...(body.success.services !== undefined ? { services: body.success.services } : {}),
        ...(body.success.includeWrites !== undefined
          ? { includeWrites: body.success.includeWrites }
          : {}),
      }),
    );
    if (started._tag === "Failure") return oauthErrorResponse(started.failure);

    return HttpServerResponse.jsonUnsafe({
      authUrl: started.success.authUrl,
      redirectUri: started.success.redirectUri,
    });
  }),
  { vault: "refuse" },
);

const callbackRoute = localChatRoute(
  "GET",
  "/api/localchat/oauth/google/callback",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = parseSearchParams(request);
    const state = params.get("state") ?? "";
    const code = params.get("code") ?? "";
    const oauthError = params.get("error");
    const oauthErrorDesc = params.get("error_description");

    if (oauthError !== null && oauthError.length > 0) {
      if (state.length > 0) {
        consumeGoogleOAuthState(state);
      }
      const detail = oauthErrorDesc ? `${oauthError}: ${oauthErrorDesc}` : oauthError;
      return callbackHtmlResponse({
        status: 400,
        heading: "Google sign-in was cancelled",
        body: "Local Chat was not connected to your Google account. You can close this tab and try again.",
        detail,
        ok: false,
      });
    }

    if (!state || !code) {
      return callbackHtmlResponse({
        status: 400,
        heading: "Invalid Google OAuth callback",
        body: "Missing authorization state or code. Return to Local Chat and start sign-in again.",
        ok: false,
      });
    }

    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const completed = yield* Effect.result(
      completeGoogleOAuth({
        sql,
        secrets,
        events,
        state,
        code,
      }),
    );

    if (completed._tag === "Failure") {
      return callbackHtmlResponse({
        status: 400,
        heading: "Could not complete Google sign-in",
        body: completed.failure.message,
        ok: false,
      });
    }

    return callbackHtmlResponse({
      status: 200,
      heading: "Connected to Local Chat. You can close this tab.",
      body: `Signed in as ${completed.success.email}. Your tokens are encrypted locally.`,
      ok: true,
    });
  }),
  { unauthenticated: true, vault: "refuse", loopbackOnly: true },
);

const DisconnectBody = Schema.Struct({
  clearClient: Schema.optionalKey(Schema.Boolean),
});

const disconnectRoute = localChatRoute(
  "POST",
  "/api/localchat/oauth/google/disconnect",
  Effect.gen(function* () {
    const parsed = yield* Effect.result(readBody(DisconnectBody));
    const clearClient = parsed._tag === "Success" ? parsed.success.clearClient === true : false;

    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const result = yield* Effect.result(disconnectGoogle(sql, secrets, { clearClient }));
    if (result._tag === "Failure") return oauthErrorResponse(result.failure);

    yield* events.publish({ topic: "plugins" });
    return HttpServerResponse.jsonUnsafe({ ok: true });
  }),
  { vault: "refuse" },
);

export const googleHttpLayer = Layer.mergeAll(
  statusRoute,
  clientRoute,
  startRoute,
  callbackRoute,
  disconnectRoute,
);
