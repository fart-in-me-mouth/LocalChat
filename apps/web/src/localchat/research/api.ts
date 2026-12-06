import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { lcFetch } from "../api";
import { useLocalChatEvents } from "../events";

export const DEEP_RESEARCH_PHASES = [
  "planning",
  "searching",
  "reading",
  "synthesizing",
  "complete",
] as const;

export type DeepResearchPhase = (typeof DEEP_RESEARCH_PHASES)[number];
export type DeepResearchMode = "web-and-sources" | "sources-only" | "builtin-web";
export type DeepResearchSearchProvider =
  | "builtin"
  | "tavily"
  | "brave"
  | "exa"
  | "searxng"
  | "none";

export interface DeepResearchReadiness {
  readonly ready: boolean;
  readonly mode: DeepResearchMode;
  readonly searchProvider: DeepResearchSearchProvider;
  readonly sourceCount: number;
  /** Whether the chat's project is project-only, as the server resolved it. */
  readonly isolated: boolean;
  readonly warning?: string | undefined;
}

export interface DeepResearchProgressStep {
  readonly phase: DeepResearchPhase;
  readonly summary: string;
  readonly queries?: ReadonlyArray<string> | undefined;
  readonly sourcesRead?: number | undefined;
  readonly at: string;
}

export interface DeepResearchProgressResponse {
  readonly steps: ReadonlyArray<DeepResearchProgressStep>;
}

