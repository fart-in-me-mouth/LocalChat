// @effect-diagnostics nodeBuiltinImport:off extendsNativeError:off globalTimers:off -- low-level SSRF-safe HTTP/HTTPS networking utility.
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeZlib from "node:zlib";

export type SafeFetchErrorCode =
  | "invalid_url"
  | "blocked_ip"
  | "dns_failed"
  | "too_many_redirects"
  | "timeout"
  | "too_large"
  | "http_error"
  | "network_error";

export class SafeFetchError extends Error {
  readonly code: SafeFetchErrorCode;
  readonly status: number | undefined;

  constructor(code: SafeFetchErrorCode, message: string, status?: number) {
    super(message);
    this.name = "SafeFetchError";
    this.code = code;
    this.status = status;
  }
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type SafeFetchLookup = (hostname: string) => Promise<ReadonlyArray<ResolvedAddress>>;

export interface SafeFetchTransportRequest {
  readonly url: URL;
  readonly resolved: ResolvedAddress;
  readonly method: "GET" | "POST" | "HEAD";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | undefined;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal: AbortSignal | undefined;
}

export interface SafeFetchTransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly body: Uint8Array;
}

export type SafeFetchTransport = (
  request: SafeFetchTransportRequest,
) => Promise<SafeFetchTransportResponse>;

export interface SafeFetchOptions {
  readonly method?: "GET" | "POST" | "HEAD" | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | Uint8Array | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly maxRedirects?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Optional DNS lookup override (for deterministic tests; results are still validated via `isPrivateIp`). */
  readonly lookup?: SafeFetchLookup | undefined;
  /** Optional transport override (for unit tests; runs only after scheme, DNS, and IP validation pass). */
  readonly transport?: SafeFetchTransport | undefined;
}

export interface SafeFetchRawResult {
  readonly url: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly mime: string;
  readonly body: Uint8Array;
  readonly bytes: number;
}

export interface SafeFetchTextResult {
  readonly url: string;
  readonly title: string;
  readonly mime: string;
  readonly text: string;
  readonly bytes: number;
}

export interface SafeFetchJsonResult<T = unknown> {
  readonly url: string;
  readonly status: number;
  readonly data: T;
  readonly bytes: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_USER_AGENT = "LocalChat/1.0 (+https://localchat.invalid)";

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!NodeNet.isIPv4(ip)) return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isPrivateIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT RFC6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved + 255.255.255.255 broadcast)
  if (a >= 224) return true;
  return false;
}

