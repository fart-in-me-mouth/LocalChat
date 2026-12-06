import { msg } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";
import { lcFetch, lcPost } from "../api";
import { useLocalChatEvents } from "../events";

export interface ResponseStyle {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instruction: string;
}

export interface ResponseStylesSnapshot {
  readonly activeId: string;
  readonly builtin: ReadonlyArray<ResponseStyle>;
  readonly custom: ReadonlyArray<ResponseStyle>;
}

export interface UpsertCustomStyleInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  readonly instruction: string;
}

export interface GlobalSearchChatHit {
  readonly id: string;
  readonly threadId: string;
  readonly title: string;
  readonly projectId: string;
  readonly scope: string;
  readonly snippet: string;
  readonly updatedAt: string;
}

export interface GlobalSearchSourceHit {
  readonly id: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly scope: string;
  readonly page: number | null;
  readonly seq: number;
  readonly snippet: string;
}

export interface GlobalSearchArtifactHit {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly scope: string;
  readonly snippet: string;
  readonly updatedAt: string;
}

export interface GlobalSearchMemoryHit {
  readonly id: string;
  readonly scope: string;
  readonly body: string;
}

export interface GlobalSearchResults {
  readonly chats: ReadonlyArray<GlobalSearchChatHit>;
  readonly sources: ReadonlyArray<GlobalSearchSourceHit>;
  readonly artifacts: ReadonlyArray<GlobalSearchArtifactHit>;
  readonly memories: ReadonlyArray<GlobalSearchMemoryHit>;
}

export interface ContextUsageItem {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly scope?: string | undefined;
  readonly removed?: boolean | undefined;
}

export interface RunContextUsage {
  readonly runId: string;
  readonly memoriesCount: number;
  readonly sourcesCount: number;
  readonly pastMessagesCount: number;
  readonly items: ReadonlyArray<ContextUsageItem>;
}

const EMPTY_GLOBAL_SEARCH_RESULTS: GlobalSearchResults = {
  chats: [],
  sources: [],
  artifacts: [],
  memories: [],
};

const EMPTY_STYLES_SNAPSHOT: ResponseStylesSnapshot = {
  activeId: "normal",
  builtin: [],
  custom: [],
};

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const json = (await response.json()) as { readonly error?: unknown };
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error;
  } catch {
    // Response may not be JSON.
  }
  return fallback;
}

async function fetchResponseStyles(signal?: AbortSignal): Promise<ResponseStylesSnapshot | null> {
  const response = await lcFetch("/api/localchat/styles", signal ? { signal } : {});
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, m(msg("Could not load response styles."))));
  }
  return (await response.json()) as ResponseStylesSnapshot;
}

async function setActiveResponseStyle(id: string): Promise<ResponseStylesSnapshot> {
  const response = await lcPost("/api/localchat/styles/active", { id });
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, m(msg("Could not update active response style."))),
    );
  }
  return (await response.json()) as ResponseStylesSnapshot;
}

async function upsertCustomResponseStyle(
  input: UpsertCustomStyleInput,
): Promise<ResponseStylesSnapshot & { readonly style: ResponseStyle }> {
  const response = await lcPost("/api/localchat/styles/custom", input);
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, m(msg("Could not save custom response style."))),
    );
  }
  return (await response.json()) as ResponseStylesSnapshot & { readonly style: ResponseStyle };
}

async function deleteCustomResponseStyle(id: string): Promise<ResponseStylesSnapshot> {
  const response = await lcPost("/api/localchat/styles/delete", { id });
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, m(msg("Could not delete custom response style."))),
    );
  }
  return (await response.json()) as ResponseStylesSnapshot;
}

async function searchLocalChatGlobal(
  query: string,
  opts?: {
    readonly limit?: number | undefined;
    readonly scope?: string | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<GlobalSearchResults> {
  const trimmed = query.trim();
  if (!trimmed) return EMPTY_GLOBAL_SEARCH_RESULTS;
  const params = new URLSearchParams({ q: trimmed });
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  if (opts?.scope !== undefined && opts.scope.length > 0) params.set("scope", opts.scope);
  const response = await lcFetch(
    `/api/localchat/search?${params.toString()}`,
    opts?.signal ? { signal: opts.signal } : {},
  );
  if (response.status === 403 || response.status === 404) return EMPTY_GLOBAL_SEARCH_RESULTS;
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, m(msg("Search is unavailable right now."))));
  }
  return (await response.json()) as GlobalSearchResults;
}

