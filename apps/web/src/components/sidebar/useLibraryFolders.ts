import { useEffect, useState } from "react";

import { useLocalChatEvents } from "~/localchat/events";

export interface LibraryFolder {
  readonly id: string;
  readonly parent: string | null;
  readonly title: string;
}

export interface LibraryFolderIndex {
  readonly folders: readonly LibraryFolder[];
  readonly members: readonly { readonly thread_id: string; readonly folder: string }[];
}

const EMPTY_INDEX: LibraryFolderIndex = { folders: [], members: [] };
const EXPANDED_KEY = "localchat:sidebar-expanded-folders";

async function post(body: object) {
  const response = await fetch("/api/localchat/library", {
    method: "POST",
    headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response;
}

function readExpanded(): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(EXPANDED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

/** The library's folder index (the app's projects) plus which folders are open in the sidebar. */
export function useLibraryFolders() {
  const [index, setIndex] = useState<LibraryFolderIndex>(EMPTY_INDEX);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(readExpanded);

  // A project made or renamed anywhere else: its own page, another window, a scheduled task.
  useLocalChatEvents("library", () => window.dispatchEvent(new Event("localchat:folders-changed")));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the folder index after server-side library changes.
  useEffect(() => {
    const refresh = async () => {
      try {
        const response = await post({ action: "folderIndex" });
        if (response.ok) setIndex((await response.json()) as LibraryFolderIndex);
      } catch {
        /* The host may still be pairing. */
      }
    };
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener("localchat:folders-changed", onChange);
    return () => window.removeEventListener("localchat:folders-changed", onChange);
  }, []);

  const toggleExpanded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      try {
        window.localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      } catch {
        /* Storage can be unavailable. */
      }
      return next;
    });
  };

  const mutate = async (body: object) => {
    try {
      const response = await post(body);
      if (response.ok) window.dispatchEvent(new Event("localchat:folders-changed"));
      return response.ok;
    } catch {
      return false;
    }
  };

  const createFolder = (title: string, parent = "") =>
    mutate({ action: "folder", id: "", text: title, parent });
  const renameFolder = (folder: LibraryFolder, title: string) =>
    mutate({ action: "folder", id: folder.id, text: title, parent: folder.parent ?? "" });
  const deleteFolder = (folder: LibraryFolder) =>
    mutate({ action: "deleteFolder", id: folder.id, mode: "keepChats" });

  /** An empty `folder` takes the chat out of its project. */
  const moveChat = (threadId: string, folder: string) =>
    mutate({ action: "move", thread: threadId, parent: folder });

  return { index, expanded, toggleExpanded, createFolder, renameFolder, deleteFolder, moveChat };
}
