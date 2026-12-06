// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off -- stdio child_process spawning and loopback-only HTTP transport for Custom Personal MCP plugins.
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import type * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { SafeFetchError, safeFetchRaw } from "../../net/safeFetch.ts";

const CUSTOM_MCP_TIMEOUT_MS = 30_000;
const CUSTOM_MCP_PROTOCOL_VERSION = "2024-11-05";
export const MAX_CUSTOM_MCP_TOOL_JSON_BYTES = 7_500;
const MAX_HTTP_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_DISCOVERED_TOOLS = 100;
const encodeJson = (value: unknown) => JSON.stringify(value);

export interface DiscoveredMcpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface CustomMcpCallResult {
  readonly isError: boolean;
  readonly contentText: string;
  readonly truncated: boolean;
}

export class CustomMcpProxyError extends Schema.TaggedError<CustomMcpProxyError>()(
  "CustomMcpProxyError",
  {
    code: Schema.Literals([
      "not_found",
      "disabled",
      "invalid_config",
      "blocked_host",
      "timeout",
      "transport_error",
      "protocol_error",
    ]),
    message: Schema.String,
  },
) {}

const isCustomMcpProxyError = Schema.is(CustomMcpProxyError);

interface RawPluginRow {
  readonly id: string;
  readonly kind: string;
  readonly enabled: number;
  readonly status: string;
  readonly config: string;
  readonly secret: string | null;
}

interface JsonRpcResponse {
  readonly jsonrpc?: string;
  readonly id?: number | string | null;
  readonly result?: unknown;
  readonly error?: { readonly code?: number; readonly message?: string; readonly data?: unknown };
}

function parseConfigJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) };
    }
  } catch {
    // ignore corrupt JSON
  }
  return {};
}

function isLoopbackHost(hostname: string): boolean {
  const bare =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  const lower = bare.toLowerCase();
  return (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower === "127.0.0.1" ||
    lower === "::1"
  );
}

function parseSecretHeaders(
  secretValue: string | undefined,
  headersMeta: unknown,
): Record<string, string> {
  if (!secretValue || !secretValue.trim()) return {};
  const trimmed = secretValue.trim();

  // JSON object of header key -> value
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const result: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === "string" && k.trim()) {
            result[k.trim()] = v;
          }
        }
        if (Object.keys(result).length > 0) return result;
      }
    } catch {
      // fall through
    }
  }

  // Explicit "Header-Name: value" format
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx < 64) {
    const candidateName = trimmed.slice(0, colonIdx).trim();
    const candidateVal = trimmed.slice(colonIdx + 1).trim();
    if (/^[A-Za-z][A-Za-z0-9-]*$/.test(candidateName) && candidateVal.length > 0) {
      return { [candidateName]: candidateVal };
    }
  }

  // If user configured a header name in headersMeta (e.g., ["X-API-Key"]), use the first one.
  if (Array.isArray(headersMeta)) {
    const first = headersMeta.find(
      (item): item is string =>
        typeof item === "string" && /^[A-Za-z][A-Za-z0-9-]*$/.test(item.trim()),
    );
    if (first !== undefined) {
      const headerName = first.trim();
      if (headerName.toLowerCase() === "authorization") {
        return {
          Authorization: /^bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`,
        };
      }
      return { [headerName]: trimmed };
    }
  }

  return {
    Authorization: /^bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`,
  };
}

function parseSecretEnv(secretValue: string | undefined): Record<string, string> {
  if (!secretValue || !secretValue.trim()) return {};
  const trimmed = secretValue.trim();

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
            env[k] = v;
          }
        }
        if (Object.keys(env).length > 0) return env;
      }
    } catch {
      // fall through
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsedEnv: Record<string, string> = {};
  let allKv = lines.length > 0;
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq <= 0) {
      allKv = false;
      break;
    }
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      allKv = false;
      break;
    }
    parsedEnv[key] = val;
  }
  if (allKv && Object.keys(parsedEnv).length > 0) return parsedEnv;

  return { MCP_AUTH_TOKEN: trimmed };
}

