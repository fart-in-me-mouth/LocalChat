import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useVisibleThreadShells } from "../../state/entities";

interface Index {
  folders: { id: string; parent: string | null; title: string }[];
  members: { thread_id: string; folder: string }[];
}
export function LocalFolderTree() {
  const gt = useGT();
  const [data, set] = useState<Index>({ folders: [], members: [] });
  const chats = useVisibleThreadShells();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the folder tree after server-side library changes.
  useEffect(() => {
    let current = true;
    async function refresh() {
      try {
        const r = await fetch("/api/localchat/library", {
          method: "POST",
          headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
          body: '{"action":"folderIndex"}',
        });
        if (r.ok) {
          const d: Index = await r.json();
          if (current) set(d);
        }
      } catch {
        /* The host may still be pairing. */
      }
    }
    void refresh();
    window.addEventListener("localchat:folders-changed", refresh);
    return () => {
      current = false;
      window.removeEventListener("localchat:folders-changed", refresh);
    };
  }, []);
  const tree = (parent: string | null, level: number): React.ReactNode =>
    level > 32
      ? null
      : data.folders
          .filter((f) => f.parent === parent)
          .map((f) => (
            <details key={f.id}>
              <summary>{f.title}</summary>
              <div className="ml-2 border-l pl-2">
                {tree(f.id, level + 1)}
                {data.members
                  .filter((m) => m.folder === f.id)
                  .map((m) => {
                    const c = chats.find((x) => x.id === m.thread_id);
                    return c ? (
                      <Link
                        className="block truncate py-1"
                        key={c.id}
                        to="/$environmentId/$threadId"
                        params={{ environmentId: c.environmentId, threadId: c.id }}
                      >
                        {c.title}
                      </Link>
                    ) : null;
                  })}
              </div>
            </details>
          ));
  return data.folders.length ? (
    <section aria-label={gt`Chat folders`} className="px-3 pb-2 text-sm text-sidebar-foreground">
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">{gt`Folders`}</h3>
      {tree(null, 0)}
    </section>
  ) : null;
}