async function fetchThreadContextUsage(
  threadId: string,
  opts?: { readonly signal?: AbortSignal | undefined },
): Promise<ReadonlyArray<RunContextUsage>> {
  const trimmed = threadId.trim();
  if (!trimmed) return [];
  const params = new URLSearchParams({ threadId: trimmed });
  const response = await lcFetch(
    `/api/localchat/context-inspector?${params.toString()}`,
    opts?.signal ? { signal: opts.signal } : {},
  );
  if (response.status === 403 || response.status === 404) return [];
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, m(msg("Could not load context usage."))));
  }
  const json = (await response.json()) as { readonly runs?: ReadonlyArray<RunContextUsage> };
  return Array.isArray(json.runs) ? json.runs : [];
}

/** Loads and stays subscribed to LocalChat response styles across windows and views. */
export function useResponseStyles() {
  const [snapshot, setSnapshot] = useState<ResponseStylesSnapshot>(EMPTY_STYLES_SNAPSHOT);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const next = await fetchResponseStyles();
      if (next === null) {
        setAvailable(false);
      } else {
        setAvailable(true);
        setSnapshot(next);
      }
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : m(msg("Could not load response styles.")));
    } finally {
      setLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads initial response styles from the local server on mount.
  useEffect(() => {
    const controller = new AbortController();
    void fetchResponseStyles(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        if (next === null) {
          setAvailable(false);
        } else {
          setAvailable(true);
          setSnapshot(next);
        }
        setError(null);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof Error ? cause.message : m(msg("Could not load response styles.")),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useLocalChatEvents("styles", () => {
    void refresh();
  });

  const selectStyle = async (id: string) => {
    const next = await setActiveResponseStyle(id);
    setSnapshot(next);
    setError(null);
    return next;
  };

  const saveCustomStyle = async (input: UpsertCustomStyleInput) => {
    const next = await upsertCustomResponseStyle(input);
    setSnapshot({ activeId: next.activeId, builtin: next.builtin, custom: next.custom });
    setError(null);
    return next;
  };

  const removeCustomStyle = async (id: string) => {
    const next = await deleteCustomResponseStyle(id);
    setSnapshot(next);
    setError(null);
    return next;
  };

  const allStyles = [...snapshot.builtin, ...snapshot.custom];
  const activeStyle =
    allStyles.find((style) => style.id === snapshot.activeId) ?? snapshot.builtin[0] ?? null;

  return {
    activeId: snapshot.activeId,
    activeStyle,
    builtin: snapshot.builtin,
    custom: snapshot.custom,
    allStyles,
    available,
    loading,
    error,
    refresh,
    selectStyle,
    saveCustomStyle,
    removeCustomStyle,
  };
}

/** Debounced unified full-text search across LocalChat chats, sources, artifacts, and memories. */
export function useGlobalLocalChatSearch(
  query: string,
  opts?: {
    readonly limit?: number | undefined;
    readonly scope?: string | undefined;
    readonly enabled?: boolean | undefined;
    readonly debounceMs?: number | undefined;
  },
) {
  const enabled = opts?.enabled ?? true;
  const limit = opts?.limit;
  const scope = opts?.scope;
  const debounceMs = opts?.debounceMs ?? 150;
  const trimmed = query.trim();
  const requestKey =
    enabled && trimmed.length > 0 ? `${trimmed}|${scope ?? ""}|${limit ?? ""}` : "";

  const [settled, setSettled] = useState<{
    readonly key: string;
    readonly results: GlobalSearchResults;
    readonly error: string | null;
  }>({
    key: "",
    results: EMPTY_GLOBAL_SEARCH_RESULTS,
    error: null,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Executes debounced LocalChat global search requests when query or scope changes.
  useEffect(() => {
    if (!requestKey) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchLocalChatGlobal(trimmed, {
        ...(limit !== undefined ? { limit } : {}),
        ...(scope !== undefined ? { scope } : {}),
        signal: controller.signal,
      })
        .then((next) => {
          if (controller.signal.aborted) return;
          setSettled({ key: requestKey, results: next, error: null });
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setSettled({
            key: requestKey,
            results: EMPTY_GLOBAL_SEARCH_RESULTS,
            error: cause instanceof Error ? cause.message : m(msg("Search failed.")),
          });
        });
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [requestKey, trimmed, limit, scope, debounceMs]);

  const results = !requestKey ? EMPTY_GLOBAL_SEARCH_RESULTS : settled.results;
  const error = !requestKey ? null : settled.key === requestKey ? settled.error : null;
  const loading = requestKey.length > 0 && settled.key !== requestKey;

  const hasResults =
    results.chats.length > 0 ||
    results.sources.length > 0 ||
    results.artifacts.length > 0 ||
    results.memories.length > 0;

  return { results, loading, error, hasResults };
}

interface ThreadContextSnapshot {
  readonly runs: ReadonlyArray<RunContextUsage>;
  readonly byRunId: ReadonlyMap<string, RunContextUsage>;
  readonly loading: boolean;
}

interface ThreadContextEntry {
  // Replaced, never mutated: React compares snapshots by identity.
  snapshot: ThreadContextSnapshot;
  inFlight: Promise<void> | null;
  listeners: Set<() => void>;
}

const EMPTY_CONTEXT_SNAPSHOT: ThreadContextSnapshot = {
  runs: [],
  byRunId: new Map(),
  loading: false,
};

const MAX_CACHED_CONTEXT_THREADS = 20;
const threadContextCache = new Map<string, ThreadContextEntry>();

function getOrCreateContextEntry(threadId: string): ThreadContextEntry {
  let entry = threadContextCache.get(threadId);
  if (!entry) {
    entry = {
      snapshot: { ...EMPTY_CONTEXT_SNAPSHOT, loading: true },
      inFlight: null,
      listeners: new Set(),
    };
    threadContextCache.set(threadId, entry);
    // Chats nobody is showing give way to new ones.
    for (const [key, cached] of threadContextCache) {
      if (threadContextCache.size <= MAX_CACHED_CONTEXT_THREADS) break;
      if (cached.listeners.size === 0 && cached !== entry) threadContextCache.delete(key);
    }
  }
  return entry;
}

function loadThreadContextEntry(threadId: string): Promise<void> {
  const entry = getOrCreateContextEntry(threadId);
  if (entry.inFlight) return entry.inFlight;
  const runPromise = fetchThreadContextUsage(threadId)
    .then((runs) => {
      entry.snapshot = {
        runs,
        byRunId: new Map(runs.map((run) => [run.runId, run])),
        loading: false,
      };
    })
    .catch(() => {
      entry.snapshot = { ...entry.snapshot, loading: false };
    })
    .finally(() => {
      if (entry.inFlight === runPromise) entry.inFlight = null;
      for (const listener of entry.listeners) listener();
    });
  entry.inFlight = runPromise;
  return runPromise;
}

/**
 * Fetches and caches per-run context usage (`lc_context`) for a thread so multiple assistant rows
 * share a single network request.
 */
export function useThreadContextUsage(
  threadId: string | null | undefined,
  opts?: {
    /** Optional run ID that the caller expects to see; triggers one refresh if absent. */
    readonly expectedRunId?: string | null | undefined;
  },
) {
  const normalizedThreadId = threadId?.trim() ?? "";
  const expectedRunId = opts?.expectedRunId?.trim() ?? "";
  const snapshot = useSyncExternalStore(
    (onChange) => {
      if (!normalizedThreadId) return () => {};
      const entry = getOrCreateContextEntry(normalizedThreadId);
      entry.listeners.add(onChange);
      return () => {
        entry.listeners.delete(onChange);
      };
    },
    () => threadContextCache.get(normalizedThreadId)?.snapshot ?? EMPTY_CONTEXT_SNAPSHOT,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the thread's context usage from the local server, and again when a new run is expected.
  useEffect(() => {
    if (!normalizedThreadId) return;
    const current = getOrCreateContextEntry(normalizedThreadId).snapshot;
    if (current.loading || (expectedRunId.length > 0 && !current.byRunId.has(expectedRunId)))
      void loadThreadContextEntry(normalizedThreadId);
  }, [normalizedThreadId, expectedRunId]);

  useLocalChatEvents("library", () => {
    if (normalizedThreadId) void loadThreadContextEntry(normalizedThreadId);
  });

  useLocalChatEvents("sources", () => {
    if (normalizedThreadId) void loadThreadContextEntry(normalizedThreadId);
  });

  return snapshot;
}
