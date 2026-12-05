import { useGT } from "gt-react";
import { newThreadId } from "~/lib/utils";
import { assetEnvironment } from "../../state/assets";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useProjects, useVisibleThreadShells } from "../../state/entities";

interface Entry {
  id: string;
  kind: string;
  scope: string;
  body: string;
  origin_thread: string | null;
  origin_message: string | null;
  revision: number;
}
interface Library {
  temporary: { thread_id: string; personalized: number }[];
  settings: { saved: number; history: number; instructions: string };
  entries: Entry[];
  projects: { id: string; instructions: string; isolated: number }[];
  folders: { id: string; parent: string | null; title: string }[];
  memberships: { folder: string; thread_id: string }[];
  used: { run_id: string; thread_id: string; sources: string }[];
}
type Action = Record<string, string | boolean>;
export function LocalChatLibrary() {
  const gt = useGT();
  const modal = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Library | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [tab, T] = useState("Personal"),
    [scope, S] = useState(""),
    [folder, F] = useState(""),
    [thread, H] = useState("");
  const [note, N] = useState(""),
    [editing, E] = useState(""),
    [instr, I] = useState(""),
    [title, Y] = useState(""),
    [parent, P] = useState(""),
    [isolated, B] = useState(false);
  const projects = useProjects(),
    chats = useVisibleThreadShells(),
    navigate = useNavigate();
  const [record, R] = useState<{
    alternatives?: { id: string; title: string }[];
    title: string;
    project: string;
    messages: {
      id: string;
      role: string;
      inherited: number;
      text: string;
      instance: string | null;
      model: string | null;
    }[];
  } | null>(null);
  async function readChat(id: string) {
    H(id);
    R(null);
    if (!id) return;
    try {
      const r = await fetch("/api/localchat/library", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Chat": "library" },
        body: JSON.stringify({ action: "transcript", id }),
      });
      if (!r.ok) throw Error("Chat unavailable. Save temporary chats before exporting.");
      R(await r.json());
    } catch (e) {
      setError(String(e));
    }
  }
  function download() {
    if (!record) return;
    const url = URL.createObjectURL(
      new Blob(
        [
          "# " +
            record.title +
            "\n\n" +
            record.messages
              .map(
                (m) =>
                  "## " +
                  (m.role === "assistant"
                    ? [m.instance, m.model].filter(Boolean).join(" · ") || "Assistant"
                    : "You") +
                  "\n\n" +
                  m.text,
              )
              .join("\n\n"),
        ],
        { type: "text/markdown;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "local-chat.md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  const [needle, Q] = useState(""),
    [hits, V] = useState<{ id: string; title: string; text: string }[]>([]),
    [files, G] = useState<
      {
        id: string;
        project: string;
        thread: string;
        title: string;
        name: string;
        mime: string;
        size: number;
      }[]
    >([]),
    [inspected, J] = useState<{ body: string; thread: string | null } | null>(null);
  const createAsset = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const envId = usePrimaryEnvironmentId();
  async function request(a: Action) {
    const r = await fetch("/api/localchat/library", {
      method: "POST",
      headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
      body: JSON.stringify(a),
    });
    if (!r.ok)
      throw Error(
        (await r.json().catch(() => ({}))).error || "Unavailable or outside current scope.",
      );
    return r.json();
  }
  async function attach(file: (typeof files)[number]) {
    try {
      if (!envId) throw Error("Local environment unavailable.");
      const result = await createAsset({
        environmentId: envId,
        input: { resource: { _tag: "attachment", attachmentId: file.id } },
      });
      if (result._tag === "Failure") throw Error("File no longer available.");
      const res = await fetch(result.value.relativeUrl);
      if (!res.ok) throw Error("File unavailable.");
      const bytes = await res.blob();
      const event = new CustomEvent("localchat:reuse-file", {
        cancelable: true,
        detail: { file: new File([bytes], file.name, { type: file.mime }), project: file.project },
      });
      if (window.dispatchEvent(event))
        throw Error("Open a chat in the source project before reusing this file.");
      modal.current?.close();
    } catch (e) {
      setError(String(e));
    }
  }
  const [projectName, PN] = useState("");
  const [editId, editMessage] = useState(""),
    [rewrite, changeRewrite] = useState("");
  async function variant(id: string, text?: string) {
    const source = chats.find((c) => c.id === thread);
    if (!source) return;
    setBusy(true);
    try {
      const target = newThreadId();
      await request({
        action: "variant",
        thread,
        id,
        parent: target,
        ...(text === undefined ? {} : { text }),
      });
      modal.current?.close();
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: source.environmentId, threadId: target },
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const selectedProject = data?.projects.find((p) => p.id === scope);
  async function act(action: Action) {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/localchat/library", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Local-Chat": "library" },
        body: JSON.stringify(action),
      });
      if (!res.ok)
        throw Error(
          (await res.json().catch(() => ({}))).error || "Library unavailable (" + res.status + ").",
        );
      const next: Library = await res.json();
      setData(next);
      if (["move", "folder", "reorder", "deleteFolder"].includes(String(action.action)))
        window.dispatchEvent(new Event("localchat:folders-changed"));
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : gt`Library unavailable.`);
      return null;
    } finally {
      setBusy(false);
    }
  }
  const openLibrary = useEffectEvent(() => {
    modal.current?.showModal();
    void act({ action: "list" }).then((d) => {
      if (d) {
        T("Personal");
        S("");
        I(d.settings.instructions);
        N("");
        E("");
      }
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native dialog follows open requests from sidebar actions.
  useEffect(() => {
    const open = () => openLibrary();
    window.addEventListener("localchat:library", open);
    return () => window.removeEventListener("localchat:library", open);
  }, []);
  const pickProject = (id: string) => {
    S(id);
    const p = data?.projects.find((x) => x.id === id);
    I(p?.instructions ?? "");
    B(!!p?.isolated);
    E("");
    N("");
  };
  function selectTab(name: string) {
    T(name);
    J(null);
    V([]);
    Q("");
    if (name === "Files")
      void request({ action: "files" })
        .then((d) => G(d.files))
        .catch((e) => setError(String(e)));
    setError("");
    N("");
    E("");
    if (name === "Transcript") {
      H("");
      R(null);
    }
    if (name === "Personal") {
      S("");
      I(data?.settings.instructions ?? "");
    }
    if (name === "Projects") pickProject(projects[0]?.id ?? "");
  }
  const openChat = (id: string) => {
    const chat = chats.find((c) => c.id === id);
    if (!chat) {
      setError(gt`This chat is no longer available here.`);
      return;
    }
    modal.current?.close();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: chat.environmentId, threadId: chat.id },
    });
  };
  const folderName = (id: string): string => {
    const names: string[] = [],
      seen = new Set<string>();
    let at: string | null = id;
    while (at && !seen.has(at)) {
      seen.add(at);
      const found = data?.folders.find((f) => f.id === at);
      if (!found) break;
      names.unshift(found.title);
      at = found.parent;
    }
    return names.join(" / ");
  };
  const resetFolder = (id: string) => {
    F(id);
    const f = data?.folders.find((x) => x.id === id);
    Y(f?.title ?? "");
    P(f?.parent ?? "");
  };
  const options = data?.folders.map((f) => (
    <option key={f.id} value={f.id}>
      {folderName(f.id)}
    </option>
  ));
  return (
    <dialog className="lc-library" ref={modal} aria-label={gt`Memory and library`}>
      <header>
        <div>
          <small>{gt`LOCAL CHAT`}</small>
          <h2>{gt`Memory & library`}</h2>
        </div>
        <button
          onClick={() => modal.current?.close()}
          aria-label={gt`Close library`}
        >{gt`Close`}</button>
      </header>
      <nav>
        {["Personal", "Projects", "Folders", "Context", "Transcript", "Files"].map((x) => (
          <button key={x} aria-pressed={tab === x} onClick={() => selectTab(x)}>
            {x}
          </button>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {data ? (
        <fieldset disabled={busy}>
          {data.temporary
            .filter((t) => chats.some((c) => c.id === t.thread_id))
            .map((t) => (
              <article key={t.thread_id}>
                <strong>
                  {gt`Temporary:`} {chats.find((c) => c.id === t.thread_id)?.title}
                </strong>
                <button
                  onClick={() =>
                    void act({ action: "temporary", mode: "regular", id: t.thread_id })
                  }
                >{gt`Save as regular chat`}</button>
                <button
                  onClick={() => {
                    if (window.confirm(gt`Discard this temporary conversation?`))
                      void act({ action: "discardTemporary", id: t.thread_id });
                  }}
                >{gt`Discard`}</button>
              </article>
            ))}
          {(tab === "Personal" || tab === "Projects") && (
            <>
              {tab === "Personal" ? (
                <>
                  <p>{gt`These settings belong to this app, not to your provider account.`}</p>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!data.settings.saved}
                      onChange={(e) =>
                        void act({ action: "preferences", mode: "saved", flag: e.target.checked })
                      }
                    />{" "}
                    {gt`Use saved memories`}
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!data.settings.history}
                      onChange={(e) =>
                        void act({ action: "preferences", mode: "history", flag: e.target.checked })
                      }
                    />{" "}
                    {gt`Reference relevant past chats`}
                  </label>
                </>
              ) : (
                <>
                  <label>
                    {gt`Project`}
                    <select value={scope} onChange={(e) => pickProject(e.target.value)}>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {gt`Project name`}
                    <input
                      maxLength={100}
                      value={projectName}
                      onChange={(e) => PN(e.target.value)}
                    />
                  </label>
                  <button
                    disabled={!projectName.trim()}
                    onClick={() =>
                      void act({ action: "createProject", text: projectName }).then((d) => {
                        if (d) PN("");
                      })
                    }
                  >{gt`Create chat project`}</button>
                  <button
                    disabled={!scope || !projectName.trim()}
                    onClick={() =>
                      void act({ action: "renameProject", scope, text: projectName }).then((d) => {
                        if (d) PN("");
                      })
                    }
                  >{gt`Rename selected project`}</button>
                  <label>
                    {gt`Chat to move`}
                    <select value={thread} onChange={(e) => H(e.target.value)}>
                      <option value="">{gt`Choose chat`}</option>
                      {chats.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    disabled={!thread || !scope}
                    onClick={() => {
                      if (
                        window.confirm(
                          gt`Move this chat into the selected project? Its future memory scope will change.`,
                        )
                      )
                        void act({ action: "moveProject", scope, thread });
                    }}
                  >{gt`Move chat to project`}</button>
                  <label>
                    <input
                      type="checkbox"
                      checked={isolated}
                      onChange={(e) => B(e.target.checked)}
                    />{" "}
                    {gt`Project-only memory`}
                  </label>
                  <p>{gt`Project-only mode blocks unverified runtimes. Changing the setting affects future sends, not past replies.`}</p>
                </>
              )}
              <label>
                {tab === "Personal" ? gt`Personal instructions` : gt`Project instructions`}
                <textarea value={instr} maxLength={12000} onChange={(e) => I(e.target.value)} />
              </label>
              <button
                onClick={() =>
                  void act(
                    tab === "Personal"
                      ? { action: "preferences", mode: "instructions", text: instr }
                      : { action: "project", scope, flag: isolated, text: instr },
                  )
                }
              >{gt`Save settings`}</button>
              <h3>{tab === "Personal" ? gt`Saved memories` : gt`Project sources & memories`}</h3>
              {data.entries
                .filter((x) => x.scope === scope)
                .map((x) => (
                  <article key={x.id}>
                    <small>
                      {x.kind} {gt`· revision`} {x.revision}
                    </small>
                    <p>{x.body}</p>
                    <button
                      onClick={() => {
                        N(x.body);
                        E(x.id);
                      }}
                    >{gt`Edit`}</button>{" "}
                    <button
                      onClick={() => void act({ action: "remove", id: x.id })}
                    >{gt`Remove`}</button>{" "}
                    {x.origin_thread && (
                      <button
                        onClick={() => openChat(x.origin_thread!)}
                      >{gt`Open original chat`}</button>
                    )}
                  </article>
                ))}
              <label>
                {editing
                  ? gt`Edit item`
                  : tab === "Personal"
                    ? gt`New memory`
                    : gt`New project note`}
                <textarea value={note} onChange={(e) => N(e.target.value)} maxLength={12000} />
              </label>
              {tab === "Projects" && (
                <label>
                  {gt`Import a text source`}{" "}
                  <input
                    type="file"
                    accept=".txt,.md,.csv,.json"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 12000) {
                        setError(gt`Use a text file smaller than 12 KB.`);
                        return;
                      }
                      N(await f.text());
                    }}
                  />
                </label>
              )}
              <button
                disabled={!note.trim() || (tab === "Projects" && !scope)}
                onClick={() =>
                  void act({
                    action: editing ? "edit" : "add",
                    id: editing,
                    text: note,
                    scope,
                    mode: tab === "Personal" ? "memory" : "source",
                  }).then((d) => {
                    if (d) {
                      N("");
                      E("");
                    }
                  })
                }
              >
                {gt`Save`} {editing ? "changes" : "item"}
              </button>
              {tab === "Projects" && selectedProject?.isolated === 1 && (
                <small> {gt`Project-only is on.`}</small>
              )}
            </>
          )}
          {tab === "Folders" && (
            <>
              <p>{gt`Folders organize chats without changing their project or memory scope.`}</p>
              <label>
                {gt`Folder`}
                <select
                  aria-label={gt`Folder`}
                  value={folder}
                  onChange={(e) => resetFolder(e.target.value)}
                >
                  <option value="">{gt`Create a folder`}</option>
                  {options}
                </select>
              </label>
              <label>
                {gt`Name`}
                <input value={title} onChange={(e) => Y(e.target.value)} />
              </label>
              <label>
                {gt`Parent`}
                <select aria-label={gt`Parent`} value={parent} onChange={(e) => P(e.target.value)}>
                  <option value="">{gt`Top level`}</option>
                  {options}
                </select>
              </label>
              <button
                disabled={!title.trim()}
                onClick={() =>
                  void act({ action: "folder", id: folder, text: title, parent }).then((d) => {
                    if (d) resetFolder("");
                  })
                }
              >{gt`Save folder`}</button>
              {folder &&
                ["up", "down"].map((mode) => (
                  <button
                    key={mode}
                    onClick={() => void act({ action: "reorder", id: folder, mode })}
                  >
                    {gt`Move folder`} {mode}
                  </button>
                ))}
              {folder && (
                <button
                  onClick={() => {
                    if (
                      window.confirm(
                        gt`Delete this folder and keep all chats? Child folders move up one level.`,
                      )
                    )
                      void act({ action: "deleteFolder", id: folder, mode: "keepChats" }).then(
                        (d) => {
                          if (d) resetFolder("");
                        },
                      );
                  }}
                >{gt`Delete folder…`}</button>
              )}
              <label>
                {gt`Chat`}
                <select aria-label={gt`Chat`} value={thread} onChange={(e) => H(e.target.value)}>
                  <option value="">{gt`Choose chat`}</option>
                  {chats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={!thread}
                onClick={() => void act({ action: "move", thread, parent: folder })}
              >
                {gt`Move to`} {folder ? folderName(folder) : gt`top level`}
              </button>
              <article>
                <strong>{gt`Unfiled chats`}</strong>
                {chats
                  .filter((c) => !data.memberships.some((m) => m.thread_id === c.id))
                  .map((c) => (
                    <button
                      key={c.id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData("application/localchat-id", c.id)}
                      onClick={() => openChat(c.id)}
                    >
                      {c.title}
                    </button>
                  ))}
              </article>
              {data.folders.map((f) => (
                <article
                  key={f.id}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("application/localchat-id"))
                      e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const id = e.dataTransfer.getData("application/localchat-id");
                    if (id) void act({ action: "move", thread: id, parent: f.id });
                  }}
                >
                  <strong>{folderName(f.id)}</strong>
                  {chats
                    .filter((c) =>
                      data.memberships.some((m) => m.thread_id === c.id && m.folder === f.id),
                    )
                    .map((c) => (
                      <button
                        key={c.id}
                        draggable
                        onDragStart={(e) =>
                          e.dataTransfer.setData("application/localchat-id", c.id)
                        }
                        onClick={() => openChat(c.id)}
                      >
                        {c.title}
                      </button>
                    ))}
                </article>
              ))}
            </>
          )}
          {tab === "Transcript" && (
            <>
              <label>
                {gt`Read chat`}
                <select value={thread} onChange={(e) => void readChat(e.target.value)}>
                  <option value="">{gt`Choose a chat`}</option>
                  {chats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {gt`Find archived chats`}
                <input value={needle} onChange={(e) => Q(e.target.value)} />
              </label>
              <button
                onClick={() =>
                  void request({ action: "archives", text: needle })
                    .then((d) => V(d.matches))
                    .catch((e) => setError(String(e)))
                }
              >{gt`Search archive`}</button>
              {hits.map((h) => (
                <button key={h.id} onClick={() => void readChat(h.id)}>
                  {h.title} · {h.text}
                </button>
              ))}
              {record && (
                <>
                  <button onClick={download}>{gt`Export Markdown`}</button>
                  {record.alternatives?.map((a) => (
                    <button key={a.id} onClick={() => openChat(a.id)}>
                      {gt`Other path:`} {a.title}
                    </button>
                  ))}
                  {record.messages.map((m) => (
                    <article key={m.id}>
                      <strong>
                        {m.role === "assistant"
                          ? [m.instance, m.model].filter(Boolean).join(" · ") || gt`Assistant`
                          : gt`You`}
                      </strong>
                      <p>{m.text}</p>
                      {!m.inherited && m.role === "user" && (
                        <button
                          onClick={() => {
                            editMessage(m.id);
                            changeRewrite(m.text);
                          }}
                        >{gt`Edit on a new path`}</button>
                      )}
                      {!m.inherited && m.role === "assistant" && (
                        <button
                          onClick={() => void variant(m.id)}
                        >{gt`Regenerate on a new path`}</button>
                      )}
                      {editId === m.id && (
                        <label>
                          {gt`Revised prompt`}
                          <textarea
                            value={rewrite}
                            onChange={(e) => changeRewrite(e.target.value)}
                          />
                          <button
                            disabled={!rewrite.trim()}
                            onClick={() => void variant(m.id, rewrite)}
                          >{gt`Send edited prompt`}</button>
                        </label>
                      )}
                      {m.role === "assistant" && (
                        <button
                          onClick={() =>
                            void act({ action: "saveAnswer", scope: record.project, id: m.id })
                          }
                        >{gt`Save answer as project source`}</button>
                      )}
                    </article>
                  ))}
                </>
              )}
            </>
          )}
          {tab === "Files" && (
            <>
              <p>{gt`Files attached to your chats. Reuse is explicit and stays in the same project.`}</p>
              <label>
                {gt`Filter files`}
                <input value={needle} onChange={(e) => Q(e.target.value)} />
              </label>
              {files
                .filter((f) => f.name.toLowerCase().includes(needle.toLowerCase()))
                .map((f) => (
                  <article key={f.thread + ":" + f.id}>
                    <strong>{f.name}</strong>
                    <p>
                      {f.title} · {f.size.toLocaleString()} bytes
                    </p>
                    <button onClick={() => void attach(f)}>{gt`Attach to current chat`}</button>
                  </article>
                ))}
            </>
          )}
          {tab === "Context" && (
            <>
              {inspected && (
                <article>
                  <p>{inspected.body}</p>
                  {inspected.thread && (
                    <button
                      onClick={() => openChat(inspected.thread!)}
                    >{gt`Open source chat`}</button>
                  )}
                </article>
              )}
              <p>{gt`References selected for recent turns. Removed notes no longer open here.`}</p>
              {data.used.map((run) => (
                <article key={run.run_id}>
                  <button onClick={() => openChat(run.thread_id)}>
                    {chats.find((c) => c.id === run.thread_id)?.title ?? gt`Unavailable chat`}
                  </button>
                  <small>
                    {gt`Run`} {run.run_id}
                  </small>
                  {(JSON.parse(run.sources) as { id: string; kind: string }[]).map((s) => (
                    <button
                      key={s.id}
                      onClick={() =>
                        void request({ action: "reference", thread: run.run_id, id: s.id })
                          .then(J)
                          .catch((e) => {
                            J(null);
                            setError(String(e));
                          })
                      }
                    >
                      {gt`Inspect`} {s.kind} · {s.id.slice(0, 8)}
                    </button>
                  ))}
                </article>
              ))}
            </>
          )}
        </fieldset>
      ) : (
        <p>{gt`Loading local library…`}</p>
      )}
    </dialog>
  );
}
