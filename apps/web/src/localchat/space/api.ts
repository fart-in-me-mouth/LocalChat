import { msg } from "gt-react";
import { useEffect, useState } from "react";

import { m } from "../../i18n/messages";
import { lcFetch, lcPost } from "../api";
import { useLocalChatEvents } from "../events";
import type { ArtifactKind } from "./artifactFence";

export type ArtifactAuthor = "model" | "user" | "selection";

export interface ArtifactRecord {
  readonly id: string;
  readonly scope: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string | null;
  readonly head: number;
  readonly originThread: string | null;
  readonly originMessage: string | null;
  readonly pinned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly trashedAt: string | null;
  readonly bytes: number;
  readonly excerpt: string | null;
}

export interface ArtifactVersionRecord {
  readonly artifact: string;
  readonly seq: number;
  readonly parent: number | null;
  readonly author: ArtifactAuthor;
  readonly body: string | null;
  readonly blob: string | null;
  readonly bytes: number;
  readonly sha256: string;
  readonly thread: string | null;
  readonly message: string | null;
  readonly instance: string | null;
  readonly model: string | null;
  readonly createdAt: string;
}

export interface ArtifactVersionSummary {
  readonly seq: number;
  readonly parent: number | null;
  readonly author: ArtifactAuthor;
  readonly createdAt: string;
  readonly model: string | null;
  readonly bytes: number;
}

export interface ArtifactDetail {
  readonly artifact: ArtifactRecord;
  readonly version: ArtifactVersionRecord;
  readonly versions: ReadonlyArray<ArtifactVersionSummary>;
}

