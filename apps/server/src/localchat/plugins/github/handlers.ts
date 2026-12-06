import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { isPluginEnabled } from "../../../persistence/LocalChatPlugins.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import * as LocalChatToolContext from "../../mcp/LocalChatToolContext.ts";
import {
  GITHUB_PLUGIN_ID,
  type GitHubClientError,
  type GitHubRuntimeDeps,
  githubApiFetch,
  resolveGitHubToken,
} from "./client.ts";
import { GitHubToolkit } from "./tools.ts";

const MAX_TOOL_JSON_BYTES = 7_500;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
const SAFE_REF = /^[A-Za-z0-9._\-/]+$/;

const jsonByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

function truncateText(text: string, maxChars: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function validateRepoSegment(
  value: string,
  label: string,
): Effect.Effect<string, OrchestratorMcpFailure> {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || !SAFE_SEGMENT.test(trimmed)) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Invalid GitHub ${label}: "${value}".`,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

function validateRef(value: string): Effect.Effect<string, OrchestratorMcpFailure> {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("..") || !SAFE_REF.test(trimmed)) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Invalid GitHub git ref: "${value}".`,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

const mapGitHubError = (error: GitHubClientError): OrchestratorMcpFailure =>
  new OrchestratorMcpFailure({
    code:
      error.code === "not_configured" || error.code === "auth_failed"
        ? "capability_denied"
        : "orchestration_error",
    message: error.message,
  });

const requireGitHubReady = Effect.fn("GitHubHandlers.requireGitHubReady")(function* (
  deps: GitHubRuntimeDeps,
) {
  const context = yield* LocalChatToolContext.requireNetwork;
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* LocalChatSecrets.LocalChatSecrets;

  const enabled = yield* isPluginEnabled(sql, GITHUB_PLUGIN_ID).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Could not check whether GitHub plugin is enabled.",
        }),
    ),
  );
  if (!enabled) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "GitHub plugin is turned off. Ask the user to enable it in Plugins.",
    });
  }

  const credential = yield* resolveGitHubToken(sql, secrets, deps).pipe(
    Effect.mapError(mapGitHubError),
  );
  return { context, token: credential.token };
});

function capArrayToBudget<T>(
  items: ReadonlyArray<T>,
  buildPayload: (subset: ReadonlyArray<T>, truncated: boolean) => unknown,
): { readonly kept: ReadonlyArray<T>; readonly truncated: boolean } {
  const kept: T[] = [];
  let truncated = false;
  for (const item of items) {
    const candidate = buildPayload([...kept, item], true);
    if (jsonByteLength(candidate) > MAX_TOOL_JSON_BYTES) {
      truncated = true;
      break;
    }
    kept.push(item);
  }
  return { kept, truncated };
}

interface RawPrItem {
  readonly number?: number;
  readonly title?: string;
  readonly state?: string;
  readonly draft?: boolean;
  readonly merged?: boolean;
  readonly user?: { readonly login?: string } | null;
  readonly head?: { readonly ref?: string } | null;
  readonly base?: { readonly ref?: string } | null;
  readonly updated_at?: string;
  readonly html_url?: string;
  readonly mergeable?: boolean | null;
  readonly mergeable_state?: string | null;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changed_files?: number;
  readonly commits?: number;
  readonly body?: string | null;
}

interface RawIssueItem {
  readonly number?: number;
  readonly title?: string;
  readonly state?: string;
  readonly user?: { readonly login?: string } | null;
  readonly labels?: ReadonlyArray<{ readonly name?: string } | string>;
  readonly comments?: number;
  readonly updated_at?: string;
  readonly html_url?: string;
  readonly pull_request?: unknown;
}

interface RawCommentItem {
  readonly id?: number;
  readonly user?: { readonly login?: string } | null;
  readonly created_at?: string;
  readonly body?: string | null;
  readonly html_url?: string;
}

