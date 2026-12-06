// @effect-diagnostics nodeBuiltinImport:off -- ephemeral in-memory node:sqlite DatabaseSync powers Data Analysis queries.
import * as NodeSqlite from "node:sqlite";

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../../mcp/McpToolAccess.ts";
import { getPlugin, isPluginEnabled } from "../../../../persistence/LocalChatPlugins.ts";
import * as LocalChatEvents from "../../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../../LocalChatSecrets.ts";
import {
  SafeFetchError,
  safeFetchJson,
  safeFetchRaw,
  safeFetchText,
} from "../../../net/safeFetch.ts";
import { customMcpMcpLayer } from "../../../plugins/customMcp/handlers.ts";
import { githubMcpLayer } from "../../../plugins/github/handlers.ts";
import { googleMcpLayer } from "../../../plugins/google/handlers.ts";
import { imageGenMcpLayer } from "../../../plugins/imageGen/handlers.ts";
import { deepResearchMcpLayer } from "../../../research/deepResearch.ts";
import * as LocalChatToolContext from "../../LocalChatToolContext.ts";
import { PluginsToolkit } from "./tools.ts";

const MAX_TOOL_JSON_BYTES = 7_500;
const MAX_DATA_FILE_BYTES = 20 * 1024 * 1024;
const MAX_DATA_ROWS_LOADED = 50_000;
const MAX_DATA_COLUMNS = 200;

export interface WebSearchResultItem {
  readonly index: number;
  readonly title: string;
  readonly url: string;
  readonly domain: string;
  readonly snippet: string;
}

export interface WebSearchOutcome {
  readonly provider: string;
  readonly warning?: string;
  readonly results: ReadonlyArray<WebSearchResultItem>;
}

const encodeJson = (value: unknown) => JSON.stringify(value);
const jsonByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

interface RawSearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

function domainOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function cleanSnippet(value: string, maxLen = 280): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function finalizeSearchResults(
  provider: string,
  rawHits: ReadonlyArray<RawSearchHit>,
  maxResults: number,
  warning?: string,
): WebSearchOutcome {
  const seen = new Set<string>();
  const results: WebSearchResultItem[] = [];

  for (const hit of rawHits) {
    if (results.length >= maxResults) break;
    const url = hit.url.trim();
    if (!/^https?:\/\//i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const candidate: WebSearchResultItem = {
      index: results.length + 1,
      title: cleanSnippet(hit.title || domainOf(url) || url, 160),
      url,
      domain: domainOf(url),
      snippet: cleanSnippet(hit.snippet, 280),
    };

    const nextPayload: WebSearchOutcome = {
      provider,
      ...(warning === undefined ? {} : { warning }),
      results: [...results, candidate],
    };
    if (Buffer.byteLength(JSON.stringify(nextPayload), "utf8") > MAX_TOOL_JSON_BYTES) {
      break;
    }
    results.push(candidate);
  }

  return {
    provider,
    ...(warning === undefined ? {} : { warning }),
    results,
  };
}

function decodeHtmlText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapDuckDuckGoUrl(rawHref: string): string {
  const decoded = rawHref.replace(/&amp;/g, "&").trim();
  const absolute = decoded.startsWith("//") ? `https:${decoded}` : decoded;
  try {
    const parsed = new URL(absolute);
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname.startsWith("/l/")) {
      const uddg = parsed.searchParams.get("uddg");
      if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
    }
    return parsed.toString();
  } catch {
    return absolute;
  }
}

