/** Client for the local server's `/api/localchat/library` endpoint (memory, instructions, projects, folders). */

export interface LibraryEntry {
  id: string;
  kind: string;
  scope: string;
  body: string;
  origin_thread: string | null;
  origin_message: string | null;
  revision: number;
}

export interface LibrarySnapshot {
  temporary: { thread_id: string; personalized: number }[];
  settings: { saved: number; history: number; instructions: string };
  entries: LibraryEntry[];
  projects: { id: string; instructions: string; isolated: number }[];
  folders: { id: string; parent: string | null; title: string }[];
  memberships: { folder: string; thread_id: string }[];
  used: { run_id: string; thread_id: string; sources: string }[];
}

export type LibraryAction = Record<string, string | boolean>;

/** Posts one action. The response of every mutating action is the fresh snapshot. */
export async function libraryRequest<T = LibrarySnapshot>(
  action: LibraryAction,
  fallbackError = "Library unavailable.",
): Promise<T> {
  const response = await fetch("/api/localchat/library", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Local-Chat": "library" },
    body: JSON.stringify(action),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || fallbackError);
  }
  return (await response.json()) as T;
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