function buildCleanStdioEnv(secretValue: string | undefined): Record<string, string> {
  const allowlist = [
    "PATH",
    "Path",
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "SystemRoot",
    "COMSPEC",
    "ComSpec",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "NODE_ENV",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
  ];
  const clean: Record<string, string> = {};
  for (const key of allowlist) {
    const value = process.env[key];
    if (value !== undefined) {
      clean[key] = value;
    }
  }
  return { ...clean, ...parseSecretEnv(secretValue) };
}

function parseSseOrJsonRpcResponse(
  rawBody: Uint8Array,
  contentType: string,
  expectedId: number,
): JsonRpcResponse {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(rawBody).trim();
  if (!text) {
    throw new CustomMcpProxyError({
      code: "protocol_error",
      message: "MCP server returned an empty response body.",
    });
  }

  if (
    contentType.includes("text/event-stream") ||
    text.startsWith("event:") ||
    text.startsWith("data:")
  ) {
    const blocks = text.split(/\r?\n\r?\n/);
    let lastRpc: JsonRpcResponse | null = null;
    for (const block of blocks) {
      const dataLines = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim());
      if (dataLines.length === 0) continue;
      const joined = dataLines.join("\n").trim();
      if (!joined || joined === "[DONE]") continue;
      try {
        const msg = JSON.parse(joined) as JsonRpcResponse;
        lastRpc = msg;
        if (msg.id === expectedId) return msg;
      } catch {
        // skip non-JSON SSE events
      }
    }
    if (lastRpc !== null) return lastRpc;
    throw new CustomMcpProxyError({
      code: "protocol_error",
      message: "MCP event-stream response did not contain a JSON-RPC message.",
    });
  }

  try {
    return JSON.parse(text) as JsonRpcResponse;
  } catch {
    throw new CustomMcpProxyError({
      code: "protocol_error",
      message: "MCP server returned invalid JSON.",
    });
  }
}

function loopbackHttpPost(
  url: URL,
  headers: Readonly<Record<string, string>>,
  body: string,
  timeoutMs: number,
): Promise<{
  status: number;
  headers: Readonly<Record<string, string>>;
  body: Uint8Array;
}> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const bodyBuf = Buffer.from(body, "utf8");
    const reqHeaders: Record<string, string> = {
      ...headers,
      "content-length": String(bodyBuf.byteLength),
    };
    const requestOptions: NodeHttp.RequestOptions = {
      protocol: url.protocol,
      hostname:
        url.hostname.startsWith("[") && url.hostname.endsWith("]")
          ? url.hostname.slice(1, -1)
          : url.hostname,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: "POST",
      headers: reqHeaders,
    };

    let settled = false;
    const finishReject = (err: CustomMcpProxyError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const finishResolve = (val: {
      status: number;
      headers: Readonly<Record<string, string>>;
      body: Uint8Array;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const req = isHttps ? NodeHttps.request(requestOptions) : NodeHttp.request(requestOptions);

    const timer = setTimeout(() => {
      req.destroy();
      finishReject(
        new CustomMcpProxyError({
          code: "timeout",
          message: `MCP HTTP request timed out after ${timeoutMs} ms.`,
        }),
      );
    }, timeoutMs);

    req.on("error", (err) => {
      finishReject(
        new CustomMcpProxyError({
          code: "transport_error",
          message: `Could not reach local MCP server: ${err.message}`,
        }),
      );
    });

    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_HTTP_RESPONSE_BYTES) {
          res.destroy();
          req.destroy();
          finishReject(
            new CustomMcpProxyError({
              code: "transport_error",
              message: "MCP server response exceeded the 2 MiB size limit.",
            }),
          );
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", (err) => {
        finishReject(
          new CustomMcpProxyError({
            code: "transport_error",
            message: `Error reading MCP server response: ${err.message}`,
          }),
        );
      });
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        const normalizedHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          normalizedHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        }
        finishResolve({
          status: res.statusCode ?? 0,
          headers: normalizedHeaders,
          body: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        });
      });
    });

    req.write(bodyBuf);
    req.end();
  });
}

