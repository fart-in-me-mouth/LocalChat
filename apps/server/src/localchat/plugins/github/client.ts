// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- execFile for `gh auth token` and AbortController timeout for GitHub REST v3 fetch.
import * as NodeChildProcess from "node:child_process";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import type * as LocalChatSecrets from "../../LocalChatSecrets.ts";

export const GITHUB_PLUGIN_ID = "github";
export const GITHUB_PAT_SECRET_NAME = "plugin-github-pat";
const GITHUB_API_BASE_URL = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_USER_AGENT = "LocalChat";
const GITHUB_API_TIMEOUT_MS = 15_000;
const GH_CLI_TIMEOUT_MS = 10_000;
const encodeJson = (value: unknown) => JSON.stringify(value);

export type GitHubAuthMode = "gh-cli" | "pat";

export type GitHubClientErrorCode =
  | "not_configured"
  | "gh_unavailable"
  | "auth_failed"
  | "api_error"
  | "timeout"
  | "network_error";

export class GitHubClientError extends Schema.TaggedError<GitHubClientError>()(
  "GitHubClientError",
  {
    code: Schema.Literals([
      "not_configured",
      "gh_unavailable",
      "auth_failed",
      "api_error",
      "timeout",
      "network_error",
    ]),
    message: Schema.String,
    status: Schema.optionalKey(Schema.Number),
  },
) {}

const isGitHubClientError = Schema.is(GitHubClientError);

export interface GitHubUserProfile {
  readonly login: string;
  readonly name: string | null;
  readonly avatarUrl: string | null;
  readonly htmlUrl: string;
}

export interface ResolvedGitHubToken {
  readonly token: Redacted.Redacted<string>;
  readonly authMode: GitHubAuthMode;
}

export type GhTokenReader = () => Effect.Effect<string, GitHubClientError>;
export type GitHubFetchFn = typeof globalThis.fetch;

export interface GitHubRuntimeDeps {
  readonly readGhToken?: GhTokenReader | undefined;
  readonly fetchFn?: GitHubFetchFn | undefined;
  readonly apiBaseUrl?: string | undefined;
}

/**
 * Invokes `gh auth token --hostname github.com` with prompts and debug output disabled so tokens
 * never leak to debug logs or block waiting on TTY input.
 */
export const readGhCliToken: GhTokenReader = () =>
  Effect.callback<string, GitHubClientError>((resume) => {
    const child = NodeChildProcess.execFile(
      "gh",
      ["auth", "token", "--hostname", "github.com"],
      {
        timeout: GH_CLI_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GH_DEBUG: "",
          GH_PROMPT_DISABLED: "1",
          GH_ENTERPRISE_TOKEN: "",
          GITHUB_ENTERPRISE_TOKEN: "",
        },
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const errno = error as NodeJS.ErrnoException & { killed?: boolean };
          if (errno.code === "ENOENT") {
            resume(
              Effect.fail(
                new GitHubClientError({
                  code: "gh_unavailable",
                  message:
                    "GitHub CLI (`gh`) was not found. Install it or connect with a Personal Access Token.",
                }),
              ),
            );
            return;
          }
          if (errno.killed === true) {
            resume(
              Effect.fail(
                new GitHubClientError({
                  code: "timeout",
                  message: "GitHub CLI (`gh auth token`) timed out. Try again.",
                }),
              ),
            );
            return;
          }
          const detail = stderr.trim();
          resume(
            Effect.fail(
              new GitHubClientError({
                code: "auth_failed",
                message: detail
                  ? `GitHub CLI is not signed in (${detail}). Run \`gh auth login\` first.`
                  : "GitHub CLI is not signed in. Run `gh auth login` first.",
              }),
            ),
          );
          return;
        }
        const token = stdout.trim();
        if (!token) {
          resume(
            Effect.fail(
              new GitHubClientError({
                code: "auth_failed",
                message: "GitHub CLI returned an empty token. Run `gh auth login` first.",
              }),
            ),
          );
          return;
        }
        resume(Effect.succeed(token));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

/**
 * Resolves the active GitHub credential in order:
 * 1. If `lc_plugins.config.authMode === "gh-cli"`, invokes `gh auth token`.
 * 2. Otherwise reads the fine-grained PAT from `LocalChatSecrets` (`"plugin-github-pat"`).
 */
export const resolveGitHubToken = Effect.fn("GitHubClient.resolveGitHubToken")(function* (
  sql: SqlClient.SqlClient,
  secrets: LocalChatSecrets.LocalChatSecrets["Service"],
  deps: GitHubRuntimeDeps = {},
) {
  const plugin = yield* getPlugin(sql, secrets, GITHUB_PLUGIN_ID).pipe(
    Effect.mapError(
      (err) =>
        new GitHubClientError({
          code: "not_configured",
          message: err.message,
        }),
    ),
  );

  const authMode = plugin.config.authMode;
  if (authMode === "gh-cli") {
    const reader = deps.readGhToken ?? readGhCliToken;
    const rawToken = yield* reader();
    return {
      token: Redacted.make(rawToken),
      authMode: "gh-cli" as const,
    } satisfies ResolvedGitHubToken;
  }

  const secret = yield* secrets.get(GITHUB_PAT_SECRET_NAME);
  if (Option.isSome(secret) && Redacted.value(secret.value).trim().length > 0) {
    return {
      token: Redacted.make(Redacted.value(secret.value).trim()),
      authMode: "pat" as const,
    } satisfies ResolvedGitHubToken;
  }

  return yield* new GitHubClientError({
    code: "not_configured",
    message:
      "GitHub is not connected. Open Plugins -> GitHub and connect with GitHub CLI or a fine-grained Personal Access Token.",
  });
});

export interface GitHubApiFetchOptions {
  readonly token: Redacted.Redacted<string> | string;
  readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | undefined;
  readonly body?: unknown;
  readonly timeoutMs?: number | undefined;
  readonly fetchFn?: GitHubFetchFn | undefined;
  readonly apiBaseUrl?: string | undefined;
}

function extractGitHubErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === "object" && payload !== null) {
    const record = payload as { message?: unknown; errors?: unknown };
    if (typeof record.message === "string" && record.message.trim().length > 0) {
      if (Array.isArray(record.errors) && record.errors.length > 0) {
        const first = record.errors[0] as { message?: unknown } | undefined;
        if (typeof first?.message === "string" && first.message.trim().length > 0) {
          return `${record.message}: ${first.message}`;
        }
      }
      return record.message;
    }
  }
  return fallback;
}

