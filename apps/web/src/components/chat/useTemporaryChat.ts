import { useEffect, useSyncExternalStore } from "react";

import { setLocalChatDraftPrivacy, useComposerDraftStore } from "~/composerDraftStore";
import type { DraftId } from "~/composerDraftStore";

const modes = new Map<string, string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

async function postLibrary(body: Record<string, unknown>) {
  return fetch("/api/localchat/library", {
    method: "POST",
    headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function useTemporaryChat(draftId: DraftId | null) {
  const localThread = useComposerDraftStore((s) =>
    draftId ? (s.draftThreadsByThreadKey[draftId]?.threadId ?? null) : null,
  );
  const mode = useSyncExternalStore(subscribe, () =>
    localThread ? (modes.get(localThread) ?? "regular") : "regular",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the draft mode with the authenticated server when the draft changes.
  useEffect(() => {
    if (!localThread) return;
    let live = true;
    void postLibrary({ action: "temporaryStatus", id: localThread })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d?.mode && modes.get(localThread) !== d.mode) {
          modes.set(localThread, d.mode);
          emit();
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [localThread]);
  const setMode = async (value: string) => {
    if (!localThread) return false;
    try {
      const r = await postLibrary({ action: "temporary", id: localThread, mode: value });
      if (!r.ok) return false;
      if (draftId) setLocalChatDraftPrivacy(draftId, localThread, value !== "regular");
      modes.set(localThread, value);
      emit();
      return true;
    } catch {
      return false;
    }
  };
  const isTemporary = mode !== "regular";
  const toggle = () => setMode(isTemporary ? "regular" : "plain");
  return { available: localThread !== null, mode, isTemporary, setMode, toggle };
}