async function sendHttpRpcRequest(
  rawUrl: string,
  allowLocalhost: boolean,
  headers: Readonly<Record<string, string>>,
  payload: unknown,
  timeoutMs: number,
): Promise<{
  status: number;
  headers: Readonly<Record<string, string>>;
  body: Uint8Array;
}> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new CustomMcpProxyError({
      code: "invalid_config",
      message: `Invalid MCP server URL: "${rawUrl}".`,
    });
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new CustomMcpProxyError({
      code: "invalid_config",
      message: "MCP server URL must use http:// or https://.",
    });
  }

  const encoded = JSON.stringify(payload);
  if (isLoopbackHost(parsedUrl.hostname)) {
    if (!allowLocalhost) {
      throw new CustomMcpProxyError({
        code: "blocked_host",
        message: `Refusing request to local host "${parsedUrl.hostname}". Enable "Allow localhost" in this MCP plugin's settings to connect to a local server.`,
      });
    }
    return await loopbackHttpPost(parsedUrl, headers, encoded, timeoutMs);
  }

  try {
    const res = await safeFetchRaw(rawUrl, {
      method: "POST",
      headers,
      body: encoded,
      timeoutMs,
      maxBytes: MAX_HTTP_RESPONSE_BYTES,
    });
    return {
      status: res.status,
      headers: res.headers,
      body: res.body,
    };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      if (err.code === "blocked_ip") {
        throw new CustomMcpProxyError({ code: "blocked_host", message: err.message });
      }
      if (err.code === "timeout") {
        throw new CustomMcpProxyError({ code: "timeout", message: err.message });
      }
      throw new CustomMcpProxyError({ code: "transport_error", message: err.message });
    }
    throw new CustomMcpProxyError({
      code: "transport_error",
      message: err instanceof Error ? err.message : "MCP HTTP request failed.",
    });
  }
}

async function runHttpMcpMethod<T>(input: {
  readonly url: string;
  readonly allowLocalhost: boolean;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly method: "tools/list" | "tools/call";
  readonly params: Record<string, unknown>;
  readonly timeoutMs: number;
}): Promise<T> {
  const deadline = Date.now() + input.timeoutMs;
  const remaining = () => Math.max(500, deadline - Date.now());

  const baseHeaders: Record<string, string> = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    ...input.authHeaders,
  };

  // 1. initialize
  const initRes = await sendHttpRpcRequest(
    input.url,
    input.allowLocalhost,
    baseHeaders,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: CUSTOM_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "LocalChat", version: "1.0.0" },
      },
    },
    remaining(),
  );

  if (initRes.status < 200 || initRes.status >= 300) {
    throw new CustomMcpProxyError({
      code: "transport_error",
      message: `MCP initialize failed with HTTP ${initRes.status}.`,
    });
  }

  const initRpc = parseSseOrJsonRpcResponse(initRes.body, initRes.headers["content-type"] ?? "", 1);
  if (initRpc.error !== undefined) {
    throw new CustomMcpProxyError({
      code: "protocol_error",
      message: `MCP initialize error: ${initRpc.error.message ?? "Unknown error"}`,
    });
  }

  const sessionId = initRes.headers["mcp-session-id"];
  const sessionHeaders: Record<string, string> = {
    ...baseHeaders,
    ...(sessionId ? { "mcp-session-id": sessionId } : {}),
  };

  // 2. notifications/initialized (best-effort; servers may answer 202/204/405)
  await sendHttpRpcRequest(
    input.url,
    input.allowLocalhost,
    sessionHeaders,
    {
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {},
    },
    Math.min(5_000, remaining()),
  ).catch(() => undefined);

  // 3. Target method (tools/list or tools/call)
  const callRes = await sendHttpRpcRequest(
    input.url,
    input.allowLocalhost,
    sessionHeaders,
    {
      jsonrpc: "2.0",
      id: 2,
      method: input.method,
      params: input.params,
    },
    remaining(),
  );

  if (callRes.status < 200 || callRes.status >= 300) {
    throw new CustomMcpProxyError({
      code: "transport_error",
      message: `MCP ${input.method} failed with HTTP ${callRes.status}.`,
    });
  }

  const callRpc = parseSseOrJsonRpcResponse(callRes.body, callRes.headers["content-type"] ?? "", 2);
  if (callRpc.error !== undefined) {
    throw new CustomMcpProxyError({
      code: "protocol_error",
      message: `MCP ${input.method} error: ${callRpc.error.message ?? "Unknown error"}`,
    });
  }

  return (callRpc.result ?? {}) as T;
}