function parseDuckDuckGoLiteHtml(html: string): ReadonlyArray<RawSearchHit> {
  const linkRegex =
    /<a\b[^>]*class\s*=\s*["'][^"']*result-link[^"']*["'][^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>|<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*class\s*=\s*["'][^"']*result-link[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<td\b[^>]*class\s*=\s*["'][^"']*result-snippet[^"']*["'][^>]*>([\s\S]*?)<\/td>/gi;

  const links: Array<{ url: string; title: string }> = [];
  for (const match of html.matchAll(linkRegex)) {
    const href = match[1] ?? match[3] ?? "";
    const rawTitle = match[2] ?? match[4] ?? "";
    const url = unwrapDuckDuckGoUrl(href);
    const title = decodeHtmlText(rawTitle);
    if (/^https?:\/\//i.test(url) && title) {
      links.push({ url, title });
    }
  }

  const snippets: string[] = [];
  for (const match of html.matchAll(snippetRegex)) {
    snippets.push(decodeHtmlText(match[1] ?? ""));
  }

  return links.map((link, idx) => ({
    title: link.title,
    url: link.url,
    snippet: snippets[idx] ?? "",
  }));
}

async function searchWikipediaFallback(
  query: string,
  maxResults: number,
): Promise<ReadonlyArray<RawSearchHit>> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&srnamespace=0&format=json`;
  const res = await safeFetchJson<{
    query?: { search?: ReadonlyArray<{ title?: unknown; snippet?: unknown }> };
  }>(url, { timeoutMs: 8_000 });
  const hits: RawSearchHit[] = [];
  for (const item of res.data?.query?.search ?? []) {
    if (typeof item.title !== "string" || item.title === "") continue;
    hits.push({
      title: item.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`,
      snippet:
        typeof item.snippet === "string"
          ? decodeHtmlText(item.snippet.replace(/<\/?span[^>]*>/g, ""))
          : "",
    });
  }
  return hits;
}

async function searchBuiltin(query: string, maxResults: number): Promise<WebSearchOutcome> {
  const rateLimitWarning =
    "Built-in web search was rate-limited. Add a free Brave or Tavily API key in Plugins -> Web Search for reliable search.";
  let rateLimited = false;
  let ddgHits: ReadonlyArray<RawSearchHit> = [];

  try {
    const ddgUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
    const res = await safeFetchRaw(ddgUrl, {
      timeoutMs: 10_000,
      headers: {
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.9",
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
    });
    const html = new TextDecoder("utf-8", { fatal: false }).decode(res.body);
    if (
      res.status === 202 ||
      res.status === 403 ||
      res.status === 429 ||
      /anomaly\.js|cc=botnet|captcha|are you a robot|please complete the following challenge/i.test(
        html,
      )
    ) {
      rateLimited = true;
    } else if (res.status >= 200 && res.status < 300) {
      ddgHits = parseDuckDuckGoLiteHtml(html);
    }
  } catch {
    rateLimited = true;
  }

  if (ddgHits.length > 0 && !rateLimited) {
    return finalizeSearchResults("builtin", ddgHits, maxResults);
  }

  // Secondary keyless fallback: Wikipedia OpenSearch (never fails the turn).
  let wikiHits: ReadonlyArray<RawSearchHit> = [];
  try {
    wikiHits = await searchWikipediaFallback(query, maxResults);
  } catch {
    wikiHits = [];
  }

  const combined = ddgHits.length > 0 ? ddgHits : wikiHits;
  return finalizeSearchResults(
    "builtin",
    combined,
    maxResults,
    rateLimited ? rateLimitWarning : undefined,
  );
}

async function searchTavily(
  apiKey: string,
  query: string,
  maxResults: number,
): Promise<WebSearchOutcome> {
  const res = await safeFetchJson<{
    results?: Array<{ title?: string; url?: string; content?: string }>;
  }>("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      search_depth: "basic",
      include_answer: false,
    }),
  });
  const hits: RawSearchHit[] = (res.data.results ?? []).map((item) => ({
    title: item.title ?? "",
    url: item.url ?? "",
    snippet: item.content ?? "",
  }));
  return finalizeSearchResults("tavily", hits, maxResults);
}

