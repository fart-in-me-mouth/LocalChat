// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- password hashing, atomic config writes, rate-limit timestamps and host parsing run synchronously on the host.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { localChatVault } from "@t3tools/provider-core/server/localChatMode";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

const ACCESS_CONFIG_FILENAME = "localchat-access.json";
const REMOTE_BIND_FILENAME = "remote-bind.json";
const DESKTOP_PORT_FILENAME = "desktop-port";

const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 256;
const DEFAULT_SESSION_DAYS = 90;
export const MIN_SESSION_DAYS = 1;
export const MAX_SESSION_DAYS = 365;
export const MIN_CONFIGURED_PORT = 1024;
export const MAX_CONFIGURED_PORT = 65535;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

export interface LocalChatAccessConfig {
  readonly version: 1;
  readonly passwordHash: string | null;
  readonly remoteEnabled: boolean;
  readonly sessionDays: number;
  readonly updatedAt: string;
}

const DEFAULT_ACCESS_CONFIG: LocalChatAccessConfig = {
  version: 1,
  passwordHash: null,
  remoteEnabled: false,
  sessionDays: DEFAULT_SESSION_DAYS,
  updatedAt: "",
};

// Per-stateDir in-memory cache so the hot HTTP guard reads synchronously without disk I/O per request.
const configCache = new Map<string, LocalChatAccessConfig>();

export function clearAccessConfigCache(stateDir?: string): void {
  if (stateDir === undefined) {
    configCache.clear();
  } else {
    configCache.delete(NodePath.resolve(stateDir));
  }
}

function clampSessionDays(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_SESSION_DAYS;
  return Math.max(MIN_SESSION_DAYS, Math.min(MAX_SESSION_DAYS, Math.round(days)));
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = NodeCrypto.randomBytes(SALT_BYTES);
  const derived = NodeCrypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifyPassword(password: string, encodedHash: string): boolean {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return false;
  const parts = encodedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4] ?? "";
  const hashHex = parts[5] ?? "";
  if (
    !Number.isInteger(n) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    n < 1024 ||
    n > 131072 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 8 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(hashHex) ||
    saltHex.length < 16 ||
    hashHex.length < 32 ||
    hashHex.length % 2 !== 0
  ) {
    return false;
  }
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  let derived: Buffer;
  try {
    derived = NodeCrypto.scryptSync(password, salt, expected.length, { N: n, r, p });
  } catch {
    return false;
  }
  return derived.length === expected.length && NodeCrypto.timingSafeEqual(derived, expected);
}

function parseAccessConfig(raw: unknown): LocalChatAccessConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DEFAULT_ACCESS_CONFIG;
  }
  const record = raw as Record<string, unknown>;
  const passwordHash =
    typeof record.passwordHash === "string" && record.passwordHash.startsWith("scrypt$")
      ? record.passwordHash
      : null;
  // Remote forwarded origins are strictly impossible without a configured password.
  const remoteEnabled = passwordHash !== null && record.remoteEnabled === true;
  const sessionDays =
    typeof record.sessionDays === "number"
      ? clampSessionDays(record.sessionDays)
      : DEFAULT_SESSION_DAYS;
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : "";
  return {
    version: 1,
    passwordHash,
    remoteEnabled,
    sessionDays,
    updatedAt,
  };
}

export function readAccessConfigSync(stateDir: string): LocalChatAccessConfig {
  const key = NodePath.resolve(stateDir);
  const cached = configCache.get(key);
  if (cached !== undefined) return cached;
  const filePath = NodePath.join(key, ACCESS_CONFIG_FILENAME);
  let loaded = DEFAULT_ACCESS_CONFIG;
  try {
    if (NodeFS.existsSync(filePath)) {
      const text = NodeFS.readFileSync(filePath, "utf8");
      loaded = parseAccessConfig(JSON.parse(text));
    }
  } catch {
    loaded = DEFAULT_ACCESS_CONFIG;
  }
  configCache.set(key, loaded);
  return loaded;
}

