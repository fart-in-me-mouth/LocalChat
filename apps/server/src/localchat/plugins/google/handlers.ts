// @effect-diagnostics nodeBuiltinImport:off -- randomBytes generates RFC 2046 multipart upload boundaries.
import * as NodeCrypto from "node:crypto";

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { isPluginEnabled } from "../../../persistence/LocalChatPlugins.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import * as LocalChatToolContext from "../../mcp/LocalChatToolContext.ts";
import { extractReadableHtml } from "../../net/safeFetch.ts";
import {
  CALENDAR_EVENTS_SCOPE,
  CALENDAR_READONLY_SCOPE,
  DRIVE_FILE_SCOPE,
  DRIVE_READONLY_SCOPE,
  GMAIL_COMPOSE_SCOPE,
  GMAIL_READONLY_SCOPE,
  GMAIL_SEND_SCOPE,
  type GoogleOAuthError,
  getFreshGoogleAccessToken,
  getGoogleFetch,
  isGoogleOAuthError,
} from "./oauth.ts";
import { GoogleToolkit } from "./tools.ts";

const MAX_TOOL_JSON_BYTES = 7_500;
const MAX_DRIVE_READ_JSON_BYTES = 7_000;

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3/calendars/primary";

const encodeJson = (value: unknown) => JSON.stringify(value);
const jsonByteLength = (value: unknown) => Buffer.byteLength(encodeJson(value), "utf8");
const isMcpFailure = Schema.is(OrchestratorMcpFailure);

function cleanText(value: string, maxLen: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeMimeHeaderValue(value: string): string {
  const sanitized = sanitizeHeaderValue(value);
  if (/^[\x20-\x7e]*$/.test(sanitized)) return sanitized;
  return `=?UTF-8?B?${Buffer.from(sanitized, "utf8").toString("base64")}?=`;
}

function buildRawRfc2822Email(input: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly cc?: string | undefined;
  readonly bcc?: string | undefined;
}): string {
  const headers: string[] = [
    `To: ${sanitizeHeaderValue(input.to)}`,
    ...(input.cc && input.cc.trim().length > 0 ? [`Cc: ${sanitizeHeaderValue(input.cc)}`] : []),
    ...(input.bcc && input.bcc.trim().length > 0 ? [`Bcc: ${sanitizeHeaderValue(input.bcc)}`] : []),
    `Subject: ${encodeMimeHeaderValue(input.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
  ];
  const normalizedBody = input.body.replace(/\r?\n/g, "\r\n");
  const rawMessage = `${headers.join("\r\n")}\r\n\r\n${normalizedBody}`;
  return Buffer.from(rawMessage, "utf8").toString("base64url");
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function mapOAuthErrorToMcp(error: GoogleOAuthError): OrchestratorMcpFailure {
  const code =
    error.code === "disconnected" ||
    error.code === "missing_scope" ||
    error.code === "missing_client"
      ? ("capability_denied" as const)
      : ("orchestration_error" as const);
  return new OrchestratorMcpFailure({ code, message: error.message });
}

const requireEnabledGooglePlugin = (sql: SqlClient.SqlClient, id: string, label: string) =>
  isPluginEnabled(sql, id).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `Could not check whether ${label} is enabled.`,
        }),
    ),
    Effect.filterOrFail(
      (enabled) => enabled,
      () =>
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `${label} plugin is turned off. Ask the user to enable and connect ${label} in Plugins.`,
        }),
    ),
  );

const requireGoogleToken = (
  secrets: LocalChatSecrets.LocalChatSecrets["Service"],
  requiredScope: string,
) =>
  getFreshGoogleAccessToken(secrets, requiredScope).pipe(
    Effect.mapError((error) =>
      isGoogleOAuthError(error)
        ? mapOAuthErrorToMcp(error)
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not obtain a Google access token.",
          }),
    ),
  );

interface GoogleApiErrorEnvelope {
  readonly error?: {
    readonly code?: number;
    readonly message?: string;
    readonly status?: string;
  };
}

function googleApiFailure(
  serviceLabel: string,
  status: number,
  detail: string,
): OrchestratorMcpFailure {
  const code =
    status === 401 || status === 403
      ? ("capability_denied" as const)
      : status === 400 || status === 404
        ? ("invalid_request" as const)
        : ("orchestration_error" as const);
  return new OrchestratorMcpFailure({
    code,
    message: `${serviceLabel} API error (HTTP ${status}): ${detail}`,
  });
}

async function performGoogleFetchJson<T>(
  serviceLabel: string,
  accessToken: string,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${accessToken}`);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const fetchFn = getGoogleFetch();
  const response = await fetchFn(url, { ...init, headers });
  const text = await response.text();
  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  if (!response.ok) {
    const envelope = parsed as GoogleApiErrorEnvelope | undefined;
    const detail = envelope?.error?.message ?? (text.slice(0, 240) || `HTTP ${response.status}`);
    throw googleApiFailure(serviceLabel, response.status, detail);
  }
  return (parsed ?? {}) as T;
}