interface RawCheckRunsResponse {
  readonly check_runs?: ReadonlyArray<{
    readonly name?: string;
    readonly status?: string;
    readonly conclusion?: string | null;
    readonly details_url?: string | null;
    readonly html_url?: string | null;
  }>;
}

interface RawCommitStatusResponse {
  readonly state?: string;
  readonly statuses?: ReadonlyArray<{
    readonly context?: string;
    readonly state?: string;
    readonly description?: string | null;
    readonly target_url?: string | null;
  }>;
}

interface RawSearchCodeResponse {
  readonly total_count?: number;
  readonly items?: ReadonlyArray<{
    readonly name?: string;
    readonly path?: string;
    readonly sha?: string;
    readonly html_url?: string;
    readonly repository?: { readonly full_name?: string } | null;
  }>;
}

const makeGitHubHandlers = (deps: GitHubRuntimeDeps = {}) =>
  McpToolAccess.toLayer(GitHubToolkit, {
    lc_github_list_prs: McpToolAccess.localChat(({ owner, repo, state, limit }) =>
      Effect.gen(function* () {
        const safeOwner = yield* validateRepoSegment(owner, "owner");
        const safeRepo = yield* validateRepoSegment(repo, "repo");
        const { token } = yield* requireGitHubReady(deps);
        const resolvedState = state ?? "open";
        const perPage = limit ?? 15;

        const raw = yield* githubApiFetch<ReadonlyArray<RawPrItem>>(
          `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/pulls?state=${resolvedState}&per_page=${perPage}`,
          { token, fetchFn: deps.fetchFn, apiBaseUrl: deps.apiBaseUrl },
        ).pipe(Effect.mapError(mapGitHubError));

        const mapped = (Array.isArray(raw) ? raw : []).map((pr) => ({
          number: pr.number ?? 0,
          title: truncateText(pr.title ?? "", 180),
          state: pr.state ?? resolvedState,
          draft: pr.draft === true,
          author: pr.user?.login ?? "unknown",
          headRef: pr.head?.ref ?? "",
          baseRef: pr.base?.ref ?? "",
          updatedAt: pr.updated_at ?? "",
          htmlUrl: pr.html_url ?? "",
        }));

        const repoLabel = `${safeOwner}/${safeRepo}`;
        const { kept, truncated } = capArrayToBudget(mapped, (pullRequests, isTrunc) => ({
          repo: repoLabel,
          state: resolvedState,
          pullRequests,
          truncated: isTrunc,
        }));

        return {
          repo: repoLabel,
          state: resolvedState,
          pullRequests: kept,
          truncated,
        };
      }),
    ),

    lc_github_get_pr: McpToolAccess.localChat(({ owner, repo, number }) =>
      Effect.gen(function* () {
        const safeOwner = yield* validateRepoSegment(owner, "owner");
        const safeRepo = yield* validateRepoSegment(repo, "repo");
        const { token } = yield* requireGitHubReady(deps);

        const prPath = `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/pulls/${number}`;
        const commentsPath = `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/issues/${number}/comments?per_page=10&direction=desc`;

        const pr = yield* githubApiFetch<RawPrItem>(prPath, {
          token,
          fetchFn: deps.fetchFn,
          apiBaseUrl: deps.apiBaseUrl,
        }).pipe(Effect.mapError(mapGitHubError));

        const rawComments = yield* githubApiFetch<ReadonlyArray<RawCommentItem>>(commentsPath, {
          token,
          fetchFn: deps.fetchFn,
          apiBaseUrl: deps.apiBaseUrl,
        }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<RawCommentItem>));

        const fullBody = (pr.body ?? "").trim();
        let bodyExcerpt = truncateText(fullBody, 2400);
        let truncated = fullBody.length > bodyExcerpt.length;

        const mappedComments = (Array.isArray(rawComments) ? rawComments : [])
          .slice(-8)
          .map((c) => ({
            author: c.user?.login ?? "unknown",
            createdAt: c.created_at ?? "",
            body: truncateText(c.body ?? "", 500),
          }));

        const basePayload = {
          repo: `${safeOwner}/${safeRepo}`,
          number: pr.number ?? number,
          title: truncateText(pr.title ?? "", 220),
          state: pr.state ?? "open",
          draft: pr.draft === true,
          merged: pr.merged === true,
          author: pr.user?.login ?? "unknown",
          headRef: pr.head?.ref ?? "",
          baseRef: pr.base?.ref ?? "",
          mergeable: typeof pr.mergeable === "boolean" ? pr.mergeable : null,
          mergeableState: typeof pr.mergeable_state === "string" ? pr.mergeable_state : null,
          additions: Math.trunc(pr.additions ?? 0),
          deletions: Math.trunc(pr.deletions ?? 0),
          changedFiles: Math.trunc(pr.changed_files ?? 0),
          commits: Math.trunc(pr.commits ?? 0),
          htmlUrl: pr.html_url ?? "",
        };

        const commentsFit = capArrayToBudget(mappedComments, (recentComments, isTrunc) => ({
          ...basePayload,
          bodyExcerpt,
          recentComments,
          truncated: truncated || isTrunc,
        }));
        truncated = truncated || commentsFit.truncated;

        while (
          bodyExcerpt.length > 0 &&
          jsonByteLength({
            ...basePayload,
            bodyExcerpt,
            recentComments: commentsFit.kept,
            truncated,
          }) > MAX_TOOL_JSON_BYTES
        ) {
          bodyExcerpt = truncateText(bodyExcerpt, Math.floor(bodyExcerpt.length * 0.75));
          truncated = true;
        }

        return {
          ...basePayload,
          bodyExcerpt,
          recentComments: commentsFit.kept,
          truncated,
        };
      }),
    ),

    lc_github_list_issues: McpToolAccess.localChat(({ owner, repo, state, labels, limit }) =>
      Effect.gen(function* () {
        const safeOwner = yield* validateRepoSegment(owner, "owner");
        const safeRepo = yield* validateRepoSegment(repo, "repo");
        const { token } = yield* requireGitHubReady(deps);
        const resolvedState = state ?? "open";
        const perPage = limit ?? 15;

        const params = new URLSearchParams({
          state: resolvedState,
          per_page: String(Math.min(perPage + 10, 50)),
        });
        if (labels !== undefined && labels.trim().length > 0) {
          params.set("labels", labels.trim());
        }

        const raw = yield* githubApiFetch<ReadonlyArray<RawIssueItem>>(
          `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/issues?${params.toString()}`,
          { token, fetchFn: deps.fetchFn, apiBaseUrl: deps.apiBaseUrl },
        ).pipe(Effect.mapError(mapGitHubError));

        const mapped = (Array.isArray(raw) ? raw : [])
          .filter((item) => item.pull_request === undefined)
          .slice(0, perPage)
          .map((item) => ({
            number: item.number ?? 0,
            title: truncateText(item.title ?? "", 180),
            state: item.state ?? resolvedState,
            author: item.user?.login ?? "unknown",
            labels: (item.labels ?? [])
              .map((l: { readonly name?: string } | string) =>
                typeof l === "string" ? l : (l.name ?? ""),
              )
              .filter(Boolean)
              .slice(0, 10),
            comments: Math.trunc(item.comments ?? 0),
            updatedAt: item.updated_at ?? "",
            htmlUrl: item.html_url ?? "",
          }));

        const repoLabel = `${safeOwner}/${safeRepo}`;
        const { kept, truncated } = capArrayToBudget(mapped, (issues, isTrunc) => ({
          repo: repoLabel,
          state: resolvedState,
          issues,
          truncated: isTrunc,
        }));

        return {
          repo: repoLabel,
          state: resolvedState,
          issues: kept,
          truncated,
        };
      }),
    ),

    lc_github_ci_status: McpToolAccess.localChat(({ owner, repo, ref }) =>
      Effect.gen(function* () {
        const safeOwner = yield* validateRepoSegment(owner, "owner");
        const safeRepo = yield* validateRepoSegment(repo, "repo");
        const safeRef = yield* validateRef(ref);
        const { token } = yield* requireGitHubReady(deps);
        const encodedRef = safeRef
          .split("/")
          .map((part) => encodeURIComponent(part))
          .join("/");
        const basePath = `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/commits/${encodedRef}`;

        const [checksRaw, statusRaw] = yield* Effect.all([
          githubApiFetch<RawCheckRunsResponse>(`${basePath}/check-runs?per_page=30`, {
            token,
            fetchFn: deps.fetchFn,
            apiBaseUrl: deps.apiBaseUrl,
          }).pipe(Effect.mapError(mapGitHubError)),
          githubApiFetch<RawCommitStatusResponse>(`${basePath}/status`, {
            token,
            fetchFn: deps.fetchFn,
            apiBaseUrl: deps.apiBaseUrl,
          }).pipe(Effect.mapError(mapGitHubError)),
        ]);

        const allCheckRuns = (checksRaw.check_runs ?? []).map((run) => ({
          name: truncateText(run.name ?? "check", 120),
          status: run.status ?? "unknown",
          conclusion: typeof run.conclusion === "string" ? run.conclusion : null,
          detailsUrl:
            typeof run.details_url === "string"
              ? run.details_url
              : typeof run.html_url === "string"
                ? run.html_url
                : null,
        }));

        const allStatuses = (statusRaw.statuses ?? []).map((st) => ({
          context: truncateText(st.context ?? "status", 120),
          state: st.state ?? "unknown",
          description:
            typeof st.description === "string" ? truncateText(st.description, 160) : null,
          targetUrl: typeof st.target_url === "string" ? st.target_url : null,
        }));

        const repoLabel = `${safeOwner}/${safeRepo}`;
        const combinedState = statusRaw.state ?? "unknown";

        const checksFit = capArrayToBudget(allCheckRuns, (checkRuns, isTrunc) => ({
          repo: repoLabel,
          ref: safeRef,
          combinedState,
          checkRuns,
          commitStatuses: [],
          truncated: isTrunc,
        }));

        const statusesFit = capArrayToBudget(allStatuses, (commitStatuses, isTrunc) => ({
          repo: repoLabel,
          ref: safeRef,
          combinedState,
          checkRuns: checksFit.kept,
          commitStatuses,
          truncated: checksFit.truncated || isTrunc,
        }));

        return {
          repo: repoLabel,
          ref: safeRef,
          combinedState,
          checkRuns: checksFit.kept,
          commitStatuses: statusesFit.kept,
          truncated: checksFit.truncated || statusesFit.truncated,
        };
      }),
    ),

    lc_github_search_code: McpToolAccess.localChat(({ query, limit }) =>
      Effect.gen(function* () {
        const { token } = yield* requireGitHubReady(deps);
        const perPage = limit ?? 10;

        const raw = yield* githubApiFetch<RawSearchCodeResponse>(
          `/search/code?q=${encodeURIComponent(query)}&per_page=${perPage}`,
          { token, fetchFn: deps.fetchFn, apiBaseUrl: deps.apiBaseUrl },
        ).pipe(Effect.mapError(mapGitHubError));

        const totalCount = Math.trunc(raw.total_count ?? 0);
        const mapped = (raw.items ?? []).map((item) => ({
          name: truncateText(item.name ?? "", 120),
          path: truncateText(item.path ?? "", 220),
          repo: item.repository?.full_name ?? "",
          sha: (item.sha ?? "").slice(0, 12),
          htmlUrl: item.html_url ?? "",
        }));

        const { kept, truncated } = capArrayToBudget(mapped, (items, isTrunc) => ({
          query,
          totalCount,
          items,
          truncated: isTrunc,
        }));

        return {
          query,
          totalCount,
          items: kept,
          truncated,
        };
      }),
    ),

    lc_github_create_issue: McpToolAccess.localChat(({ owner, repo, title, body, labels }) =>
      Effect.gen(function* () {
        const safeOwner = yield* validateRepoSegment(owner, "owner");
        const safeRepo = yield* validateRepoSegment(repo, "repo");
        const { context, token } = yield* requireGitHubReady(deps);
        const confirm = yield* LocalChatConfirm.LocalChatConfirm;

        const repoLabel = `${safeOwner}/${safeRepo}`;
        const decision = yield* confirm.request({
          threadId: context.threadId,
          plugin: GITHUB_PLUGIN_ID,
          tool: "lc_github_create_issue",
          title: `Create GitHub issue in ${repoLabel}?`,
          summary: truncateText(title, 160),
          details: {
            repo: repoLabel,
            title,
            ...(body !== undefined ? { bodyExcerpt: truncateText(body, 300) } : {}),
            ...(labels !== undefined && labels.length > 0 ? { labels } : {}),
          },
        });

        if (decision !== "accepted") {
          return {
            confirmed: false,
            decision,
            message:
              decision === "declined"
                ? "User declined creating the GitHub issue."
                : "Confirmation expired before creating the GitHub issue.",
          };
        }

        const created = yield* githubApiFetch<RawIssueItem>(
          `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/issues`,
          {
            token,
            method: "POST",
            body: {
              title,
              ...(body !== undefined ? { body } : {}),
              ...(labels !== undefined && labels.length > 0 ? { labels } : {}),
            },
            fetchFn: deps.fetchFn,
            apiBaseUrl: deps.apiBaseUrl,
          },
        ).pipe(Effect.mapError(mapGitHubError));

        return {
          confirmed: true,
          decision: "accepted",
          issue: {
            number: created.number ?? 0,
            title: truncateText(created.title ?? title, 200),
            state: created.state ?? "open",
            htmlUrl: created.html_url ?? "",
          },
        };
      }),
    ),

    lc_github_comment: McpToolAccess.localChat(({ owner, repo, number, body }) =>
      Effect.gen(function* () {
        const safeOwner = yield* validateRepoSegment(owner, "owner");
        const safeRepo = yield* validateRepoSegment(repo, "repo");
        const { context, token } = yield* requireGitHubReady(deps);
        const confirm = yield* LocalChatConfirm.LocalChatConfirm;

        const repoLabel = `${safeOwner}/${safeRepo}#${number}`;
        const decision = yield* confirm.request({
          threadId: context.threadId,
          plugin: GITHUB_PLUGIN_ID,
          tool: "lc_github_comment",
          title: `Post comment on ${repoLabel}?`,
          summary: truncateText(body, 160),
          details: {
            repo: `${safeOwner}/${safeRepo}`,
            number,
            bodyExcerpt: truncateText(body, 300),
          },
        });

        if (decision !== "accepted") {
          return {
            confirmed: false,
            decision,
            message:
              decision === "declined"
                ? "User declined posting the GitHub comment."
                : "Confirmation expired before posting the GitHub comment.",
          };
        }

        const created = yield* githubApiFetch<RawCommentItem>(
          `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/issues/${number}/comments`,
          {
            token,
            method: "POST",
            body: { body },
            fetchFn: deps.fetchFn,
            apiBaseUrl: deps.apiBaseUrl,
          },
        ).pipe(Effect.mapError(mapGitHubError));

        return {
          confirmed: true,
          decision: "accepted",
          comment: {
            id: created.id ?? 0,
            htmlUrl: created.html_url ?? "",
            bodyExcerpt: truncateText(created.body ?? body, 300),
          },
        };
      }),
    ),
  });

export const makeGitHubMcpLayer = (deps: GitHubRuntimeDeps = {}) =>
  McpHttpServer.toolkitRegistration(GitHubToolkit, makeGitHubHandlers(deps));

export const githubMcpLayer = makeGitHubMcpLayer();