function writeAtomicJsonSync(filePath: string, payload: unknown): void {
  const dir = NodePath.dirname(filePath);
  NodeFS.mkdirSync(dir, { recursive: true });
  const pending = `${filePath}.tmp-${process.pid}-${NodeCrypto.randomBytes(6).toString("hex")}`;
  NodeFS.writeFileSync(pending, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  NodeFS.renameSync(pending, filePath);
}

export function writeAccessConfigSync(
  stateDir: string,
  next: Omit<LocalChatAccessConfig, "version" | "updatedAt">,
): LocalChatAccessConfig {
  const key = NodePath.resolve(stateDir);
  const normalized: LocalChatAccessConfig = {
    version: 1,
    passwordHash: next.passwordHash,
    remoteEnabled: next.passwordHash !== null && next.remoteEnabled === true,
    sessionDays: clampSessionDays(next.sessionDays),
    updatedAt: new Date().toISOString(),
  };
  writeAtomicJsonSync(NodePath.join(key, ACCESS_CONFIG_FILENAME), normalized);
  configCache.set(key, normalized);
  return normalized;
}

export function isRemoteAccessActive(stateDir: string | undefined): boolean {
  if (localChatVault || stateDir === undefined) return false;
  const config = readAccessConfigSync(stateDir);
  return config.passwordHash !== null && config.remoteEnabled;
}

export function readConfiguredPortSync(baseDir: string): number | null {
  try {
    const filePath = NodePath.join(baseDir, DESKTOP_PORT_FILENAME);
    if (!NodeFS.existsSync(filePath)) return null;
    const value = Number(NodeFS.readFileSync(filePath, "utf8").trim());
    return Number.isInteger(value) && value >= MIN_CONFIGURED_PORT && value <= MAX_CONFIGURED_PORT
      ? value
      : null;
  } catch {
    return null;
  }
}

export function writeConfiguredPortSync(baseDir: string, port: number): void {
  if (!Number.isInteger(port) || port < MIN_CONFIGURED_PORT || port > MAX_CONFIGURED_PORT) {
    throw new Error(`Port must be between ${MIN_CONFIGURED_PORT} and ${MAX_CONFIGURED_PORT}.`);
  }
  const filePath = NodePath.join(baseDir, DESKTOP_PORT_FILENAME);
  NodeFS.mkdirSync(baseDir, { recursive: true });
  const pending = `${filePath}.tmp-${process.pid}-${NodeCrypto.randomBytes(6).toString("hex")}`;
  NodeFS.writeFileSync(pending, `${port}\n`, { mode: 0o600 });
  NodeFS.renameSync(pending, filePath);
}

export function readRemoteBindEnabledSync(baseDir: string): boolean {
  try {
    const filePath = NodePath.join(baseDir, REMOTE_BIND_FILENAME);
    if (!NodeFS.existsSync(filePath)) return false;
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as unknown;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as Record<string, unknown>).bindAllInterfaces === true
    );
  } catch {
    return false;
  }
}

export function writeRemoteBindEnabledSync(baseDir: string, enabled: boolean): void {
  writeAtomicJsonSync(NodePath.join(baseDir, REMOTE_BIND_FILENAME), {
    version: 1,
    bindAllInterfaces: enabled,
    updatedAt: new Date().toISOString(),
  });
}

interface RateLimitEntry {
  failures: number;
  lockedUntilMs: number;
  lastAttemptMs: number;
}

const MAX_FREE_ATTEMPTS = 5;
const LOCKOUT_STEPS_MS = [30_000, 120_000, 600_000] as const;
const STALE_ENTRY_MS = 3_600_000;
const MAX_TRACKED_IPS = 2048;

export class PasswordRateLimiter {
  private readonly entries = new Map<string, RateLimitEntry>();

