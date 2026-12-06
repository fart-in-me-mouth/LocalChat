import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatTool } from "../../mcp/toolkits/core/tools.ts";

const githubToolDeps = [...localChatTool.dependencies, LocalChatSecrets.LocalChatSecrets];

const OwnerSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const RepoSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const StateSchema = Schema.Literals(["open", "closed", "all"]);

const PullRequestSummarySchema = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  draft: Schema.Boolean,
  author: Schema.String,
  headRef: Schema.String,
  baseRef: Schema.String,
  updatedAt: Schema.String,
  htmlUrl: Schema.String,
});

const IssueSummarySchema = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  author: Schema.String,
  labels: Schema.Array(Schema.String),
  comments: Schema.Int,
  updatedAt: Schema.String,
  htmlUrl: Schema.String,
});

const ListPrsTool = Tool.make("lc_github_list_prs", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description: "List pull requests in a GitHub repository.",
  parameters: Schema.Struct({
    owner: OwnerSchema,
    repo: RepoSchema,
    state: Schema.optionalKey(StateSchema),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
  }),
  success: Schema.Struct({
    repo: Schema.String,
    state: StateSchema,
    pullRequests: Schema.Array(PullRequestSummarySchema),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GetPrTool = Tool.make("lc_github_get_pr", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description:
    "Get detailed information about a GitHub pull request including diff stats, mergeable status, body excerpt, and recent comments.",
  parameters: Schema.Struct({
    owner: OwnerSchema,
    repo: RepoSchema,
    number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  success: Schema.Struct({
    repo: Schema.String,
    number: Schema.Int,
    title: Schema.String,
    state: Schema.String,
    draft: Schema.Boolean,
    merged: Schema.Boolean,
    author: Schema.String,
    headRef: Schema.String,
    baseRef: Schema.String,
    mergeable: Schema.NullOr(Schema.Boolean),
    mergeableState: Schema.NullOr(Schema.String),
    additions: Schema.Int,
    deletions: Schema.Int,
    changedFiles: Schema.Int,
    commits: Schema.Int,
    htmlUrl: Schema.String,
    bodyExcerpt: Schema.String,
    recentComments: Schema.Array(
      Schema.Struct({
        author: Schema.String,
        createdAt: Schema.String,
        body: Schema.String,
      }),
    ),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListIssuesTool = Tool.make("lc_github_list_issues", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description: "List issues in a GitHub repository (excluding pull requests).",
  parameters: Schema.Struct({
    owner: OwnerSchema,
    repo: RepoSchema,
    state: Schema.optionalKey(StateSchema),
    labels: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
  }),
  success: Schema.Struct({
    repo: Schema.String,
    state: StateSchema,
    issues: Schema.Array(IssueSummarySchema),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CiStatusTool = Tool.make("lc_github_ci_status", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description: "Inspect GitHub CI check-runs and commit statuses for a commit SHA, branch, or tag.",
  parameters: Schema.Struct({
    owner: OwnerSchema,
    repo: RepoSchema,
    ref: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  }),
  success: Schema.Struct({
    repo: Schema.String,
    ref: Schema.String,
    combinedState: Schema.String,
    checkRuns: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        status: Schema.String,
        conclusion: Schema.NullOr(Schema.String),
        detailsUrl: Schema.NullOr(Schema.String),
      }),
    ),
    commitStatuses: Schema.Array(
      Schema.Struct({
        context: Schema.String,
        state: Schema.String,
        description: Schema.NullOr(Schema.String),
        targetUrl: Schema.NullOr(Schema.String),
      }),
    ),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SearchCodeTool = Tool.make("lc_github_search_code", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description: "Search code across GitHub repositories using GitHub code search syntax.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))),
  }),
  success: Schema.Struct({
    query: Schema.String,
    totalCount: Schema.Int,
    items: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        path: Schema.String,
        repo: Schema.String,
        sha: Schema.String,
        htmlUrl: Schema.String,
      }),
    ),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CreateIssueTool = Tool.make("lc_github_create_issue", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description:
    "Create a new GitHub issue in a repository. Always asks the user for confirmation before posting.",
  parameters: Schema.Struct({
    owner: OwnerSchema,
    repo: RepoSchema,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
    labels: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
    ),
  }),
  success: Schema.Struct({
    confirmed: Schema.Boolean,
    decision: Schema.String,
    issue: Schema.optionalKey(
      Schema.Struct({
        number: Schema.Int,
        title: Schema.String,
        state: Schema.String,
        htmlUrl: Schema.String,
      }),
    ),
    message: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CommentTool = Tool.make("lc_github_comment", {
  ...localChatTool,
  dependencies: githubToolDeps,
  description:
    "Post a comment on a GitHub issue or pull request. Always asks the user for confirmation before posting.",
  parameters: Schema.Struct({
    owner: OwnerSchema,
    repo: RepoSchema,
    number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    body: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_000)),
  }),
  success: Schema.Struct({
    confirmed: Schema.Boolean,
    decision: Schema.String,
    comment: Schema.optionalKey(
      Schema.Struct({
        id: Schema.Number,
        htmlUrl: Schema.String,
        bodyExcerpt: Schema.String,
      }),
    ),
    message: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const GitHubToolkit = Toolkit.make(
  ListPrsTool,
  GetPrTool,
  ListIssuesTool,
  CiStatusTool,
  SearchCodeTool,
  CreateIssueTool,
  CommentTool,
);
