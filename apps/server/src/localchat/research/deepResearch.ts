import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { getPlugin, type WebSearchProvider } from "../../persistence/LocalChatPlugins.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import * as LocalChatSecrets from "../LocalChatSecrets.ts";
import { localChatRoute } from "../http/guard.ts";
import * as LocalChatToolContext from "../mcp/LocalChatToolContext.ts";
import { localChatTool } from "../mcp/toolkits/core/tools.ts";

const DEEP_RESEARCH_PHASES = [
  "planning",
  "searching",
  "reading",
  "synthesizing",
  "complete",
] as const;

export type DeepResearchPhase = (typeof DEEP_RESEARCH_PHASES)[number];
export type DeepResearchMode = "web-and-sources" | "sources-only" | "builtin-web";
export type DeepResearchSearchProvider = WebSearchProvider | "none";

export interface DeepResearchReadinessOptions {
  readonly isolated: boolean;
  readonly scope: string;
  readonly threadId?: string | undefined;
}

export interface DeepResearchReadiness {
  readonly ready: boolean;
  readonly mode: DeepResearchMode;
  readonly searchProvider: DeepResearchSearchProvider;
  readonly sourceCount: number;
  readonly warning?: string | undefined;
}

export interface DeepResearchProgressStep {
  readonly phase: DeepResearchPhase;
  readonly summary: string;
  readonly queries?: ReadonlyArray<string> | undefined;
  readonly sourcesRead?: number | undefined;
  readonly at: string;
}

export const MAX_RESEARCH_PROGRESS_STEPS = 30;
const MAX_TRACKED_THREADS = 200;

const DEDICATED_KEY_PROVIDERS = new Set<WebSearchProvider>(["tavily", "brave", "exa"]);

const encodeStringArray = (values: ReadonlyArray<string>): string => JSON.stringify(values);

const countReadySources = Effect.fn("DeepResearch.countReadySources")(function* (
  sql: SqlClient.SqlClient,
  scopes: ReadonlyArray<string>,
) {
  const uniqueScopes = [...new Set(scopes)];
  if (uniqueScopes.length === 0) return 0;
  const scopesJson = encodeStringArray(uniqueScopes);
  const row = (yield* sql<{ count: number }>`
    SELECT COUNT(*) AS count
    FROM lc_source_files
    WHERE removed = 0
      AND status = 'ready'
      AND scope IN (SELECT value FROM json_each(${scopesJson}))
  `)[0];
  return row?.count ?? 0;
});

/**
 * Evaluates whether Deep Research can run in the given scope, inspecting `web-search` plugin
 * configuration, stored API keys in `LocalChatSecrets`, and ready indexed `lc_source_files`.
 */
export const checkDeepResearchReadiness = Effect.fn("DeepResearch.checkDeepResearchReadiness")(
  function* (
    sql: SqlClient.SqlClient,
    secrets: LocalChatSecrets.LocalChatSecrets["Service"],
    options: DeepResearchReadinessOptions,
  ) {
    const scopes = [
      options.scope,
      ...(options.threadId ? [`thread:${options.threadId}`] : []),
      ...(options.isolated ? [] : [""]),
    ];
    const sourceCount = yield* countReadySources(sql, scopes);

    if (options.isolated) {
      if (sourceCount === 0) {
        return {
          ready: false,
          mode: "sources-only" as const,
          searchProvider: "none" as const,
          sourceCount,
          warning:
            "This project is isolated (no internet access) and has no indexed sources yet. Upload files in Project Sources to run Deep Research.",
        } satisfies DeepResearchReadiness;
      }
      return {
        ready: true,
        mode: "sources-only" as const,
        searchProvider: "none" as const,
        sourceCount,
        warning:
          "This project is isolated, so Deep Research stays strictly inside your project sources with no internet access.",
      } satisfies DeepResearchReadiness;
    }

    const webPlugin = yield* getPlugin(sql, secrets, "web-search");
    if (!webPlugin.enabled) {
      if (sourceCount === 0) {
        return {
          ready: false,
          mode: "sources-only" as const,
          searchProvider: "none" as const,
          sourceCount,
          warning:
            "Web Search is disabled and no indexed project sources were found. Enable Web Search in Plugins or upload project sources to run Deep Research.",
        } satisfies DeepResearchReadiness;
      }
      return {
        ready: true,
        mode: "sources-only" as const,
        searchProvider: "none" as const,
        sourceCount,
        warning:
          "Web Search is disabled, so Deep Research will search only your indexed sources. Enable Web Search in Plugins to include live web results.",
      } satisfies DeepResearchReadiness;
    }

    const rawProvider =
      typeof webPlugin.config.provider === "string"
        ? (webPlugin.config.provider as WebSearchProvider)
        : "builtin";
    const searxngUrl =
      typeof webPlugin.config.searxngUrl === "string" ? webPlugin.config.searxngUrl.trim() : "";

    const hasDedicatedProvider =
      (DEDICATED_KEY_PROVIDERS.has(rawProvider) && webPlugin.hasSecret) ||
      (rawProvider === "searxng" && searxngUrl.length > 0);

    if (hasDedicatedProvider) {
      return {
        ready: true,
        mode: "web-and-sources" as const,
        searchProvider: rawProvider,
        sourceCount,
      } satisfies DeepResearchReadiness;
    }

    return {
      ready: true,
      mode: "builtin-web" as const,
      searchProvider: "builtin" as const,
      sourceCount,
      warning:
        "Using built-in keyless web search (best-effort coverage). Adding a Brave or Tavily API key in Plugins -> Web Search gives broader real-time web coverage.",
    } satisfies DeepResearchReadiness;
  },
);