async function searchBrave(
  apiKey: string,
  query: string,
  maxResults: number,
): Promise<WebSearchOutcome> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await safeFetchJson<{
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  }>(url, {
    headers: { "x-subscription-token": apiKey },
  });
  const hits: RawSearchHit[] = (res.data.web?.results ?? []).map((item) => ({
    title: item.title ?? "",
    url: item.url ?? "",
    snippet: item.description ?? "",
  }));
  return finalizeSearchResults("brave", hits, maxResults);
}

async function searchExa(
  apiKey: string,
  query: string,
  maxResults: number,
): Promise<WebSearchOutcome> {
  const res = await safeFetchJson<{
    results?: Array<{ title?: string; url?: string; text?: string; highlights?: string[] }>;
  }>("https://api.exa.ai/search", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      query,
      numResults: maxResults,
      contents: { text: { maxCharacters: 400 } },
    }),
  });
  const hits: RawSearchHit[] = (res.data.results ?? []).map((item) => ({
    title: item.title ?? "",
    url: item.url ?? "",
    snippet: item.text ?? item.highlights?.[0] ?? "",
  }));
  return finalizeSearchResults("exa", hits, maxResults);
}

async function searchSearxng(
  baseUrl: string,
  query: string,
  maxResults: number,
): Promise<WebSearchOutcome> {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await safeFetchJson<{
    results?: Array<{ title?: string; url?: string; content?: string }>;
  }>(endpoint);
  const hits: RawSearchHit[] = (res.data.results ?? []).map((item) => ({
    title: item.title ?? "",
    url: item.url ?? "",
    snippet: item.content ?? "",
  }));
  return finalizeSearchResults("searxng", hits, maxResults);
}

/**
 * Runs a web search using the saved Web Search plugin provider & encrypted key, with keyless
 * built-in cascade fallback. Shared by both `lc_web_search` and `POST /api/localchat/plugins/test`.
 */