async function performGoogleFetchText(
  serviceLabel: string,
  accessToken: string,
  url: string,
): Promise<string> {
  const fetchFn = getGoogleFetch();
  const response = await fetchFn(url, {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
    },
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = text.slice(0, 240) || `HTTP ${response.status}`;
    try {
      const envelope = JSON.parse(text) as GoogleApiErrorEnvelope;
      if (envelope.error?.message) detail = envelope.error.message;
    } catch {
      // keep text fallback
    }
    throw googleApiFailure(serviceLabel, response.status, detail);
  }
  return text;
}

async function performGoogleFetchEmpty(
  serviceLabel: string,
  accessToken: string,
  url: string,
  init: RequestInit,
): Promise<void> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${accessToken}`);
  const fetchFn = getGoogleFetch();
  const response = await fetchFn(url, { ...init, headers });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let detail = text.slice(0, 240) || `HTTP ${response.status}`;
    try {
      const envelope = JSON.parse(text) as GoogleApiErrorEnvelope;
      if (envelope.error?.message) detail = envelope.error.message;
    } catch {
      // keep text fallback
    }
    throw googleApiFailure(serviceLabel, response.status, detail);
  }
}

function googleFetchJson<T>(
  serviceLabel: string,
  accessToken: string,
  url: string,
  init: RequestInit = {},
): Effect.Effect<T, OrchestratorMcpFailure> {
  return Effect.tryPromise({
    try: () => performGoogleFetchJson<T>(serviceLabel, accessToken, url, init),
    catch: (error) =>
      isMcpFailure(error)
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `${serviceLabel} request failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
  });
}

function googleFetchText(
  serviceLabel: string,
  accessToken: string,
  url: string,
): Effect.Effect<string, OrchestratorMcpFailure> {
  return Effect.tryPromise({
    try: () => performGoogleFetchText(serviceLabel, accessToken, url),
    catch: (error) =>
      isMcpFailure(error)
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `${serviceLabel} request failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
  });
}

function googleFetchEmpty(
  serviceLabel: string,
  accessToken: string,
  url: string,
  init: RequestInit,
): Effect.Effect<void, OrchestratorMcpFailure> {
  return Effect.tryPromise({
    try: () => performGoogleFetchEmpty(serviceLabel, accessToken, url, init),
    catch: (error) =>
      isMcpFailure(error)
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `${serviceLabel} request failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
  });
}

interface GmailHeader {
  readonly name?: string;
  readonly value?: string;
}

interface GmailMimePart {
  readonly mimeType?: string;
  readonly body?: { readonly data?: string; readonly size?: number };
  readonly headers?: ReadonlyArray<GmailHeader>;
  readonly parts?: ReadonlyArray<GmailMimePart>;
}

interface GmailMessageResource {
  readonly id?: string;
  readonly threadId?: string;
  readonly snippet?: string;
  readonly payload?: GmailMimePart;
}

function headerValue(headers: ReadonlyArray<GmailHeader> | undefined, name: string): string {
  if (!headers) return "";
  const lower = name.toLowerCase();
  const found = headers.find((h) => h.name?.toLowerCase() === lower);
  return found?.value ?? "";
}