async function executeGitHubFetch<T>(path: string, options: GitHubApiFetchOptions): Promise<T> {
  const base = (options.apiBaseUrl ?? GITHUB_API_BASE_URL).replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${base}${normalizedPath}`;
  const rawToken =
    typeof options.token === "string" ? options.token : Redacted.value(options.token);
  const method = options.method ?? "GET";
  const timeoutMs = options.timeoutMs ?? GITHUB_API_TIMEOUT_MS;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": GITHUB_USER_AGENT,
      Authorization: `Bearer ${rawToken}`,
    };
    let encodedBody: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      encodedBody = JSON.stringify(options.body);
    }

    const response = await fetchImpl(url, {
      method,
      headers,
      ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      signal: controller.signal,
    });

    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const message = extractGitHubErrorMessage(
        parsed,
        `GitHub API returned HTTP ${response.status}.`,
      );
      if (response.status === 401 || response.status === 403) {
        throw new GitHubClientError({
          code: "auth_failed",
          status: response.status,
          message: `GitHub authentication or permission error (${response.status}): ${message}`,
        });
      }
      throw new GitHubClientError({
        code: "api_error",
        status: response.status,
        message: `GitHub API error (${response.status}): ${message}`,
      });
    }

    return (parsed ?? {}) as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Performs a GitHub REST API v3 request with standard headers and a 15 s timeout.
 */
export const githubApiFetch = <T = unknown>(
  path: string,
  options: GitHubApiFetchOptions,
): Effect.Effect<T, GitHubClientError> =>
  Effect.tryPromise({
    try: () => executeGitHubFetch<T>(path, options),
    catch: (error) => {
      if (isGitHubClientError(error)) return error;
      if (error instanceof Error && error.name === "AbortError") {
        return new GitHubClientError({
          code: "timeout",
          message: `GitHub API request timed out after ${options.timeoutMs ?? GITHUB_API_TIMEOUT_MS} ms.`,
        });
      }
      return new GitHubClientError({
        code: "network_error",
        message: error instanceof Error ? error.message : "GitHub API network request failed.",
      });
    },
  });

interface GitHubUserResponse {
  readonly login?: unknown;
  readonly name?: unknown;
  readonly avatar_url?: unknown;
  readonly html_url?: unknown;
}

/** Verifies a GitHub token against `GET /user` and returns the authenticated profile. */
export const verifyGitHubToken = Effect.fn("GitHubClient.verifyGitHubToken")(function* (
  token: Redacted.Redacted<string> | string,
  deps: GitHubRuntimeDeps = {},
) {
  const data = yield* githubApiFetch<GitHubUserResponse>("/user", {
    token,
    fetchFn: deps.fetchFn,
    apiBaseUrl: deps.apiBaseUrl,
  });
  const login = typeof data.login === "string" ? data.login.trim() : "";
  if (!login) {
    return yield* new GitHubClientError({
      code: "auth_failed",
      message: "GitHub /user response did not include an account login.",
    });
  }
  return {
    login,
    name: typeof data.name === "string" ? data.name : null,
    avatarUrl: typeof data.avatar_url === "string" ? data.avatar_url : null,
    htmlUrl: typeof data.html_url === "string" ? data.html_url : `https://github.com/${login}`,
  } satisfies GitHubUserProfile;
});

/** Upserts the `github` plugin state row directly so secret name and auth mode stay exact. */
export const saveGitHubPluginRow = Effect.fn("GitHubClient.saveGitHubPluginRow")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly enabled: boolean;
    readonly status: "setup" | "ready" | "error";
    readonly config: Readonly<Record<string, unknown>>;
    readonly secretName: string | null;
    readonly account: string | null;
    readonly error: string | null;
  },
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const enabledFlag = input.enabled ? 1 : 0;
  const configJson = encodeJson(input.config);
  yield* sql`INSERT INTO lc_plugins(id, kind, enabled, status, config, secret, account, error, updated_at)
    VALUES(${GITHUB_PLUGIN_ID}, 'builtin', ${enabledFlag}, ${input.status}, ${configJson}, ${input.secretName}, ${input.account}, ${input.error}, ${now})
    ON CONFLICT(id) DO UPDATE SET
      enabled=excluded.enabled,
      status=excluded.status,
      config=excluded.config,
      secret=excluded.secret,
      account=excluded.account,
      error=excluded.error,
      updated_at=excluded.updated_at`;
});