export const performWebSearch = Effect.fn("LocalChatPlugins.performWebSearch")(function* (
  sql: SqlClient.SqlClient,
  secrets: LocalChatSecrets.LocalChatSecrets["Service"],
  query: string,
  maxResults = 6,
) {
  const plugin = yield* getPlugin(sql, secrets, "web-search").pipe(
    Effect.mapError(
      (err) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: err.message,
        }),
    ),
  );
  const provider = typeof plugin.config.provider === "string" ? plugin.config.provider : "builtin";
  const searxngUrl =
    typeof plugin.config.searxngUrl === "string" ? plugin.config.searxngUrl : undefined;
  const apiKey = Option.getOrUndefined(
    Option.map(yield* secrets.get("plugin-web-search"), Redacted.value),
  );

  return yield* Effect.tryPromise({
    try: async () => {
      if (provider === "tavily" && apiKey) {
        return await searchTavily(apiKey, query, maxResults);
      }
      if (provider === "brave" && apiKey) {
        return await searchBrave(apiKey, query, maxResults);
      }
      if (provider === "exa" && apiKey) {
        return await searchExa(apiKey, query, maxResults);
      }
      if (provider === "searxng" && searxngUrl) {
        return await searchSearxng(searxngUrl, query, maxResults);
      }
      return await searchBuiltin(query, maxResults);
    },
    catch: (error) => {
      const message =
        error instanceof SafeFetchError || error instanceof Error
          ? error.message
          : "Web search failed.";
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Web search failed (${provider}): ${message}`,
      });
    },
  });
});

/** RFC 4180 compliant CSV/TSV parser supporting quoted fields, escaped quotes, and embedded newlines. */
export function parseCsv(input: string, delimiter = ","): ReadonlyArray<ReadonlyArray<string>> {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
    }
  }

  return rows;
}

type SqliteColumnType = "INTEGER" | "REAL" | "TEXT";

interface ParsedTable {
  readonly columns: ReadonlyArray<{ readonly name: string; readonly type: SqliteColumnType }>;
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | null>>;
}

function sanitizeColumnNames(rawNames: ReadonlyArray<string>): ReadonlyArray<string> {
  const used = new Set<string>();
  return rawNames.slice(0, MAX_DATA_COLUMNS).map((raw, idx) => {
    const base = raw.replace(/[\u0000-\u001f\u007f"]/g, "").trim() || `col_${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix++}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function inferColumnType(values: ReadonlyArray<unknown>): SqliteColumnType {
  let sawValue = false;
  let allInt = true;
  let allReal = true;

  for (const val of values) {
    if (val === null || val === undefined) continue;
    if (typeof val === "number") {
      if (!Number.isFinite(val)) {
        allInt = false;
        allReal = false;
        sawValue = true;
        break;
      }
      sawValue = true;
      if (!Number.isInteger(val)) allInt = false;
      continue;
    }
    if (typeof val === "boolean") {
      sawValue = true;
      allInt = false;
      allReal = false;
      break;
    }
    const str = String(val).trim();
    if (str === "") continue;
    sawValue = true;
    if (/^[+-]?\d+$/.test(str)) {
      const n = Number(str);
      if (!Number.isSafeInteger(n)) allInt = false;
    } else if (
      /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(str) &&
      Number.isFinite(Number(str))
    ) {
      allInt = false;
    } else {
      allInt = false;
      allReal = false;
      break;
    }
  }

  if (!sawValue) return "TEXT";
  if (allInt) return "INTEGER";
  if (allReal) return "REAL";
  return "TEXT";
}

function coerceCell(value: unknown, type: SqliteColumnType): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  const str = String(value);
  const trimmed = str.trim();
  if (trimmed === "") return null;
  if (type === "INTEGER" || type === "REAL") {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : str;
  }
  return str;
}

function buildTableFromObjects(records: ReadonlyArray<Record<string, unknown>>): ParsedTable {
  const limited = records.slice(0, MAX_DATA_ROWS_LOADED);
  const keyOrder: string[] = [];
  const keySet = new Set<string>();
  for (const rec of limited) {
    for (const key of Object.keys(rec)) {
      if (!keySet.has(key)) {
        keySet.add(key);
        keyOrder.push(key);
        if (keyOrder.length >= MAX_DATA_COLUMNS) break;
      }
    }
    if (keyOrder.length >= MAX_DATA_COLUMNS) break;
  }

  const sanitizedNames = sanitizeColumnNames(keyOrder);
  const columns = sanitizedNames.map((name, colIdx) => {
    const origKey = keyOrder[colIdx]!;
    const sample = limited.slice(0, 500).map((rec) => rec[origKey]);
    return { name, type: inferColumnType(sample) };
  });

  const rows = limited.map((rec) =>
    columns.map((col, colIdx) => coerceCell(rec[keyOrder[colIdx]!], col.type)),
  );

  return { columns, rows };
}

function parseJsonTabular(content: string): ParsedTable {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error("Dataset is empty.");
  }

  // Try standard JSON first
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const objects = parsed.map((item) =>
        typeof item === "object" && item !== null && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : { value: item },
      );
      return buildTableFromObjects(objects);
    }
    if (typeof parsed === "object" && parsed !== null) {
      const obj = parsed as Record<string, unknown>;
      for (const candidateKey of ["data", "rows", "items", "records", "results"]) {
        if (Array.isArray(obj[candidateKey])) {
          const arr = obj[candidateKey] as unknown[];
          const objects = arr.map((item) =>
            typeof item === "object" && item !== null && !Array.isArray(item)
              ? (item as Record<string, unknown>)
              : { value: item },
          );
          return buildTableFromObjects(objects);
        }
      }
      return buildTableFromObjects([obj]);
    }
  } catch {
    // Fall through to NDJSON / JSONL
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const objects: Array<Record<string, unknown>> = [];
  for (const line of lines.slice(0, MAX_DATA_ROWS_LOADED)) {
    const parsed: unknown = JSON.parse(line);
    objects.push(
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { value: parsed },
    );
  }
  return buildTableFromObjects(objects);
}