  private prune(nowMs: number): void {
    if (this.entries.size < MAX_TRACKED_IPS / 2) return;
    for (const [key, entry] of this.entries) {
      if (nowMs - entry.lastAttemptMs > STALE_ENTRY_MS && nowMs >= entry.lockedUntilMs) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size >= MAX_TRACKED_IPS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  check(
    clientKey: string,
    nowMs = Date.now(),
  ): { allowed: true } | { allowed: false; retryAfterSec: number } {
    const entry = this.entries.get(clientKey);
    if (entry === undefined) return { allowed: true };
    if (nowMs < entry.lockedUntilMs) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntilMs - nowMs) / 1000)),
      };
    }
    return { allowed: true };
  }

  recordFailure(clientKey: string, nowMs = Date.now()): { locked: boolean; retryAfterSec: number } {
    this.prune(nowMs);
    const existing = this.entries.get(clientKey);
    const failures =
      existing !== undefined && nowMs - existing.lastAttemptMs <= STALE_ENTRY_MS
        ? existing.failures + 1
        : 1;
    let lockedUntilMs = 0;
    if (failures >= MAX_FREE_ATTEMPTS) {
      const stepIndex = Math.min(failures - MAX_FREE_ATTEMPTS, LOCKOUT_STEPS_MS.length - 1);
      lockedUntilMs = nowMs + LOCKOUT_STEPS_MS[stepIndex]!;
    }
    this.entries.set(clientKey, { failures, lockedUntilMs, lastAttemptMs: nowMs });
    return lockedUntilMs > nowMs
      ? { locked: true, retryAfterSec: Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000)) }
      : { locked: false, retryAfterSec: 0 };
  }

  recordSuccess(clientKey: string): void {
    this.entries.delete(clientKey);
  }

  reset(): void {
    this.entries.clear();
  }
}

export const loginRateLimiter = new PasswordRateLimiter();

function firstHeaderValue(value: string | ReadonlyArray<string> | undefined): string | undefined {
  if (value === undefined) return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const first = raw.split(",")[0]?.trim();
  return first && first.length > 0 ? first : undefined;
}

export function resolveClientRateLimitKey(request: HttpServerRequest.HttpServerRequest): string {
  const forwardedFor = firstHeaderValue(request.headers["x-forwarded-for"]);
  if (forwardedFor !== undefined) {
    return forwardedFor.toLowerCase();
  }
  const realIp = firstHeaderValue(request.headers["x-real-ip"]);
  if (realIp !== undefined) {
    return realIp.toLowerCase();
  }
  const remote = request.remoteAddress;
  if (remote._tag === "Some" && remote.value.trim().length > 0) {
    return remote.value.trim().toLowerCase();
  }
  return "loopback";
}

/**
 * Verifies same-origin `Host` and `Origin` headers: loopback-only by default, or forwarded
 * HTTPS/HTTP host matching when password-protected remote access is active.
 */
export function isAllowedLocalChatHostAndOrigin(
  request: HttpServerRequest.HttpServerRequest,
  options: {
    readonly method: string;
    readonly allowRemote: boolean;
    readonly unauthenticated?: boolean;
    readonly loopbackOnly?: boolean;
    readonly requiredHeaderValue?: string;
  },
): boolean {
  const host = firstHeaderValue(request.headers.host);
  if (host === undefined) return false;

  const allowRemote = options.allowRemote && !localChatVault && options.loopbackOnly !== true;
  const isLoopbackHost = /^127\.0\.0\.1:\d+$/.test(host);

  if (!allowRemote && !isLoopbackHost) {
    return false;
  }

  if (options.unauthenticated === true) {
    return true;
  }

  const localChatHeader = request.headers["x-local-chat"];
  if (localChatHeader === undefined) return false;
  if (
    options.requiredHeaderValue !== undefined &&
    localChatHeader !== options.requiredHeaderValue
  ) {
    return false;
  }

  const origin = firstHeaderValue(request.headers.origin);
  if (origin === undefined) {
    // Browsers omit Origin on same-origin GETs, and send it on state-changing requests.
    return options.method === "GET";
  }

  if (!allowRemote) {
    return origin === `http://${host}`;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return false;
  }

  const forwardedProto = firstHeaderValue(request.headers["x-forwarded-proto"])?.toLowerCase();
  if (forwardedProto === "https" && parsedOrigin.protocol !== "https:") {
    return false;
  }

  const originHost = parsedOrigin.host.toLowerCase();
  const requestHost = host.toLowerCase();
  const forwardedHost = firstHeaderValue(request.headers["x-forwarded-host"])?.toLowerCase();

  return (
    originHost === requestHost || (forwardedHost !== undefined && originHost === forwardedHost)
  );
}

/** Loopback-only host check for internal machine-local endpoints such as `/mcp/lc`. */
export function isLoopbackRequestHost(request: HttpServerRequest.HttpServerRequest): boolean {
  const host = firstHeaderValue(request.headers.host);
  if (host === undefined) return true; // In-process synthetic test requests may omit Host.
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
}