export interface ArtifactListFilter {
  readonly scope?: string | undefined;
  readonly kind?: ArtifactKind | undefined;
  readonly query?: string | undefined;
  readonly trashed?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface CreateArtifactPayload {
  readonly id?: string | undefined;
  readonly scope?: string | undefined;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly blob?: string | null | undefined;
  readonly author?: ArtifactAuthor | undefined;
  readonly thread?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

export interface AddArtifactVersionPayload {
  readonly id: string;
  readonly parent?: number | null | undefined;
  readonly author?: ArtifactAuthor | undefined;
  readonly body?: string | null | undefined;
  readonly blob?: string | null | undefined;
  readonly thread?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

export interface UpdateArtifactMetaPayload {
  readonly id: string;
  readonly title?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface MaterializeArtifactsPayload {
  readonly threadId: string;
  readonly messageId: string;
  readonly scope?: string | undefined;
  readonly temporary?: boolean | undefined;
  readonly text: string;
  readonly instance?: string | null | undefined;
  readonly model?: string | null | undefined;
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = (await response.json()) as { error?: string };
      if (typeof data?.error === "string" && data.error) message = data.error;
    } catch {
      // keep default message
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export async function listArtifacts(
  filter: ArtifactListFilter = {},
): Promise<ReadonlyArray<ArtifactRecord>> {
  const params = new URLSearchParams();
  if (filter.scope !== undefined) params.set("scope", filter.scope);
  if (filter.kind !== undefined) params.set("kind", filter.kind);
  if (filter.query?.trim()) params.set("q", filter.query.trim());
  if (filter.trashed) params.set("trashed", "1");
  if (filter.limit !== undefined) params.set("limit", String(filter.limit));
  const qs = params.toString();
  const response = await lcFetch(`/api/localchat/artifacts${qs ? `?${qs}` : ""}`);
  const data = await parseJsonOrThrow<{ artifacts: ReadonlyArray<ArtifactRecord> }>(response);
  return data.artifacts;
}

export async function getArtifact(
  id: string,
  options: { readonly seq?: number | undefined; readonly scope?: string | undefined } = {},
): Promise<ArtifactDetail> {
  const params = new URLSearchParams({ id });
  if (options.seq !== undefined) params.set("seq", String(options.seq));
  if (options.scope !== undefined) params.set("scope", options.scope);
  const response = await lcFetch(`/api/localchat/artifacts/get?${params.toString()}`);
  return parseJsonOrThrow<ArtifactDetail>(response);
}

export async function createArtifact(
  input: CreateArtifactPayload,
): Promise<{ readonly artifact: ArtifactRecord; readonly version: ArtifactVersionRecord }> {
  const response = await lcPost("/api/localchat/artifacts", input);
  return parseJsonOrThrow<{ artifact: ArtifactRecord; version: ArtifactVersionRecord }>(response);
}

export async function addArtifactVersion(
  input: AddArtifactVersionPayload,
): Promise<{ readonly artifact: ArtifactRecord; readonly version: ArtifactVersionRecord }> {
  const response = await lcPost("/api/localchat/artifacts/version", input);
  return parseJsonOrThrow<{ artifact: ArtifactRecord; version: ArtifactVersionRecord }>(response);
}

export async function updateArtifactMeta(
  input: UpdateArtifactMetaPayload,
): Promise<{ readonly artifact: ArtifactRecord }> {
  const response = await lcPost("/api/localchat/artifacts/meta", input);
  return parseJsonOrThrow<{ artifact: ArtifactRecord }>(response);
}

export async function deleteArtifact(id: string): Promise<{ readonly deleted: boolean }> {
  const response = await lcPost("/api/localchat/artifacts/delete", { id });
  return parseJsonOrThrow<{ deleted: boolean }>(response);
}

export async function materializeArtifacts(
  input: MaterializeArtifactsPayload,
): Promise<ReadonlyArray<ArtifactRecord>> {
  const response = await lcPost("/api/localchat/artifacts/materialize", input);
  const data = await parseJsonOrThrow<{ artifacts: ReadonlyArray<ArtifactRecord> }>(response);
  return data.artifacts;
}

export function useArtifacts(filter: ArtifactListFilter = {}) {
  const scope = filter.scope;
  const kind = filter.kind;
  const query = filter.query;
  const trashed = filter.trashed;
  const limit = filter.limit;
  const [reloadTick, setReloadTick] = useState(0);
  const requestKey = `${scope ?? ""}|${kind ?? ""}|${query ?? ""}|${trashed ? "1" : "0"}|${limit ?? ""}|${reloadTick}`;

  const [state, setState] = useState<{
    readonly key: string | null;
    readonly artifacts: ReadonlyArray<ArtifactRecord>;
    readonly error: string | null;
  }>({ key: null, artifacts: [], error: null });

  const reload = () => {
    setReloadTick((n) => n + 1);
  };

  useLocalChatEvents("artifacts", () => {
    setReloadTick((n) => n + 1);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches artifact list from local HTTP API on filter or SSE updates.
  useEffect(() => {
    let active = true;
    void listArtifacts({ scope, kind, query, trashed, limit })
      .then((rows) => {
        if (!active) return;
        setState({ key: requestKey, artifacts: rows, error: null });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setState((prev) => ({
          key: requestKey,
          artifacts: prev.artifacts,
          error: err instanceof Error ? err.message : m(msg("Failed to load artifacts.")),
        }));
      });
    return () => {
      active = false;
    };
  }, [scope, kind, query, trashed, limit, requestKey]);

  return {
    artifacts: state.artifacts,
    loading: state.key !== requestKey,
    error: state.error,
    reload,
  };
}

export function useArtifactDetail(id: string | null, seq?: number) {
  const [reloadTick, setReloadTick] = useState(0);
  const requestKey = id ? `${id}|${seq ?? ""}|${reloadTick}` : null;

  const [state, setState] = useState<{
    readonly key: string | null;
    readonly detail: ArtifactDetail | null;
    readonly error: string | null;
  }>({ key: null, detail: null, error: null });

  const reload = () => {
    setReloadTick((n) => n + 1);
  };

  useLocalChatEvents("artifacts", (event) => {
    if (id && (event.topic === "ready" || !event.id || event.id === id)) {
      setReloadTick((n) => n + 1);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches artifact detail from local HTTP API on id/version/SSE changes.
  useEffect(() => {
    if (!id || !requestKey) return;
    let active = true;
    void getArtifact(id, { seq })
      .then((result) => {
        if (!active) return;
        setState({ key: requestKey, detail: result, error: null });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setState((prev) => ({
          key: requestKey,
          detail: prev.detail?.artifact.id === id ? prev.detail : null,
          error: err instanceof Error ? err.message : m(msg("Failed to load artifact.")),
        }));
      });
    return () => {
      active = false;
    };
  }, [id, seq, requestKey]);

  return {
    detail: id && state.detail?.artifact.id === id ? state.detail : null,
    loading: requestKey !== null && state.key !== requestKey,
    error: id ? state.error : null,
    reload,
  };
}