async function runStdioMcpMethod<T>(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly method: "tools/list" | "tools/call";
  readonly params: Record<string, unknown>;
  readonly timeoutMs: number;
}): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    let child: NodeChildProcess.ChildProcessWithoutNullStreams;
    try {
      child = NodeChildProcess.spawn(input.command, [...input.args], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...input.env },
        windowsHide: true,
      });
    } catch (err) {
      reject(
        new CustomMcpProxyError({
          code: "transport_error",
          message: `Failed to spawn stdio MCP command "${input.command}": ${err instanceof Error ? err.message : String(err)}`,
        }),
      );
      return;
    }

    let settled = false;
    let stderrTail = "";
    let stdoutBuf = "";
    let stage: "init" | "call" = "init";

    const cleanup = () => {
      clearTimeout(timer);
      try {
        if (!child.killed) child.kill();
      } catch {
        // ignore kill errors
      }
    };

    const fail = (err: CustomMcpProxyError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (result: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const timer = setTimeout(() => {
      fail(
        new CustomMcpProxyError({
          code: "timeout",
          message: `Stdio MCP server timed out after ${input.timeoutMs} ms.`,
        }),
      );
    }, input.timeoutMs);

    const writeMessage = (msg: unknown) => {
      try {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      } catch (err) {
        fail(
          new CustomMcpProxyError({
            code: "transport_error",
            message: `Failed writing to stdio MCP server: ${err instanceof Error ? err.message : String(err)}`,
          }),
        );
      }
    };

    child.on("error", (err) => {
      fail(
        new CustomMcpProxyError({
          code: "transport_error",
          message: `Could not start stdio MCP command "${input.command}": ${err.message}`,
        }),
      );
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1000);
    });

    child.on("exit", (code, signal) => {
      if (!settled) {
        const detail = stderrTail.trim();
        fail(
          new CustomMcpProxyError({
            code: "transport_error",
            message: detail
              ? `Stdio MCP server exited prematurely (code=${String(code)}, signal=${String(signal)}): ${detail}`
              : `Stdio MCP server exited prematurely (code=${String(code)}, signal=${String(signal)}).`,
          }),
        );
      }
    });

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      for (;;) {
        const nl = stdoutBuf.indexOf("\n");
        if (nl < 0) break;
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line) continue;

        let rpc: JsonRpcResponse;
        try {
          rpc = JSON.parse(line) as JsonRpcResponse;
        } catch {
          // Ignore non-JSON log lines printed to stdout by noisy servers.
          continue;
        }

        if (stage === "init" && rpc.id === 1) {
          if (rpc.error !== undefined) {
            fail(
              new CustomMcpProxyError({
                code: "protocol_error",
                message: `Stdio MCP initialize failed: ${rpc.error.message ?? "Unknown error"}`,
              }),
            );
            return;
          }
          stage = "call";
          writeMessage({
            jsonrpc: "2.0",
            method: "notifications/initialized",
            params: {},
          });
          writeMessage({
            jsonrpc: "2.0",
            id: 2,
            method: input.method,
            params: input.params,
          });
          continue;
        }

        if (stage === "call" && rpc.id === 2) {
          if (rpc.error !== undefined) {
            fail(
              new CustomMcpProxyError({
                code: "protocol_error",
                message: `Stdio MCP ${input.method} error: ${rpc.error.message ?? "Unknown error"}`,
              }),
            );
            return;
          }
          succeed((rpc.result ?? {}) as T);
          return;
        }
      }
    });

    writeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: CUSTOM_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "LocalChat", version: "1.0.0" },
      },
    });
  });
}

function sanitizeDiscoveredTools(raw: unknown): ReadonlyArray<DiscoveredMcpTool> {
  const list =
    typeof raw === "object" && raw !== null && Array.isArray((raw as { tools?: unknown }).tools)
      ? (raw as { tools: ReadonlyArray<unknown> }).tools
      : [];

  const result: DiscoveredMcpTool[] = [];
  for (const item of list.slice(0, MAX_DISCOVERED_TOOLS)) {
    if (typeof item !== "object" || item === null) continue;
    const obj = item as { name?: unknown; description?: unknown; inputSchema?: unknown };
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) continue;
    const description =
      typeof obj.description === "string" ? obj.description.trim().slice(0, 400) : "";
    const inputSchema =
      typeof obj.inputSchema === "object" &&
      obj.inputSchema !== null &&
      !Array.isArray(obj.inputSchema)
        ? (obj.inputSchema as Record<string, unknown>)
        : { type: "object", properties: {} };
    result.push({ name, description, inputSchema });
  }
  return result;
}