function parseTabularDataset(content: string, name: string, mime: string): ParsedTable {
  const lowerName = name.toLowerCase();
  const lowerMime = mime.toLowerCase();
  const isJson =
    lowerMime.includes("json") ||
    lowerName.endsWith(".json") ||
    lowerName.endsWith(".jsonl") ||
    lowerName.endsWith(".ndjson");

  if (isJson) {
    return parseJsonTabular(content);
  }

  const delimiter = lowerMime.includes("tab-separated") || lowerName.endsWith(".tsv") ? "\t" : ",";
  const parsedRows = parseCsv(content, delimiter);
  if (parsedRows.length === 0) {
    throw new Error("CSV dataset is empty.");
  }

  const headerRow = parsedRows[0]!;
  const dataRows = parsedRows.slice(1, MAX_DATA_ROWS_LOADED + 1);
  const sanitizedNames = sanitizeColumnNames(headerRow);
  const columns = sanitizedNames.map((colName, colIdx) => {
    const sample = dataRows.slice(0, 500).map((r) => r[colIdx] ?? null);
    return { name: colName, type: inferColumnType(sample) };
  });

  const rows = dataRows.map((r) =>
    columns.map((col, colIdx) => coerceCell(r[colIdx] ?? null, col.type)),
  );

  return { columns, rows };
}

const FORBIDDEN_SQL_KEYWORDS = new Set([
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "DROP",
  "CREATE",
  "ALTER",
  "VACUUM",
  "REINDEX",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "LOAD_EXTENSION",
]);