// Bounded in-memory per-thread progress ring buffer so reconnecting/reloading clients can read
// current progress without touching SQLite or introducing migrations.
const progressByThread = new Map<string, Array<DeepResearchProgressStep>>();

function recordDeepResearchProgress(
  threadId: string,
  step: DeepResearchProgressStep,
  maxSteps = MAX_RESEARCH_PROGRESS_STEPS,
): number {
  const cap = Math.max(1, maxSteps);
  const existing = progressByThread.get(threadId) ?? [];
  // Refresh insertion order for bounded LRU eviction across threads.
  progressByThread.delete(threadId);
  const next = [...existing, step];
  if (next.length > cap) {
    next.splice(0, next.length - cap);
  }
  progressByThread.set(threadId, next);

  if (progressByThread.size > MAX_TRACKED_THREADS) {
    const oldestKey = progressByThread.keys().next().value;
    if (oldestKey !== undefined) {
      progressByThread.delete(oldestKey);
    }
  }
  return next.length;
}

export function getDeepResearchProgress(threadId: string): ReadonlyArray<DeepResearchProgressStep> {
  const steps = progressByThread.get(threadId);
  return steps ? [...steps] : [];
}

export function clearDeepResearchProgress(threadId?: string): void {
  if (threadId === undefined) {
    progressByThread.clear();
  } else {
    progressByThread.delete(threadId);
  }
}

const DeepResearchPhaseSchema = Schema.Literals(DEEP_RESEARCH_PHASES);

const ResearchProgressTool = Tool.make("lc_research_progress", {
  ...localChatTool,
  description:
    "Report live Deep Research progress to the user interface as you move through planning, searching, reading, synthesizing, and complete phases. Works in isolated projects without confirmation.",
  parameters: Schema.Struct({
    phase: DeepResearchPhaseSchema,
    summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(280)),
    queries: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))).check(
        Schema.isMaxLength(12),
      ),
    ),
    sourcesRead: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })),
    ),
  }),
  success: Schema.Struct({
    recorded: Schema.Boolean,
    stepCount: Schema.Int,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DeepResearchToolkit = Toolkit.make(ResearchProgressTool);

const deepResearchHandlers = McpToolAccess.toLayer(DeepResearchToolkit, {
  lc_research_progress: McpToolAccess.localChat(({ phase, summary, queries, sourcesRead }) =>
    Effect.gen(function* () {
      // Uses LocalChatToolContext.current (not requireNetwork) so isolated projects work too.
      const context = yield* LocalChatToolContext.current;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const cleanedSummary = summary.trim().slice(0, 280);
      if (cleanedSummary.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Research progress summary must not be empty.",
        });
      }

      const cleanedQueries =
        queries !== undefined
          ? queries
              .map((q) => q.trim().slice(0, 200))
              .filter((q) => q.length > 0)
              .slice(0, 12)
          : undefined;

      const at = DateTime.formatIso(yield* DateTime.now);
      const step: DeepResearchProgressStep = {
        phase,
        summary: cleanedSummary,
        ...(cleanedQueries !== undefined && cleanedQueries.length > 0
          ? { queries: cleanedQueries }
          : {}),
        ...(sourcesRead !== undefined ? { sourcesRead } : {}),
        at,
      };

      const stepCount = recordDeepResearchProgress(context.threadId, step);
      yield* events.publish({
        topic: "research",
        thread: context.threadId,
        data: step,
      });

      return { recorded: true, stepCount };
    }),
  ),
});

export const deepResearchMcpLayer = McpHttpServer.toolkitRegistration(
  DeepResearchToolkit,
  deepResearchHandlers,
);

const readinessRoute = localChatRoute(
  "GET",
  "/api/localchat/research/readiness",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const threadId = url?.searchParams.get("threadId")?.trim() || undefined;
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;

    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        // A chat filed in a folder takes the folder as its scope, whatever the client passed.
        const filed =
          threadId === undefined
            ? undefined
            : (yield* sql<{ scope: string }>`
                SELECT scope FROM lc_thread_scope WHERE thread_id = ${threadId}
              `)[0]?.scope;
        const scope = filed ?? url?.searchParams.get("scope") ?? "";
        const isolated =
          scope.length > 0 &&
          (yield* sql<{ isolated: number }>`
            SELECT isolated FROM lc_projects WHERE id = ${scope}
          `)[0]?.isolated === 1;
        const readiness = yield* checkDeepResearchReadiness(sql, secrets, {
          isolated,
          scope,
          ...(threadId !== undefined ? { threadId } : {}),
        });
        return { ...readiness, isolated };
      }),
    );

    if (outcome._tag === "Failure") {
      const message =
        outcome.failure instanceof Error
          ? outcome.failure.message
          : "Could not check Deep Research readiness.";
      return HttpServerResponse.jsonUnsafe({ error: message }, { status: 500 });
    }

    return HttpServerResponse.jsonUnsafe(outcome.success);
  }),
);

const progressRoute = localChatRoute(
  "GET",
  "/api/localchat/research/progress",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Option.getOrUndefined(requestUrl(request));
    const threadId = url?.searchParams.get("threadId")?.trim() ?? "";
    const steps = threadId.length > 0 ? getDeepResearchProgress(threadId) : [];
    return HttpServerResponse.jsonUnsafe({ steps });
  }),
);

export const deepResearchHttpLayer = Layer.mergeAll(readinessRoute, progressRoute);