export function extractCachedDiscoveredTools(
  config: Readonly<Record<string, unknown>>,
): ReadonlyArray<DiscoveredMcpTool> {
  if (!Array.isArray(config.discoveredTools)) return [];
  return sanitizeDiscoveredTools({ tools: config.discoveredTools });
}

const loadCustomPluginRow = Effect.fn("CustomMcpProxy.loadCustomPluginRow")(function* (
  sql: SqlClient.SqlClient,
  pluginId: string,
) {
  const row = (yield* sql<RawPluginRow>`
    SELECT id, kind, enabled, status, config, secret
    FROM lc_plugins
    WHERE id=${pluginId} AND kind='mcp'`.pipe(
    Effect.mapError(
      () =>
        new CustomMcpProxyError({
          code: "transport_error",
          message: "Could not read custom MCP plugin configuration.",
        }),
    ),
  ))[0];
  if (row === undefined) {
    return yield* new CustomMcpProxyError({
      code: "not_found",
      message: `Custom MCP plugin "${pluginId}" was not found.`,
    });
  }
  return row;
});

const invokePluginMethod = Effect.fn("CustomMcpProxy.invokePluginMethod")(function* <T>(
  secrets: LocalChatSecrets.LocalChatSecrets["Service"],
  row: RawPluginRow,
  method: "tools/list" | "tools/call",
  params: Record<string, unknown>,
  timeoutMs = CUSTOM_MCP_TIMEOUT_MS,
) {
  const config = parseConfigJson(row.config);
  const transport = config.transport === "stdio" ? "stdio" : "http";
  const secretValue =
    row.secret !== null
      ? Option.getOrUndefined(Option.map(yield* secrets.get(row.secret), Redacted.value))
      : undefined;

  if (transport === "http") {
    const url = typeof config.url === "string" ? config.url.trim() : "";
    if (!url) {
      return yield* new CustomMcpProxyError({
        code: "invalid_config",
        message: "HTTP MCP plugin is missing a server URL.",
      });
    }
    const allowLocalhost = config.allowLocalhost === true;
    const authHeaders = parseSecretHeaders(secretValue, config.headersMeta);

    return yield* Effect.tryPromise({
      try: () =>
        runHttpMcpMethod<T>({
          url,
          allowLocalhost,
          authHeaders,
          method,
          params,
          timeoutMs,
        }),
      catch: (err) =>
        isCustomMcpProxyError(err)
          ? err
          : new CustomMcpProxyError({
              code: "transport_error",
              message: err instanceof Error ? err.message : "HTTP MCP call failed.",
            }),
    });
  }

  const command = typeof config.command === "string" ? config.command.trim() : "";
  if (!command) {
    return yield* new CustomMcpProxyError({
      code: "invalid_config",
      message: "Stdio MCP plugin is missing a command.",
    });
  }
  const args = Array.isArray(config.args)
    ? config.args.filter((item): item is string => typeof item === "string")
    : [];
  const env = buildCleanStdioEnv(secretValue);

  return yield* Effect.tryPromise({
    try: () =>
      runStdioMcpMethod<T>({
        command,
        args,
        env,
        method,
        params,
        timeoutMs,
      }),
    catch: (err) =>
      isCustomMcpProxyError(err)
        ? err
        : new CustomMcpProxyError({
            code: "transport_error",
            message: err instanceof Error ? err.message : "Stdio MCP call failed.",
          }),
  });
});

/**
 * Connects to a Personal MCP plugin, runs `tools/list`, caches `discoveredTools` in
 * `lc_plugins.config`, and updates `status` (`"ready"` or `"error"`).
 */