/** Validates that a SQL string is a single read-only SELECT or WITH statement. */
export function validateReadOnlySql(
  rawSql: string,
): { ok: true; sql: string } | { ok: false; error: string } {
  const trimmed = rawSql.trim();
  if (!trimmed) return { ok: false, error: "SQL query must not be empty." };
  if (trimmed.length > 4000) return { ok: false, error: "SQL query is too long." };

  // Strip comments and string literals to inspect structural tokens safely.
  let stripped = "";
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    const next = trimmed[i + 1];
    // Line comment
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < trimmed.length && trimmed[i] !== "\n") i++;
      stripped += " ";
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < trimmed.length && !(trimmed[i] === "*" && trimmed[i + 1] === "/")) i++;
      i += 2;
      stripped += " ";
      continue;
    }
    // Single-quoted string literal
    if (ch === "'") {
      i += 1;
      while (i < trimmed.length) {
        if (trimmed[i] === "'" && trimmed[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (trimmed[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      stripped += " '' ";
      continue;
    }
    // Double-quoted identifier
    if (ch === '"') {
      i += 1;
      while (i < trimmed.length) {
        if (trimmed[i] === '"' && trimmed[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (trimmed[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      stripped += " ident ";
      continue;
    }
    stripped += ch;
    i += 1;
  }

  // Allow at most one trailing semicolon; reject any remaining semicolons (multi-statement).
  const withoutTrailingSemi = stripped.trim().replace(/;+\s*$/, "");
  if (withoutTrailingSemi.includes(";")) {
    return { ok: false, error: "Only a single SQL statement is allowed." };
  }

  const tokens = withoutTrailingSemi.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  const first = tokens[0]?.toUpperCase();
  if (first !== "SELECT" && first !== "WITH") {
    return { ok: false, error: "Only read-only SELECT or WITH queries are allowed." };
  }

  for (const token of tokens) {
    const upper = token.toUpperCase();
    if (FORBIDDEN_SQL_KEYWORDS.has(upper)) {
      return { ok: false, error: `SQL keyword "${upper}" is not allowed in read-only queries.` };
    }
  }

  const cleanedExec = trimmed.replace(/;+\s*$/, "");
  return { ok: true, sql: cleanedExec };
}

function normalizeSqliteValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) ? asNum : value.toString();
  }
  if (value instanceof Uint8Array) {
    return `<binary ${value.byteLength} bytes>`;
  }
  return value;
}

function normalizeSqliteRow(raw: Record<string, unknown>): Record<string, unknown> {
  const plain: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    plain[key] = normalizeSqliteValue(val);
  }
  return plain;
}

function withEphemeralDatasetDb<A>(table: ParsedTable, run: (db: NodeSqlite.DatabaseSync) => A): A {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    if (table.columns.length === 0) {
      throw new Error("Dataset contains no columns.");
    }
    const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
    const colDefs = table.columns.map((c) => `${quoteIdent(c.name)} ${c.type}`).join(", ");
    db.exec(`CREATE TABLE "data" (${colDefs});`);

    const placeholders = table.columns.map(() => "?").join(", ");
    const insertStmt = db.prepare(`INSERT INTO "data" VALUES (${placeholders})`);
    db.exec("BEGIN;");
    try {
      for (const row of table.rows) {
        insertStmt.run(...row);
      }
      db.exec("COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK;");
      throw error;
    }

    // Lock the ephemeral database to read-only before executing user SQL.
    db.exec("PRAGMA query_only = ON;");
    return run(db);
  } finally {
    db.close();
  }
}

/** Verifies the in-memory `node:sqlite` engine works cleanly (used by Plugins -> Test). */
export function verifyDataAnalysisEngine(): { ok: boolean; message: string } {
  try {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE probe (id INTEGER, label TEXT);");
      db.prepare("INSERT INTO probe VALUES (?, ?)").run(1, "ok");
      db.exec("PRAGMA query_only = ON;");
      const row = db.prepare("SELECT COUNT(*) AS count FROM probe").get() as
        | { count?: number }
        | undefined;
      if (row?.count !== 1) {
        return { ok: false, message: "SQLite probe returned an unexpected count." };
      }
      return { ok: true, message: "In-memory SQLite engine (node:sqlite) is ready." };
    } finally {
      db.close();
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `SQLite engine unavailable: ${detail}` };
  }
}

interface SourceFileRow {
  readonly id: string;
  readonly scope: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly path: string | null;
  readonly created_at: string;
}

function isTabularSourceFile(file: Pick<SourceFileRow, "name" | "mime">): boolean {
  const lowerName = file.name.toLowerCase();
  const lowerMime = file.mime.toLowerCase();
  return (
    lowerMime.includes("csv") ||
    lowerMime.includes("tab-separated") ||
    lowerMime.includes("json") ||
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".tsv") ||
    lowerName.endsWith(".json") ||
    lowerName.endsWith(".jsonl") ||
    lowerName.endsWith(".ndjson")
  );
}

const loadSourceContent = Effect.fn("LocalChatPlugins.loadSourceContent")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  file: SourceFileRow,
) {
  if (file.bytes > MAX_DATA_FILE_BYTES) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `File "${file.name}" exceeds the 20 MiB Data Analysis size limit.`,
    });
  }

  if (file.path !== null && file.path.trim().length > 0) {
    const fromDisk = yield* fs.readFileString(file.path).pipe(Effect.option);
    if (Option.isSome(fromDisk) && fromDisk.value.length > 0) {
      return fromDisk.value;
    }
  }

  const chunks = yield* sql<{
    body: string;
  }>`SELECT body FROM lc_source_chunks WHERE file=${file.id} ORDER BY seq ASC`.pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Could not read source file chunks.",
        }),
    ),
  );
  if (chunks.length === 0) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `File "${file.name}" has no readable content yet.`,
    });
  }
  return chunks.map((c) => c.body).join("\n");
});

const requireEnabledPlugin = (sql: SqlClient.SqlClient, id: string, label: string) =>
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
          message: `${label} plugin is turned off. Ask the user to enable it in Plugins.`,
        }),
    ),
  );

function capRowsToBudget(
  basePayload: Record<string, unknown>,
  rows: ReadonlyArray<Record<string, unknown>>,
): { rows: ReadonlyArray<Record<string, unknown>>; truncated: boolean } {
  const kept: Array<Record<string, unknown>> = [];
  let truncated = false;
  for (const row of rows) {
    const candidate = { ...basePayload, rows: [...kept, row] };
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > MAX_TOOL_JSON_BYTES) {
      truncated = true;
      break;
    }
    kept.push(row);
  }
  return { rows: kept, truncated };
}

