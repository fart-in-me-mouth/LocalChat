import { useEffect, useEffectEvent } from "react";

import { lcFetch } from "./api";

/**
 * A signal from the local server. Most topics only say that something changed (`sources`,
 * `artifacts`, `plugins`, `library`): refetch rather than trust `data`. `ready` arrives each time
 * the stream connects, so anything missed while disconnected is refetched then.
 */
export interface LocalChatEvent {
  readonly seq: number;
  readonly topic: string;
  readonly id?: string;
  readonly thread?: string;
  readonly data?: unknown;
}

type Listener = (event: LocalChatEvent) => void;

const listeners = new Set<Listener>();
let connection: AbortController | null = null;

/** Splits a server-sent event stream into its `data:` payloads; comments and other fields are skipped. */
export async function* readServerSentEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const end = buffer.search(/\r?\n\r?\n/);
        if (end < 0) break;
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""));
        if (data.length > 0) yield data.join("\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// One stream for the whole app, read with fetch because EventSource cannot send the header the
// server requires. It stays open only while something listens.
async function run(signal: AbortSignal) {
  let delay = 500;
  while (!signal.aborted) {
    try {
      const response = await lcFetch("/api/localchat/events", { signal });
      // Not LocalChat, or not signed in: there is nothing to wait for.
      if (response.status === 403 || response.status === 404) return;
      if (response.ok && response.body) {
        delay = 500;
        for await (const data of readServerSentEvents(response.body)) {
          let event: LocalChatEvent;
          try {
            event = JSON.parse(data);
          } catch {
            continue;
          }
          for (const listener of listeners) listener(event);
        }
      }
    } catch {}
    if (signal.aborted) return;
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 10_000);
  }
}

function subscribeLocalChatEvents(listener: Listener): () => void {
  listeners.add(listener);
  if (connection === null) {
    connection = new AbortController();
    void run(connection.signal);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && connection !== null) {
      connection.abort();
      connection = null;
    }
  };
}

/** Calls `handler` for every event on `topic`, and for `ready` so the caller can refetch. */
export function useLocalChatEvents(topic: string, handler: Listener) {
  const onEvent = useEffectEvent(handler);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the local server's event stream.
  useEffect(
    () =>
      subscribeLocalChatEvents((event) => {
        if (event.topic === topic || event.topic === "ready") onEvent(event);
      }),
    [topic],
  );
}
