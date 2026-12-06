import { create } from "zustand";

import type { WebSourcesPayload } from "../plugins";
import type { ArtifactKind } from "../space";

/** A fenced artifact as the chat shows it: growing while its reply streams, then saved to the Space. */
export interface LiveArtifact {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string;
  readonly content: string;
  readonly streaming: boolean;
  /** Set once the reply finished and the server stored it. */
  readonly artifactId?: string | undefined;
}

interface LiveArtifactState {
  readonly byKey: Readonly<Record<string, LiveArtifact>>;
  readonly put: (key: string, artifact: LiveArtifact) => void;
  readonly resolve: (key: string, artifactId: string) => void;
}

/** The right panel's tab key for a fenced artifact in `threadId`; the title names it across edits. */
export const liveArtifactKey = (threadId: string, kind: string, title: string) =>
  `live:${threadId}:${kind}:${title}`;

export const useLiveArtifacts = create<LiveArtifactState>((set) => ({
  byKey: {},
  put: (key, artifact) =>
    set((state) => {
      const current = state.byKey[key];
      if (
        current !== undefined &&
        current.content === artifact.content &&
        current.streaming === artifact.streaming
      )
        return state;
      return {
        byKey: {
          ...state.byKey,
          [key]: { ...artifact, artifactId: artifact.artifactId ?? current?.artifactId },
        },
      };
    }),
  resolve: (key, artifactId) =>
    set((state) => {
      const current = state.byKey[key];
      if (current === undefined || current.artifactId === artifactId) return state;
      return { byKey: { ...state.byKey, [key]: { ...current, artifactId } } };
    }),
}));

interface WebSourcesState {
  readonly byThread: Readonly<Record<string, WebSourcesPayload>>;
  readonly put: (threadId: string, payload: WebSourcesPayload) => void;
}

/** The latest web search results per chat, kept while the app is open so `[1]` pills stay live. */
export const useWebSources = create<WebSourcesState>((set) => ({
  byThread: {},
  put: (threadId, payload) =>
    set((state) => ({ byThread: { ...state.byThread, [threadId]: payload } })),
}));

/** `@Web search` and the rest: modes that stay on for a draft until switched off. */
export const COMPOSER_MODES = [
  "Web search",
  "Deep research",
  "Data",
  "Game Studio",
  "Create image",
] as const;
export type ComposerMode = (typeof COMPOSER_MODES)[number];

interface ComposerModeState {
  readonly byKey: Readonly<Record<string, ReadonlyArray<ComposerMode>>>;
  readonly toggle: (key: string, mode: ComposerMode) => void;
  readonly clearMode: (mode: ComposerMode) => void;
}

/** `@` tags that call on a plugin, and the plugin each one needs connected. */
export const PLUGIN_MENTIONS = [
  { tag: "Gmail", plugin: "gmail" },
  { tag: "Google Drive", plugin: "google-drive" },
  { tag: "Google Calendar", plugin: "google-calendar" },
  { tag: "GitHub", plugin: "github" },
  { tag: "Create image", plugin: "image-gen" },
] as const;

export const useComposerModes = create<ComposerModeState>((set) => ({
  byKey: {},
  toggle: (key, mode) =>
    set((state) => {
      const current = state.byKey[key] ?? [];
      return {
        byKey: {
          ...state.byKey,
          [key]: current.includes(mode)
            ? current.filter((entry) => entry !== mode)
            : [...current, mode],
        },
      };
    }),
  clearMode: (mode) =>
    set((state) => {
      let changed = false;
      const next: Record<string, ReadonlyArray<ComposerMode>> = {};
      for (const [key, list] of Object.entries(state.byKey)) {
        if (list.includes(mode)) {
          changed = true;
          next[key] = list.filter((entry) => entry !== mode);
        } else {
          next[key] = list;
        }
      }
      return changed ? { byKey: next } : state;
    }),
}));

/** The text sent for a message with `modes` on: each mode is a leading `@tag` the server reads. */
export function withComposerModes(text: string, modes: ReadonlyArray<ComposerMode>): string {
  const missing = modes.filter((mode) => !text.toLowerCase().includes(`@${mode.toLowerCase()}`));
  return missing.length === 0 ? text : `${missing.map((mode) => `@${mode}`).join(" ")} ${text}`;
}

interface ReplyTiming {
  /** Milliseconds from the question to the first visible text. */
  readonly firstTokenMs: number;
  readonly firstTokenAt: number;
  readonly lastTokenAt: number;
  readonly chars: number;
  readonly done: boolean;
}

interface ReplyTimingState {
  readonly byMessage: Readonly<Record<string, ReplyTiming>>;
  readonly observe: (messageId: string, askedAt: number, chars: number, streaming: boolean) => void;
}

/** What this window saw of a reply as it streamed. A reply loaded from history has no timing. */
export const useReplyTimings = create<ReplyTimingState>((set) => ({
  byMessage: {},
  observe: (messageId, askedAt, chars, streaming) =>
    set((state) => {
      const current = state.byMessage[messageId];
      const now = Date.now();
      if (current === undefined) {
        if (!streaming || chars === 0) return state;
        return {
          byMessage: {
            ...state.byMessage,
            [messageId]: {
              firstTokenMs: Math.max(0, now - askedAt),
              firstTokenAt: now,
              lastTokenAt: now,
              chars,
              done: false,
            },
          },
        };
      }
      if (current.done || (current.chars === chars && streaming)) return state;
      return {
        byMessage: {
          ...state.byMessage,
          [messageId]: {
            ...current,
            chars,
            lastTokenAt: chars === current.chars ? current.lastTokenAt : now,
            done: !streaming,
          },
        },
      };
    }),
}));

/** `0.8s to first token · 42 tok/s`, estimating four characters to a token. */
export function describeReplyTiming(timing: {
  readonly firstTokenMs: number;
  readonly firstTokenAt: number;
  readonly lastTokenAt: number;
  readonly chars: number;
}): { readonly firstTokenSeconds: string; readonly tokensPerSecond: number | null } {
  const seconds = (timing.lastTokenAt - timing.firstTokenAt) / 1000;
  return {
    firstTokenSeconds: (timing.firstTokenMs / 1000).toFixed(1),
    tokensPerSecond: seconds >= 0.25 ? Math.round(timing.chars / 4 / seconds) : null,
  };
}