export const discoverCustomMcpTools = Effect.fn("CustomMcpProxy.discoverCustomMcpTools")(function* (
  sql: SqlClient.SqlClient,
  secrets: LocalChatSecrets.LocalChatSecrets["Service"],
  pluginId: string,
  timeoutMs = CUSTOM_MCP_TIMEOUT_MS,
) {
  const row = yield* loadCustomPluginRow(sql, pluginId);
  const existingConfig = parseConfigJson(row.config);
  const now = DateTime.formatIso(yield* DateTime.now);

  const outcome = yield* Effect.result(
    invokePluginMethod<unknown>(secrets, row, "tools/list", {}, timeoutMs),
  );

  if (outcome._tag === "Failure") {
    yield* sql`UPDATE lc_plugins SET status='error', error=${outcome.failure.message}, updated_at=${now} WHERE id=${pluginId}`.pipe(
      Effect.ignore,
    );
    return yield* outcome.failure;
  }

  const tools = sanitizeDiscoveredTools(outcome.success);
  const nextConfig: Record<string, unknown> = {
    ...existingConfig,
    discoveredTools: tools,
    discoveredAt: now,
  };

  yield* sql`UPDATE lc_plugins SET status='ready', error=NULL, config=${encodeJson(nextConfig)}, updated_at=${now} WHERE id=${pluginId}`.pipe(
    Effect.mapError(
      () =>
        new CustomMcpProxyError({
          code: "transport_error",
          message: "Could not save discovered MCP tools.",
        }),
    ),
  );

  const plugin = yield* getPlugin(sql, secrets, pluginId).pipe(
    Effect.mapError(
      (err) =>
        new CustomMcpProxyError({
          code: "transport_error",
          message: err.message,
        }),
    ),
  );

  return { tools, plugin };
});

function formatMcpCallContent(rawResult: unknown): { isError: boolean; text: string } {
  if (typeof rawResult !== "object" || rawResult === null) {
    return { isError: false, text: String(rawResult ?? "") };
  }
  const obj = rawResult as {
    isError?: unknown;
    content?: unknown;
    structuredContent?: unknown;
  };
  const isError = obj.isError === true;

  const parts: string[] = [];
  if (Array.isArray(obj.content)) {
    for (const block of obj.content) {
      if (typeof block !== "object" || block === null) {
        parts.push(String(block));
        continue;
      }
      const b = block as { type?: unknown; text?: unknown; mimeType?: unknown; uri?: unknown };
      if (typeof b.text === "string") {
        parts.push(b.text);
      } else if (typeof b.uri === "string") {
        parts.push(`[resource: ${b.uri}]`);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
  } else if (obj.structuredContent !== undefined) {
    parts.push(JSON.stringify(obj.structuredContent));
  } else {
    parts.push(JSON.stringify(rawResult));
  }

  return { isError, text: parts.join("\n") };
}

function truncateUtf8ToBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return { text, truncated: false };
  }
  const suffix = "… [truncated]";
  const target = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let end = Math.min(text.length, target);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > target) {
    end = Math.floor(end * 0.9);
  }
  return { text: `${text.slice(0, end)}${suffix}`, truncated: true };
}

/**
 * Invokes a tool on an enabled Personal MCP plugin with a 30 s timeout and caps returned content
 * so the final MCP tool payload stays within 7.5 KB.
 */
export const callCustomMcpTool = Effect.fn("CustomMcpProxy.callCustomMcpTool")(function* (
  sql: SqlClient.SqlClient,
  secrets: LocalChatSecrets.LocalChatSecrets["Service"],
  pluginId: string,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  timeoutMs = CUSTOM_MCP_TIMEOUT_MS,
) {
  const row = yield* loadCustomPluginRow(sql, pluginId);
  if (row.enabled !== 1) {
    return yield* new CustomMcpProxyError({
      code: "disabled",
      message: `Custom MCP plugin "${pluginId}" is disabled.`,
    });
  }

  const rawResult = yield* invokePluginMethod<unknown>(
    secrets,
    row,
    "tools/call",
    { name: toolName, arguments: args },
    timeoutMs,
  );

  const formatted = formatMcpCallContent(rawResult);
  // Reserve headroom for wrapper fields so full JSON response stays <= 7,500 bytes.
  const capped = truncateUtf8ToBytes(formatted.text, 6_600);

  return {
    isError: formatted.isError,
    contentText: capped.text,
    truncated: capped.truncated,
  } satisfies CustomMcpCallResult;
});