function parseIpv6Hextets(ip: string): ReadonlyArray<number> | null {
  if (!NodeNet.isIPv6(ip)) return null;
  let normalized = ip.toLowerCase();

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) into two 16-bit hextets.
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4Part = normalized.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (octets === null) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseGroup = (part: string): number[] | null => {
    if (part === "") return [];
    const tokens = part.split(":");
    const values: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      values.push(Number.parseInt(token, 16));
    }
    return values;
  };

  if (doubleColonParts.length === 1) {
    const full = parseGroup(doubleColonParts[0]!);
    return full !== null && full.length === 8 ? full : null;
  }

  const left = parseGroup(doubleColonParts[0]!);
  const right = parseGroup(doubleColonParts[1]!);
  if (left === null || right === null) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function isPrivateIpv6Hextets(h: ReadonlyArray<number>): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // :: (unspecified) and ::1 (loopback)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    if (h6 === 0 && (h7 === 0 || h7 === 1)) return true;
    // ::/96 deprecated IPv4-compatible addresses
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPrivateIpv4Octets(h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff);
  }

  // ::ffff:0:0:0/96 (IPv4-translated)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isPrivateIpv4Octets(h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isPrivateIpv4Octets(h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff);
  }

  // 64:ff9b:1::/48 (local-use NAT64)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) return true;

  // 100::/64 (discard-only)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;

  // 2001:db8::/32 (documentation)
  if (h0 === 0x2001 && h1 === 0x0db8) return true;

  // 2001::/32 (Teredo) — treat as non-routable/special
  if (h0 === 0x2001 && h1 === 0x0000) return true;

  // 2002::/16 (6to4) — check embedded IPv4 address in h1:h2
  if (h0 === 0x2002) {
    return isPrivateIpv4Octets(h1 >> 8, h1 & 0xff, h2 >> 8, h2 & 0xff);
  }

  // fc00::/7 (Unique Local Address)
  if ((h0 & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-local)
  if ((h0 & 0xffc0) === 0xfe80) return true;

  // fec0::/10 (Deprecated site-local)
  if ((h0 & 0xffc0) === 0xfec0) return true;

  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Returns `true` if `ip` is a private, loopback, link-local, CGNAT, ULA, unspecified,
 * multicast, broadcast, reserved, or unparseable IP address. Fail-closed by design.
 */
export function isPrivateIp(ip: string): boolean {
  let cleaned = ip.trim();
  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    cleaned = cleaned.slice(1, -1);
  }
  const zoneIndex = cleaned.indexOf("%");
  if (zoneIndex !== -1) {
    cleaned = cleaned.slice(0, zoneIndex);
  }
  if (cleaned.length === 0) return true;

  const v4 = parseIpv4Octets(cleaned);
  if (v4 !== null) {
    return isPrivateIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
  }

  const v6 = parseIpv6Hextets(cleaned);
  if (v6 !== null) {
    return isPrivateIpv6Hextets(v6);
  }

  // Fail closed for unrecognized / non-IP strings.
  return true;
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function parseAndValidateUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SafeFetchError("invalid_url", `Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SafeFetchError(
      "invalid_url",
      `Unsupported URL scheme "${parsed.protocol}". Only http: and https: are allowed.`,
    );
  }
  if (!parsed.hostname) {
    throw new SafeFetchError("invalid_url", "URL is missing a hostname.");
  }
  if (parsed.username || parsed.password) {
    throw new SafeFetchError("invalid_url", "URLs with embedded credentials are not allowed.");
  }
  const hostLower = stripIpv6Brackets(parsed.hostname).toLowerCase();
  if (hostLower === "localhost" || hostLower.endsWith(".localhost")) {
    throw new SafeFetchError("blocked_ip", `Refusing request to local host "${parsed.hostname}".`);
  }
  return parsed;
}

async function resolveAndValidateHost(
  hostname: string,
  lookup: SafeFetchLookup | undefined,
): Promise<ResolvedAddress> {
  const bare = stripIpv6Brackets(hostname);
  const ipVersion = NodeNet.isIP(bare);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isPrivateIp(bare)) {
      throw new SafeFetchError("blocked_ip", `Refusing request to private/reserved IP ${bare}.`);
    }
    return { address: bare, family: ipVersion };
  }

  let records: ReadonlyArray<ResolvedAddress>;
  try {
    if (lookup !== undefined) {
      records = await lookup(bare);
    } else {
      const resolved = await NodeDnsPromises.lookup(bare, { all: true, verbatim: true });
      records = resolved.map((entry) => ({
        address: entry.address,
        family: entry.family === 6 ? 6 : 4,
      }));
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SafeFetchError("dns_failed", `DNS resolution failed for "${bare}": ${detail}`);
  }

  if (records.length === 0) {
    throw new SafeFetchError("dns_failed", `DNS resolution returned no addresses for "${bare}".`);
  }

  // Reject if ANY resolved address is private/reserved to prevent mixed-record bypasses.
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new SafeFetchError(
        "blocked_ip",
        `Refusing request to "${bare}": resolved to private/reserved IP ${record.address}.`,
      );
    }
  }

  return records[0]!;
}

function normalizeHeaders(
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[key.toLowerCase()] = typeof value === "string" ? value : value.join(", ");
  }
  return result;
}

function defaultTransport(req: SafeFetchTransportRequest): Promise<SafeFetchTransportResponse> {
  return new Promise<SafeFetchTransportResponse>((resolve, reject) => {
    const isHttps = req.url.protocol === "https:";
    const bareHost = stripIpv6Brackets(req.url.hostname);
    const port = req.url.port ? Number(req.url.port) : isHttps ? 443 : 80;
    let settled = false;

    const finishReject = (error: SafeFetchError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      reject(error);
    };

    const finishResolve = (response: SafeFetchTransportResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      resolve(response);
    };

    const pinnedLookup: NodeHttp.RequestOptions["lookup"] = (_hostname, options, callback) => {
      if (typeof options === "object" && options !== null && options.all === true) {
        (
          callback as (
            err: NodeJS.ErrnoException | null,
            addresses: ReadonlyArray<{ address: string; family: number }>,
          ) => void
        )(null, [{ address: req.resolved.address, family: req.resolved.family }]);
      } else {
        (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
          null,
          req.resolved.address,
          req.resolved.family,
        );
      }
    };

    const requestOptions: NodeHttps.RequestOptions & { autoSelectFamily?: boolean } = {
      protocol: req.url.protocol,
      hostname: bareHost,
      port,
      path: `${req.url.pathname}${req.url.search}`,
      method: req.method,
      headers: { ...req.headers },
      lookup: pinnedLookup,
      autoSelectFamily: false,
      ...(isHttps && NodeNet.isIP(bareHost) === 0 ? { servername: bareHost } : {}),
    };

    const clientRequest = isHttps
      ? NodeHttps.request(requestOptions)
      : NodeHttp.request(requestOptions);

    const onAbort = () => {
      clientRequest.destroy();
      finishReject(new SafeFetchError("timeout", "Request was aborted."));
    };

    if (req.signal?.aborted) {
      clientRequest.destroy();
      finishReject(new SafeFetchError("timeout", "Request was aborted."));
      return;
    }
    req.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      clientRequest.destroy();
      finishReject(new SafeFetchError("timeout", `Request timed out after ${req.timeoutMs} ms.`));
    }, req.timeoutMs);

    clientRequest.on("error", (error) => {
      finishReject(new SafeFetchError("network_error", `Network request failed: ${error.message}`));
    });

    clientRequest.on("response", (res) => {
      const status = res.statusCode ?? 0;
      const contentEncoding = (res.headers["content-encoding"] ?? "").toString().toLowerCase();
      const contentLengthHeader = res.headers["content-length"];
      if (typeof contentLengthHeader === "string") {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > req.maxBytes) {
          res.destroy();
          clientRequest.destroy();
          finishReject(
            new SafeFetchError(
              "too_large",
              `Response exceeds maximum size of ${req.maxBytes} bytes.`,
            ),
          );
          return;
        }
      }

      const rawChunks: Buffer[] = [];
      let rawBytes = 0;

      // Track raw transfer bytes before decompression too so compressed bombs are stopped early.
      let stream: NodeJS.ReadableStream = res;
      if (contentEncoding === "gzip" || contentEncoding === "x-gzip") {
        const gunzip = NodeZlib.createGunzip();
        res.on("data", (chunk: Buffer) => {
          rawBytes += chunk.length;
          if (rawBytes > req.maxBytes) {
            res.destroy();
            gunzip.destroy();
            clientRequest.destroy();
            finishReject(
              new SafeFetchError(
                "too_large",
                `Response exceeds maximum size of ${req.maxBytes} bytes.`,
              ),
            );
          }
        });
        res.pipe(gunzip);
        stream = gunzip;
      } else if (contentEncoding === "deflate") {
        const inflate = NodeZlib.createInflate();
        res.on("data", (chunk: Buffer) => {
          rawBytes += chunk.length;
          if (rawBytes > req.maxBytes) {
            res.destroy();
            inflate.destroy();
            clientRequest.destroy();
            finishReject(
              new SafeFetchError(
                "too_large",
                `Response exceeds maximum size of ${req.maxBytes} bytes.`,
              ),
            );
          }
        });
        res.pipe(inflate);
        stream = inflate;
      } else if (contentEncoding === "br") {
        const brotli = NodeZlib.createBrotliDecompress();
        res.on("data", (chunk: Buffer) => {
          rawBytes += chunk.length;
          if (rawBytes > req.maxBytes) {
            res.destroy();
            brotli.destroy();
            clientRequest.destroy();
            finishReject(
              new SafeFetchError(
                "too_large",
                `Response exceeds maximum size of ${req.maxBytes} bytes.`,
              ),
            );
          }
        });
        res.pipe(brotli);
        stream = brotli;
      }

      let decodedBytes = 0;
      stream.on("data", (chunk: Buffer | Uint8Array) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        decodedBytes += buf.length;
        if (decodedBytes > req.maxBytes) {
          res.destroy();
          clientRequest.destroy();
          finishReject(
            new SafeFetchError(
              "too_large",
              `Response exceeds maximum size of ${req.maxBytes} bytes.`,
            ),
          );
          return;
        }
        rawChunks.push(buf);
      });

      stream.on("error", (error) => {
        clientRequest.destroy();
        finishReject(
          new SafeFetchError("network_error", `Failed to read response body: ${error.message}`),
        );
      });

      stream.on("end", () => {
        const body = Buffer.concat(rawChunks);
        finishResolve({
          status,
          headers: res.headers,
          body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
        });
      });
    });

    if (req.body !== undefined && req.body.byteLength > 0) {
      clientRequest.write(Buffer.from(req.body));
    }
    clientRequest.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Performs an SSRF-safe HTTP/HTTPS fetch with strict scheme validation, private IP blocking,
 * DNS-pinned socket connections, manual redirect re-validation, timeout, and byte caps.
 */
export async function safeFetchRaw(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<SafeFetchRawResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const transport = opts.transport ?? defaultTransport;

  let currentUrl = parseAndValidateUrl(rawUrl);
  let method: "GET" | "POST" | "HEAD" = opts.method ?? "GET";
  let bodyBytes: Uint8Array | undefined =
    opts.body === undefined
      ? undefined
      : typeof opts.body === "string"
        ? new TextEncoder().encode(opts.body)
        : opts.body;

  const baseHeaders: Record<string, string> = {
    "user-agent": DEFAULT_USER_AGENT,
    "accept-encoding": "gzip, deflate, br",
  };
  if (opts.headers !== undefined) {
    for (const [k, v] of Object.entries(opts.headers)) {
      baseHeaders[k.toLowerCase()] = v;
    }
  }
  if (bodyBytes !== undefined && baseHeaders["content-length"] === undefined) {
    baseHeaders["content-length"] = String(bodyBytes.byteLength);
  }

  let headers: Record<string, string> = { ...baseHeaders };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resolved = await resolveAndValidateHost(currentUrl.hostname, opts.lookup);
    const response = await transport({
      url: currentUrl,
      resolved,
      method,
      headers,
      body: bodyBytes,
      timeoutMs,
      maxBytes,
      signal: opts.signal,
    });

    if (response.body.byteLength > maxBytes) {
      throw new SafeFetchError("too_large", `Response exceeds maximum size of ${maxBytes} bytes.`);
    }

    const normalizedHeaders = normalizeHeaders(response.headers);

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = normalizedHeaders.location;
      if (!location) {
        throw new SafeFetchError(
          "http_error",
          `Redirect response (${response.status}) missing Location header.`,
          response.status,
        );
      }
      if (hop >= maxRedirects) {
        throw new SafeFetchError(
          "too_many_redirects",
          `Exceeded maximum of ${maxRedirects} redirects.`,
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new SafeFetchError("invalid_url", `Invalid redirect location: ${location}`);
      }
      const validatedNext = parseAndValidateUrl(nextUrl.toString());

      // Strip sensitive headers on cross-origin redirects.
      if (validatedNext.origin !== currentUrl.origin) {
        const nextHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(headers)) {
          if (k === "authorization" || k === "cookie") continue;
          nextHeaders[k] = v;
        }
        headers = nextHeaders;
      }

      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === "POST")
      ) {
        method = "GET";
        bodyBytes = undefined;
        delete headers["content-length"];
        delete headers["content-type"];
      }

      currentUrl = validatedNext;
      continue;
    }

    const contentType = normalizedHeaders["content-type"] ?? "application/octet-stream";
    const mime = contentType.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";

    return {
      url: currentUrl.toString(),
      status: response.status,
      headers: normalizedHeaders,
      mime,
      body: response.body,
      bytes: response.body.byteLength,
    };
  }

  throw new SafeFetchError("too_many_redirects", `Exceeded maximum of ${maxRedirects} redirects.`);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: String.fromCodePoint(0x2013),
  mdash: String.fromCodePoint(0x2014),
  hellip: String.fromCodePoint(0x2026),
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ""));
}

/**
 * Extracts `<title>` and clean readable markdown-like text from HTML, stripping scripts,
 * styles, noscript, svg, nav, and footer elements.
 */
export function extractReadableHtml(
  html: string,
  baseUrl?: string,
): { title: string; text: string } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? stripTags(titleMatch[1]!).replace(/\s+/g, " ").trim() : "";

  let cleaned = html
    // Remove HTML comments
    .replace(/<!--[\s\S]*?-->/g, "")
    // Remove non-content / chrome blocks
    .replace(
      /<(script|style|noscript|svg|nav|footer|iframe|template|head)\b[^>]*>[\s\S]*?<\/\1>/gi,
      "\n",
    );

  // Convert headings <h1>..<h6> to markdown headings
  cleaned = cleaned.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_m, level: string, inner: string) => {
      const headingText = stripTags(inner).replace(/\s+/g, " ").trim();
      if (!headingText) return "\n";
      return `\n\n${"#".repeat(Number(level))} ${headingText}\n\n`;
    },
  );

  // Convert links <a href="...">text</a> cleanly
  cleaned = cleaned.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, dq: string | undefined, sq: string | undefined, uq: string | undefined, inner: string) => {
      const rawHref = decodeHtmlEntities((dq ?? sq ?? uq ?? "").trim());
      const label = stripTags(inner).replace(/\s+/g, " ").trim();
      if (!label) return "";
      let resolvedHref = rawHref;
      if (baseUrl !== undefined && rawHref && !/^[a-z][a-z0-9+.-]*:/i.test(rawHref)) {
        try {
          resolvedHref = new URL(rawHref, baseUrl).toString();
        } catch {
          resolvedHref = rawHref;
        }
      }
      if (/^https?:\/\//i.test(resolvedHref) && label !== resolvedHref) {
        return `[${label}](${resolvedHref})`;
      }
      return label;
    },
  );

  // Convert list items and line breaks / block boundaries
  cleaned = cleaned
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(p|div|section|article|blockquote|pre|tr|table|ul|ol|dl|dt|dd|header|main|aside)>/gi,
      "\n\n",
    )
    .replace(/<(p|div|section|article|blockquote|pre|tr|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ");

  // Strip remaining HTML tags and decode entities
  const plain = decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, ""));

  // Collapse whitespace cleanly per line and compress blank lines
  const lines = plain
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim());

  const collapsed: string[] = [];
  let blankRun = 0;
  for (const line of lines) {
    if (line.length === 0) {
      blankRun += 1;
      if (blankRun <= 1 && collapsed.length > 0) collapsed.push("");
    } else {
      blankRun = 0;
      collapsed.push(line);
    }
  }

  return {
    title,
    text: collapsed.join("\n").trim(),
  };
}

/**
 * Fetches a URL safely and converts HTML into readable markdown/text, or returns UTF-8 text
 * directly for plain text / JSON / XML / Markdown responses.
 */
export async function safeFetchText(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<SafeFetchTextResult> {
  const raw = await safeFetchRaw(rawUrl, {
    ...opts,
    headers: {
      accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
      ...opts.headers,
    },
  });

  if (raw.status < 200 || raw.status >= 400) {
    throw new SafeFetchError("http_error", `HTTP ${raw.status} fetching ${raw.url}`, raw.status);
  }

  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(raw.body);

  if (raw.mime === "text/html" || raw.mime === "application/xhtml+xml") {
    const extracted = extractReadableHtml(decoded, raw.url);
    return {
      url: raw.url,
      title: extracted.title || new URL(raw.url).hostname,
      mime: raw.mime,
      text: extracted.text,
      bytes: raw.bytes,
    };
  }

  const fallbackTitle =
    new URL(raw.url).pathname.split("/").filter(Boolean).pop() ?? new URL(raw.url).hostname;
  return {
    url: raw.url,
    title: fallbackTitle,
    mime: raw.mime,
    text: decoded.replace(/\r\n?/g, "\n").trim(),
    bytes: raw.bytes,
  };
}

/**
 * Fetches a URL safely and parses the response body as JSON.
 */
export async function safeFetchJson<T = unknown>(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<SafeFetchJsonResult<T>> {
  const raw = await safeFetchRaw(rawUrl, {
    ...opts,
    headers: {
      accept: "application/json, */*;q=0.1",
      ...opts.headers,
    },
  });

  if (raw.status < 200 || raw.status >= 400) {
    throw new SafeFetchError("http_error", `HTTP ${raw.status} fetching ${raw.url}`, raw.status);
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(raw.body);
  let parsed: T;
  try {
    parsed = JSON.parse(text) as T;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SafeFetchError("network_error", `Invalid JSON response from ${raw.url}: ${detail}`);
  }

  return {
    url: raw.url,
    status: raw.status,
    data: parsed,
    bytes: raw.bytes,
  };
}