function decodeBase64UrlUtf8(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

function collectGmailBodies(
  part: GmailMimePart | undefined,
  plainParts: string[],
  htmlParts: string[],
): void {
  if (!part) return;
  const mime = (part.mimeType ?? "").toLowerCase();
  if (part.body?.data) {
    if (mime === "text/plain" || mime === "") {
      plainParts.push(decodeBase64UrlUtf8(part.body.data));
    } else if (mime === "text/html") {
      htmlParts.push(decodeBase64UrlUtf8(part.body.data));
    }
  }
  if (part.parts) {
    for (const child of part.parts) {
      collectGmailBodies(child, plainParts, htmlParts);
    }
  }
}

function extractGmailBodyText(message: GmailMessageResource): string {
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  collectGmailBodies(message.payload, plainParts, htmlParts);

  if (plainParts.length > 0) {
    return plainParts.join("\n\n").replace(/\r\n?/g, "\n").trim();
  }
  if (htmlParts.length > 0) {
    return htmlParts
      .map((html) => extractReadableHtml(html).text)
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }
  return (message.snippet ?? "").trim();
}

function capArrayToBudget<T>(
  items: ReadonlyArray<T>,
  buildPayload: (kept: ReadonlyArray<T>, truncated: boolean) => unknown,
  maxBytes = MAX_TOOL_JSON_BYTES,
): { readonly kept: ReadonlyArray<T>; readonly truncated: boolean } {
  const kept: T[] = [];
  let truncated = false;
  for (const item of items) {
    const next = [...kept, item];
    if (jsonByteLength(buildPayload(next, true)) > maxBytes) {
      truncated = true;
      break;
    }
    kept.push(item);
  }
  return { kept, truncated };
}

function isReadableDriveTextMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return (
    lower.startsWith("text/") ||
    lower === "application/json" ||
    lower === "application/xml" ||
    lower === "application/javascript" ||
    lower === "application/x-javascript" ||
    lower === "application/x-yaml" ||
    lower === "application/yaml"
  );
}

function driveExportMime(mimeType: string): string | null {
  switch (mimeType) {
    case "application/vnd.google-apps.document":
      return "text/plain";
    case "application/vnd.google-apps.spreadsheet":
      return "text/csv";
    case "application/vnd.google-apps.presentation":
      return "text/plain";
    default:
      return null;
  }
}

function formatCalendarBoundary(boundary?: {
  readonly dateTime?: string;
  readonly date?: string;
}): string {
  return boundary?.dateTime ?? boundary?.date ?? "";
}

interface DriveFileApiItem {
  readonly id?: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly modifiedTime?: string;
  readonly webViewLink?: string;
}

interface CalendarEventApiItem {
  readonly id?: string;
  readonly summary?: string;
  readonly start?: { readonly dateTime?: string; readonly date?: string };
  readonly end?: { readonly dateTime?: string; readonly date?: string };
  readonly location?: string;
  readonly attendees?: ReadonlyArray<unknown>;
  readonly htmlLink?: string;
}