const VALID_PHASES = new Set<string>(DEEP_RESEARCH_PHASES);
const MAX_CLIENT_STEPS = 30;

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status})`);
  }
  return payload as T;
}

function parseProgressStep(raw: unknown): DeepResearchProgressStep | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.phase !== "string" || !VALID_PHASES.has(rec.phase)) return null;
  if (typeof rec.summary !== "string" || rec.summary.trim().length === 0) return null;

  const queries = Array.isArray(rec.queries)
    ? rec.queries.filter((q): q is string => typeof q === "string" && q.trim().length > 0)
    : undefined;
  const sourcesRead =
    typeof rec.sourcesRead === "number" && Number.isFinite(rec.sourcesRead)
      ? Math.max(0, Math.floor(rec.sourcesRead))
      : undefined;
  const at = typeof rec.at === "string" && rec.at.length > 0 ? rec.at : new Date().toISOString();

  return {
    phase: rec.phase as DeepResearchPhase,
    summary: rec.summary,
    ...(queries !== undefined && queries.length > 0 ? { queries } : {}),
    ...(sourcesRead !== undefined ? { sourcesRead } : {}),
    at,
  };
}

function appendStep(
  prev: ReadonlyArray<DeepResearchProgressStep>,
  step: DeepResearchProgressStep,
): ReadonlyArray<DeepResearchProgressStep> {
  const duplicate = prev.some(
    (entry) => entry.at === step.at && entry.phase === step.phase && entry.summary === step.summary,
  );
  if (duplicate) return prev;
  const next = [...prev, step];
  return next.length > MAX_CLIENT_STEPS ? next.slice(next.length - MAX_CLIENT_STEPS) : next;
}

async function fetchResearchReadiness(options: {
  readonly scope: string;
  readonly threadId?: string | undefined;
}): Promise<DeepResearchReadiness> {
  const params = new URLSearchParams();
  params.set("scope", options.scope);
  if (options.threadId) {
    params.set("threadId", options.threadId);
  }
  const response = await lcFetch(`/api/localchat/research/readiness?${params.toString()}`);
  return parseJsonOrThrow<DeepResearchReadiness>(response);
}

async function fetchResearchProgress(threadId: string): Promise<DeepResearchProgressResponse> {
  const params = new URLSearchParams({ threadId });
  const response = await lcFetch(`/api/localchat/research/progress?${params.toString()}`);
  return parseJsonOrThrow<DeepResearchProgressResponse>(response);
}

/**
 * Loads Deep Research readiness for a chat or project and refreshes automatically when
 * plugins or project sources change.
 */
export function useResearchReadiness(scope: string, threadId?: string | undefined) {
  const gt = useGT();
  const requestKey = `${scope}|${threadId ?? ""}`;
  const loadFailedMessage = gt`Failed to check Deep Research readiness.`;
  const [state, setState] = useState<{
    readonly key: string | null;
    readonly readiness: DeepResearchReadiness | null;
    readonly error: string | null;
  }>({
    key: null,
    readiness: null,
    error: null,
  });

  const refresh = async () => {
    try {
      const next = await fetchResearchReadiness({ scope, threadId });
      setState({ key: requestKey, readiness: next, error: null });
    } catch (err) {
      setState((prev) => ({
        key: requestKey,
        readiness: prev.key === requestKey ? prev.readiness : null,
        error: err instanceof Error ? err.message : loadFailedMessage,
      }));
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads Deep Research readiness from the local server when scope or isolation changes.
  useEffect(() => {
    let cancelled = false;
    void fetchResearchReadiness({ scope, threadId })
      .then((next) => {
        if (cancelled) return;
        setState({ key: requestKey, readiness: next, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          key: requestKey,
          readiness: null,
          error: err instanceof Error ? err.message : loadFailedMessage,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [scope, threadId, requestKey, loadFailedMessage]);

  useLocalChatEvents("plugins", () => {
    void refresh();
  });
  useLocalChatEvents("sources", () => {
    void refresh();
  });

  const settled = state.key === requestKey;
  return {
    readiness: settled ? state.readiness : null,
    loading: !settled,
    error: settled ? state.error : null,
    refresh,
  };
}

/**
 * Subscribes to live `"research"` SSE progress events for `threadId` and hydrates from the
 * server's per-thread progress buffer on mount and reconnect (`ready`).
 */
export function useThreadResearchProgress(threadId: string | null | undefined) {
  const [state, setState] = useState<{
    readonly threadId: string | null;
    readonly hydrated: boolean;
    readonly steps: ReadonlyArray<DeepResearchProgressStep>;
  }>({
    threadId: null,
    hydrated: false,
    steps: [],
  });

  const loadProgress = async (targetThreadId: string) => {
    try {
      const res = await fetchResearchProgress(targetThreadId);
      const parsed = res.steps
        .map(parseProgressStep)
        .filter((step): step is DeepResearchProgressStep => step !== null);
      setState({ threadId: targetThreadId, hydrated: true, steps: parsed });
    } catch {
      setState((prev) =>
        prev.threadId === targetThreadId
          ? { ...prev, hydrated: true }
          : { threadId: targetThreadId, hydrated: true, steps: [] },
      );
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrates buffered Deep Research progress steps when switching threads.
  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    void fetchResearchProgress(threadId)
      .then((res) => {
        if (cancelled) return;
        const parsed = res.steps
          .map(parseProgressStep)
          .filter((step): step is DeepResearchProgressStep => step !== null);
        setState({ threadId, hydrated: true, steps: parsed });
      })
      .catch(() => {
        if (!cancelled) setState({ threadId, hydrated: true, steps: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  useLocalChatEvents("research", (event) => {
    if (!threadId) return;
    if (event.topic === "ready") {
      void loadProgress(threadId);
      return;
    }
    if (event.topic !== "research" || event.thread !== threadId) return;
    const step = parseProgressStep(event.data);
    if (!step) return;
    setState((prev) => ({
      threadId,
      hydrated: true,
      steps: prev.threadId === threadId ? appendStep(prev.steps, step) : [step],
    }));
  });

  const matching = Boolean(threadId) && state.threadId === threadId;
  const steps = matching ? state.steps : [];
  const latestStep = steps.length > 0 ? steps[steps.length - 1] : null;
  const loading = Boolean(threadId) && (!matching || !state.hydrated);

  return {
    steps,
    latestStep,
    loading,
    refresh: () => (threadId ? loadProgress(threadId) : Promise.resolve()),
  };
}