const handlers = McpToolAccess.toLayer(PluginsToolkit, {
  lc_web_search: McpToolAccess.localChat(({ query, maxResults }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      yield* requireEnabledPlugin(sql, "web-search", "Web Search");
      yield* LocalChatToolContext.requireThreadWebSearch(context);
      // A failed or empty search still reaches the chat, so the user sees why nothing was cited.
      const search = yield* performWebSearch(sql, secrets, query, maxResults ?? 6).pipe(
        Effect.tapError((failure) =>
          events.publish({
            topic: "web-sources",
            thread: context.threadId,
            data: { query, results: [], warning: failure.message },
          }),
        ),
      );

      yield* events.publish({
        topic: "web-sources",
        thread: context.threadId,
        data: {
          query,
          results: search.results,
          provider: search.provider,
          ...(search.warning === undefined ? {} : { warning: search.warning }),
        },
      });

      return search;
    }),
  ),

  lc_web_fetch: McpToolAccess.localChat(({ url, offset, maxChars }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.requireNetwork;
      const sql = yield* SqlClient.SqlClient;
      yield* requireEnabledPlugin(sql, "web-search", "Web Search");
      yield* LocalChatToolContext.requireThreadWebSearch(context);

      const fetched = yield* Effect.tryPromise({
        try: () => safeFetchText(url),
        catch: (error) => {
          const message =
            error instanceof SafeFetchError || error instanceof Error
              ? error.message
              : "Failed to fetch URL.";
          const code =
            error instanceof SafeFetchError &&
            (error.code === "invalid_url" || error.code === "blocked_ip")
              ? ("invalid_request" as const)
              : ("orchestration_error" as const);
          return new OrchestratorMcpFailure({ code, message });
        },
      });

      const totalChars = fetched.text.length;
      const start = Math.min(offset ?? 0, totalChars);
      let limit = Math.min(maxChars ?? 6000, 6500);
      let excerpt = fetched.text.slice(start, start + limit);

      while (
        excerpt.length > 0 &&
        jsonByteLength({
          url: fetched.url,
          title: fetched.title,
          excerpt,
          totalChars,
          nextOffset: start + excerpt.length < totalChars ? start + excerpt.length : null,
        }) > MAX_TOOL_JSON_BYTES
      ) {
        limit = Math.floor(excerpt.length * 0.85);
        excerpt = fetched.text.slice(start, start + limit);
      }

      const nextOffset = start + excerpt.length < totalChars ? start + excerpt.length : null;
      return {
        url: fetched.url,
        title: fetched.title,
        excerpt,
        totalChars,
        nextOffset,
      };
    }),
  ),

  lc_data_describe: McpToolAccess.localChat(({ fileId }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.current;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;

      yield* requireEnabledPlugin(sql, "data-analysis", "Data Analysis");
      const scopesJson = encodeJson(LocalChatToolContext.readableSourceScopes(context));

      if (fileId === undefined) {
        const rows = yield* sql<SourceFileRow>`SELECT id, scope, name, mime, bytes, path, created_at
          FROM lc_source_files
          WHERE removed=0 AND scope IN (SELECT value FROM json_each(${scopesJson}))
          ORDER BY created_at DESC LIMIT 100`.pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not list source files.",
              }),
          ),
        );
        const files = rows
          .filter(isTabularSourceFile)
          .slice(0, 40)
          .map((row) => ({
            id: row.id,
            name: row.name,
            mime: row.mime,
            bytes: row.bytes,
            scope: row.scope,
            createdAt: row.created_at,
          }));
        return {
          files,
          hint:
            files.length > 0
              ? 'Pass fileId to inspect schema and sample rows, or run read-only SQL with lc_data_query against table "data".'
              : "No CSV or JSON source files are available in this chat or project scope.",
        };
      }

      const file = (yield* sql<SourceFileRow>`SELECT id, scope, name, mime, bytes, path, created_at
        FROM lc_source_files
        WHERE id=${fileId} AND removed=0 AND scope IN (SELECT value FROM json_each(${scopesJson}))`.pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Could not look up source file.",
            }),
        ),
      ))[0];

      if (file === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Source file "${fileId}" was not found in this chat's readable scope.`,
        });
      }

      const content = yield* loadSourceContent(sql, fs, file);
      const description = yield* Effect.try({
        try: () => {
          const table = parseTabularDataset(content, file.name, file.mime);
          return withEphemeralDatasetDb(table, (db) => {
            const countRow = db.prepare('SELECT COUNT(*) AS count FROM "data"').get() as
              | { count?: number | bigint }
              | undefined;
            const rowCount = Number(countRow?.count ?? table.rows.length);
            const rawSamples = db.prepare('SELECT * FROM "data" LIMIT 5').all() as Array<
              Record<string, unknown>
            >;
            const sampleRows = rawSamples.map(normalizeSqliteRow);
            const base = {
              file: { id: file.id, name: file.name, mime: file.mime, bytes: file.bytes },
              table: "data",
              columns: table.columns,
              rowCount,
            };
            const capped = capRowsToBudget(base, sampleRows);
            return { ...base, sampleRows: capped.rows };
          });
        },
        catch: (error) =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Could not parse "${file.name}" as tabular CSV/JSON: ${
              error instanceof Error ? error.message : String(error)
            }`,
          }),
      });

      return description;
    }),
  ),

  lc_data_query: McpToolAccess.localChat(({ fileId, sql: querySql, maxRows }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.current;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;

      yield* requireEnabledPlugin(sql, "data-analysis", "Data Analysis");

      const checked = validateReadOnlySql(querySql);
      if (!checked.ok) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: checked.error,
        });
      }

      const scopesJson = encodeJson(LocalChatToolContext.readableSourceScopes(context));
      const file = (yield* sql<SourceFileRow>`SELECT id, scope, name, mime, bytes, path, created_at
        FROM lc_source_files
        WHERE id=${fileId} AND removed=0 AND scope IN (SELECT value FROM json_each(${scopesJson}))`.pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Could not look up source file.",
            }),
        ),
      ))[0];

      if (file === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Source file "${fileId}" was not found in this chat's readable scope.`,
        });
      }

      const content = yield* loadSourceContent(sql, fs, file);
      const rowCap = Math.min(maxRows ?? 50, 100);

      return yield* Effect.try({
        try: () => {
          const table = parseTabularDataset(content, file.name, file.mime);
          return withEphemeralDatasetDb(table, (db) => {
            const stmt = db.prepare(checked.sql);
            const rawResults = stmt.all() as Array<Record<string, unknown>>;
            const totalMatched = rawResults.length;
            const sliced = rawResults.slice(0, rowCap).map(normalizeSqliteRow);
            const columns =
              sliced.length > 0 ? Object.keys(sliced[0]!) : table.columns.map((c) => c.name);
            const base = {
              fileId: file.id,
              columns,
              rowCount: sliced.length,
              truncated: totalMatched > rowCap,
            };
            const capped = capRowsToBudget(base, sliced);
            return {
              fileId: file.id,
              columns,
              rows: capped.rows,
              rowCount: capped.rows.length,
              truncated: totalMatched > capped.rows.length || capped.truncated,
            };
          });
        },
        catch: (error) =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `SQL query failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
      });
    }),
  ),
});

export const layer = Layer.mergeAll(
  McpHttpServer.toolkitRegistration(PluginsToolkit, handlers),
  googleMcpLayer,
  githubMcpLayer,
  imageGenMcpLayer,
  customMcpMcpLayer,
  deepResearchMcpLayer,
);