const googleHandlers = McpToolAccess.toLayer(GoogleToolkit, {
  lc_gmail_search: McpToolAccess.localChat(({ query, maxResults }) =>
    Effect.gen(function* () {
      yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      yield* requireEnabledGooglePlugin(sql, "gmail", "Gmail");
      const token = yield* requireGoogleToken(secrets, GMAIL_READONLY_SCOPE);

      const cap = Math.min(maxResults ?? 10, 20);
      const listUrl = `${GMAIL_API_BASE}/messages?q=${encodeURIComponent(query)}&maxResults=${cap}`;
      const listResp = yield* googleFetchJson<{
        readonly messages?: ReadonlyArray<{ readonly id?: string; readonly threadId?: string }>;
      }>("Gmail", token.accessToken, listUrl);

      const ids = (listResp.messages ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
        .slice(0, cap);

      const summaries: Array<{
        readonly id: string;
        readonly threadId: string;
        readonly from: string;
        readonly subject: string;
        readonly date: string;
        readonly snippet: string;
      }> = [];

      for (const id of ids) {
        const metaUrl = `${GMAIL_API_BASE}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
        const msg = yield* googleFetchJson<GmailMessageResource>(
          "Gmail",
          token.accessToken,
          metaUrl,
        );
        summaries.push({
          id: msg.id ?? id,
          threadId: msg.threadId ?? "",
          from: cleanText(headerValue(msg.payload?.headers, "From"), 140),
          subject: cleanText(headerValue(msg.payload?.headers, "Subject"), 180),
          date: cleanText(headerValue(msg.payload?.headers, "Date"), 80),
          snippet: cleanText(msg.snippet ?? "", 220),
        });
      }

      const capped = capArrayToBudget(summaries, (kept, truncated) => ({
        messages: kept,
        resultCount: kept.length,
        truncated,
      }));

      return {
        messages: capped.kept,
        resultCount: capped.kept.length,
        truncated: capped.truncated,
      };
    }),
  ),

  lc_gmail_read: McpToolAccess.localChat(({ messageId, maxChars }) =>
    Effect.gen(function* () {
      yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      yield* requireEnabledGooglePlugin(sql, "gmail", "Gmail");
      const token = yield* requireGoogleToken(secrets, GMAIL_READONLY_SCOPE);

      const url = `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?format=full`;
      const msg = yield* googleFetchJson<GmailMessageResource>("Gmail", token.accessToken, url);

      const fullBody = extractGmailBodyText(msg);
      const totalChars = fullBody.length;
      const from = cleanText(headerValue(msg.payload?.headers, "From"), 200);
      const to = cleanText(headerValue(msg.payload?.headers, "To"), 300);
      const ccRaw = cleanText(headerValue(msg.payload?.headers, "Cc"), 300);
      const subject = cleanText(headerValue(msg.payload?.headers, "Subject"), 300);
      const date = cleanText(headerValue(msg.payload?.headers, "Date"), 100);

      let limit = Math.min(maxChars ?? 5500, 6500);
      let body = fullBody.slice(0, limit);
      const build = (candidateBody: string) => ({
        id: msg.id ?? messageId,
        threadId: msg.threadId ?? "",
        from,
        to,
        ...(ccRaw.length > 0 ? { cc: ccRaw } : {}),
        subject,
        date,
        body: candidateBody,
        totalChars,
        truncated: candidateBody.length < totalChars,
      });

      while (body.length > 0 && jsonByteLength(build(body)) > MAX_TOOL_JSON_BYTES) {
        limit = Math.floor(body.length * 0.85);
        body = fullBody.slice(0, limit);
      }

      return build(body);
    }),
  ),

  lc_drive_search: McpToolAccess.localChat(({ query, mimeType, maxResults }) =>
    Effect.gen(function* () {
      yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      yield* requireEnabledGooglePlugin(sql, "google-drive", "Google Drive");
      const token = yield* requireGoogleToken(secrets, DRIVE_READONLY_SCOPE);

      const cap = Math.min(maxResults ?? 15, 25);
      const escapedQuery = escapeDriveQueryLiteral(query);
      const clauses = [
        "trashed = false",
        `(name contains '${escapedQuery}' or fullText contains '${escapedQuery}')`,
      ];
      if (mimeType !== undefined && mimeType.trim().length > 0) {
        clauses.push(`mimeType = '${escapeDriveQueryLiteral(mimeType.trim())}'`);
      }
      const q = clauses.join(" and ");
      const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&pageSize=${cap}&fields=${encodeURIComponent("files(id,name,mimeType,modifiedTime,webViewLink)")}&orderBy=${encodeURIComponent("modifiedTime desc")}`;

      const resp = yield* googleFetchJson<{
        readonly files?: ReadonlyArray<DriveFileApiItem>;
      }>("Google Drive", token.accessToken, url);

      const items = (resp.files ?? []).map((f) => ({
        id: f.id ?? "",
        name: cleanText(f.name ?? "", 180),
        mimeType: f.mimeType ?? "",
        modifiedTime: f.modifiedTime ?? "",
        webViewLink: f.webViewLink ?? "",
      }));

      const capped = capArrayToBudget(items, (kept, truncated) => ({
        files: kept,
        truncated,
      }));

      return {
        files: capped.kept,
        truncated: capped.truncated,
      };
    }),
  ),

  lc_drive_list: McpToolAccess.localChat(({ folderId, maxResults }) =>
    Effect.gen(function* () {
      yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      yield* requireEnabledGooglePlugin(sql, "google-drive", "Google Drive");
      const token = yield* requireGoogleToken(secrets, DRIVE_READONLY_SCOPE);

      const cap = Math.min(maxResults ?? 15, 25);
      const clauses = ["trashed = false"];
      if (folderId !== undefined && folderId.trim().length > 0) {
        clauses.push(`'${escapeDriveQueryLiteral(folderId.trim())}' in parents`);
      }
      const q = clauses.join(" and ");
      const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&pageSize=${cap}&fields=${encodeURIComponent("files(id,name,mimeType,modifiedTime,webViewLink)")}&orderBy=${encodeURIComponent("modifiedTime desc")}`;

      const resp = yield* googleFetchJson<{
        readonly files?: ReadonlyArray<DriveFileApiItem>;
      }>("Google Drive", token.accessToken, url);

      const items = (resp.files ?? []).map((f) => ({
        id: f.id ?? "",
        name: cleanText(f.name ?? "", 180),
        mimeType: f.mimeType ?? "",
        modifiedTime: f.modifiedTime ?? "",
        webViewLink: f.webViewLink ?? "",
      }));

      const capped = capArrayToBudget(items, (kept, truncated) => ({
        files: kept,
        truncated,
      }));

      return {
        files: capped.kept,
        truncated: capped.truncated,
      };
    }),
  ),

  lc_drive_read: McpToolAccess.localChat(({ fileId, offset, maxChars }) =>
    Effect.gen(function* () {
      yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      yield* requireEnabledGooglePlugin(sql, "google-drive", "Google Drive");
      const token = yield* requireGoogleToken(secrets, DRIVE_READONLY_SCOPE);

      const metaUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent("id,name,mimeType,webViewLink")}`;
      const meta = yield* googleFetchJson<DriveFileApiItem>(
        "Google Drive",
        token.accessToken,
        metaUrl,
      );

      const mimeType = meta.mimeType ?? "";
      const exportMime = driveExportMime(mimeType);
      let fullText: string;

      if (exportMime !== null) {
        const exportUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`;
        fullText = yield* googleFetchText("Google Drive", token.accessToken, exportUrl);
      } else if (isReadableDriveTextMime(mimeType)) {
        const mediaUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
        fullText = yield* googleFetchText("Google Drive", token.accessToken, mediaUrl);
      } else {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Cannot directly read Google Drive file "${meta.name ?? fileId}" with MIME type "${mimeType}". Supported types: Google Docs, Sheets, Slides, and text/JSON files.`,
        });
      }

      const totalChars = fullText.length;
      const start = Math.min(offset ?? 0, totalChars);
      let limit = Math.min(maxChars ?? 6000, 6500);
      let content = fullText.slice(start, start + limit);

      const build = (slice: string) => ({
        fileId: meta.id ?? fileId,
        name: cleanText(meta.name ?? "", 180),
        mimeType,
        content: slice,
        totalChars,
        nextOffset: start + slice.length < totalChars ? start + slice.length : null,
        ...(meta.webViewLink ? { webViewLink: meta.webViewLink } : {}),
      });

      while (content.length > 0 && jsonByteLength(build(content)) > MAX_DRIVE_READ_JSON_BYTES) {
        limit = Math.floor(content.length * 0.85);
        content = fullText.slice(start, start + limit);
      }

      return build(content);
    }),
  ),

  lc_calendar_list_events: McpToolAccess.localChat(({ timeMin, timeMax, query, maxResults }) =>
    Effect.gen(function* () {
      yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      yield* requireEnabledGooglePlugin(sql, "google-calendar", "Google Calendar");
      const token = yield* requireGoogleToken(secrets, CALENDAR_READONLY_SCOPE);

      const cap = Math.min(maxResults ?? 15, 30);
      const params = new URLSearchParams({
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: String(cap),
      });
      if (timeMin !== undefined) params.set("timeMin", timeMin);
      if (timeMax !== undefined) params.set("timeMax", timeMax);
      if (query !== undefined) params.set("q", query);

      const url = `${CALENDAR_API_BASE}/events?${params.toString()}`;
      const resp = yield* googleFetchJson<{
        readonly items?: ReadonlyArray<CalendarEventApiItem>;
      }>("Google Calendar", token.accessToken, url);

      const events = (resp.items ?? []).map((ev) => ({
        id: ev.id ?? "",
        summary: cleanText(ev.summary ?? "(No title)", 180),
        start: formatCalendarBoundary(ev.start),
        end: formatCalendarBoundary(ev.end),
        location: cleanText(ev.location ?? "", 160),
        attendeesCount: Array.isArray(ev.attendees) ? ev.attendees.length : 0,
        htmlLink: ev.htmlLink ?? "",
      }));

      const capped = capArrayToBudget(events, (kept, truncated) => ({
        events: kept,
        truncated,
      }));

      return {
        events: capped.kept,
        truncated: capped.truncated,
      };
    }),
  ),

  lc_gmail_draft: McpToolAccess.localChat(({ to, subject, body }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;

      yield* requireEnabledGooglePlugin(sql, "gmail", "Gmail");

      const decision = yield* confirm.request({
        threadId: context.threadId,
        plugin: "gmail",
        tool: "lc_gmail_draft",
        title: "Create Gmail draft?",
        summary: `To: ${sanitizeHeaderValue(to)} (${sanitizeHeaderValue(subject)})`,
        details: {
          to: sanitizeHeaderValue(to),
          subject: sanitizeHeaderValue(subject),
          bodyPreview: body.slice(0, 800),
          bodyLength: body.length,
        },
      });
      if (decision !== "accepted") {
        return {
          status: decision,
          message:
            decision === "declined"
              ? "User declined creating the Gmail draft. No draft was created."
              : "Confirmation expired before creating the Gmail draft. No draft was created.",
        };
      }

      const token = yield* requireGoogleToken(secrets, GMAIL_COMPOSE_SCOPE);
      const raw = buildRawRfc2822Email({ to, subject, body });
      const created = yield* googleFetchJson<{
        readonly id?: string;
        readonly message?: { readonly id?: string };
      }>("Gmail", token.accessToken, `${GMAIL_API_BASE}/drafts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeJson({ message: { raw } }),
      });

      return {
        status: "created" as const,
        ...(created.id ? { draftId: created.id } : {}),
        ...(created.message?.id ? { messageId: created.message.id } : {}),
        message: `Draft created for ${sanitizeHeaderValue(to)}.`,
      };
    }),
  ),

  lc_gmail_send: McpToolAccess.localChat(({ to, subject, body, cc, bcc }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;

      yield* requireEnabledGooglePlugin(sql, "gmail", "Gmail");

      const cleanTo = sanitizeHeaderValue(to);
      const cleanSubject = sanitizeHeaderValue(subject);
      const cleanCc = cc ? sanitizeHeaderValue(cc) : undefined;
      const cleanBcc = bcc ? sanitizeHeaderValue(bcc) : undefined;

      const decision = yield* confirm.request({
        threadId: context.threadId,
        plugin: "gmail",
        tool: "lc_gmail_send",
        title: "Send email via Gmail?",
        summary: `To: ${cleanTo} (${cleanSubject})`,
        details: {
          to: cleanTo,
          ...(cleanCc ? { cc: cleanCc } : {}),
          ...(cleanBcc ? { bcc: cleanBcc } : {}),
          subject: cleanSubject,
          body,
        },
      });
      if (decision !== "accepted") {
        return {
          status: decision,
          message:
            decision === "declined"
              ? "User declined sending the email. No email was sent."
              : "Confirmation expired before sending the email. No email was sent.",
        };
      }

      const token = yield* requireGoogleToken(secrets, GMAIL_SEND_SCOPE);
      const raw = buildRawRfc2822Email({
        to: cleanTo,
        subject: cleanSubject,
        body,
        cc: cleanCc,
        bcc: cleanBcc,
      });
      const sent = yield* googleFetchJson<{
        readonly id?: string;
        readonly threadId?: string;
      }>("Gmail", token.accessToken, `${GMAIL_API_BASE}/messages/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeJson({ raw }),
      });

      return {
        status: "sent" as const,
        ...(sent.id ? { messageId: sent.id } : {}),
        ...(sent.threadId ? { threadId: sent.threadId } : {}),
        message: `Email sent to ${cleanTo}.`,
      };
    }),
  ),

  lc_drive_create_doc: McpToolAccess.localChat(({ title, content }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;

      yield* requireEnabledGooglePlugin(sql, "google-drive", "Google Drive");

      const decision = yield* confirm.request({
        threadId: context.threadId,
        plugin: "google-drive",
        tool: "lc_drive_create_doc",
        title: "Create Google Doc?",
        summary: `"${cleanText(title, 120)}" (${content.length} chars)`,
        details: {
          title,
          contentLength: content.length,
          contentPreview: content.slice(0, 800),
        },
      });
      if (decision !== "accepted") {
        return {
          status: decision,
          message:
            decision === "declined"
              ? "User declined creating the Google Doc. No document was created."
              : "Confirmation expired before creating the Google Doc. No document was created.",
        };
      }

      const token = yield* requireGoogleToken(secrets, DRIVE_FILE_SCOPE);
      const boundary = `localchat_drive_${NodeCrypto.randomBytes(12).toString("hex")}`;
      const metadata = encodeJson({
        name: title,
        mimeType: "application/vnd.google-apps.document",
      });
      const multipartBody = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        metadata,
        `--${boundary}`,
        "Content-Type: text/plain; charset=UTF-8",
        "",
        content,
        `--${boundary}--`,
      ].join("\r\n");

      const uploadUrl = `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent("id,name,mimeType,webViewLink")}`;
      const created = yield* googleFetchJson<DriveFileApiItem>(
        "Google Drive",
        token.accessToken,
        uploadUrl,
        {
          method: "POST",
          headers: {
            "content-type": `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        },
      );

      return {
        status: "created" as const,
        ...(created.id ? { fileId: created.id } : {}),
        ...(created.name ? { name: created.name } : {}),
        ...(created.webViewLink ? { webViewLink: created.webViewLink } : {}),
        message: `Created Google Doc "${created.name ?? title}".`,
      };
    }),
  ),

  lc_calendar_create_event: McpToolAccess.localChat(
    ({ summary, startIso, endIso, description, location, attendees }) =>
      Effect.gen(function* () {
        const context = yield* LocalChatToolContext.requireNetwork;
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;
        const confirm = yield* LocalChatConfirm.LocalChatConfirm;

        yield* requireEnabledGooglePlugin(sql, "google-calendar", "Google Calendar");

        const decision = yield* confirm.request({
          threadId: context.threadId,
          plugin: "google-calendar",
          tool: "lc_calendar_create_event",
          title: "Create Google Calendar event?",
          summary: `${cleanText(summary, 120)} (${startIso} – ${endIso})`,
          details: {
            summary,
            startIso,
            endIso,
            ...(description !== undefined ? { description } : {}),
            ...(location !== undefined ? { location } : {}),
            ...(attendees !== undefined ? { attendees } : {}),
          },
        });
        if (decision !== "accepted") {
          return {
            status: decision,
            message:
              decision === "declined"
                ? "User declined creating the calendar event. No event was created."
                : "Confirmation expired before creating the calendar event. No event was created.",
          };
        }

        const token = yield* requireGoogleToken(secrets, CALENDAR_EVENTS_SCOPE);
        const body: Record<string, unknown> = {
          summary,
          start: { dateTime: startIso },
          end: { dateTime: endIso },
          ...(description !== undefined ? { description } : {}),
          ...(location !== undefined ? { location } : {}),
          ...(attendees !== undefined && attendees.length > 0
            ? { attendees: attendees.map((email) => ({ email })) }
            : {}),
        };

        const created = yield* googleFetchJson<CalendarEventApiItem>(
          "Google Calendar",
          token.accessToken,
          `${CALENDAR_API_BASE}/events`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: encodeJson(body),
          },
        );

        return {
          status: "created" as const,
          ...(created.id ? { eventId: created.id } : {}),
          ...(created.htmlLink ? { htmlLink: created.htmlLink } : {}),
          message: `Created calendar event "${summary}".`,
        };
      }),
  ),

  lc_calendar_update_event: McpToolAccess.localChat(
    ({ eventId, summary, startIso, endIso, description, location }) =>
      Effect.gen(function* () {
        const context = yield* LocalChatToolContext.requireNetwork;
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;
        const confirm = yield* LocalChatConfirm.LocalChatConfirm;

        yield* requireEnabledGooglePlugin(sql, "google-calendar", "Google Calendar");

        const changes: Record<string, unknown> = {
          ...(summary !== undefined ? { summary } : {}),
          ...(startIso !== undefined ? { startIso } : {}),
          ...(endIso !== undefined ? { endIso } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(location !== undefined ? { location } : {}),
        };

        const decision = yield* confirm.request({
          threadId: context.threadId,
          plugin: "google-calendar",
          tool: "lc_calendar_update_event",
          title: "Update Google Calendar event?",
          summary: summary ? `${cleanText(summary, 120)} (${eventId})` : `Event ${eventId}`,
          details: {
            eventId,
            changes,
          },
        });
        if (decision !== "accepted") {
          return {
            status: decision,
            message:
              decision === "declined"
                ? "User declined updating the calendar event. No changes were saved."
                : "Confirmation expired before updating the calendar event. No changes were saved.",
          };
        }

        const token = yield* requireGoogleToken(secrets, CALENDAR_EVENTS_SCOPE);
        const patchBody: Record<string, unknown> = {
          ...(summary !== undefined ? { summary } : {}),
          ...(startIso !== undefined ? { start: { dateTime: startIso } } : {}),
          ...(endIso !== undefined ? { end: { dateTime: endIso } } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(location !== undefined ? { location } : {}),
        };

        const updated = yield* googleFetchJson<CalendarEventApiItem>(
          "Google Calendar",
          token.accessToken,
          `${CALENDAR_API_BASE}/events/${encodeURIComponent(eventId)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: encodeJson(patchBody),
          },
        );

        return {
          status: "updated" as const,
          eventId: updated.id ?? eventId,
          ...(updated.htmlLink ? { htmlLink: updated.htmlLink } : {}),
          message: `Updated calendar event ${eventId}.`,
        };
      }),
  ),

  lc_calendar_delete_event: McpToolAccess.localChat(({ eventId, summary }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;

      yield* requireEnabledGooglePlugin(sql, "google-calendar", "Google Calendar");

      const decision = yield* confirm.request({
        threadId: context.threadId,
        plugin: "google-calendar",
        tool: "lc_calendar_delete_event",
        title: "Delete Google Calendar event?",
        summary: summary ? `${cleanText(summary, 120)} (${eventId})` : `Event ${eventId}`,
        details: {
          eventId,
          ...(summary !== undefined ? { summary } : {}),
        },
      });
      if (decision !== "accepted") {
        return {
          status: decision,
          eventId,
          message:
            decision === "declined"
              ? "User declined deleting the calendar event. The event was not deleted."
              : "Confirmation expired before deleting the calendar event. The event was not deleted.",
        };
      }

      const token = yield* requireGoogleToken(secrets, CALENDAR_EVENTS_SCOPE);
      yield* googleFetchEmpty(
        "Google Calendar",
        token.accessToken,
        `${CALENDAR_API_BASE}/events/${encodeURIComponent(eventId)}`,
        { method: "DELETE" },
      );

      return {
        status: "deleted" as const,
        eventId,
        message: `Deleted calendar event ${eventId}.`,
      };
    }),
  ),
});

export const googleMcpLayer = McpHttpServer.toolkitRegistration(GoogleToolkit, googleHandlers);
