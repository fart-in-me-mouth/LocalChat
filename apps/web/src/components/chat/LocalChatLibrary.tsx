import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronRightIcon, FileTextIcon, FolderIcon, PlusIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { assetEnvironment } from "../../state/assets";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useVisibleThreadShells } from "../../state/entities";
import {
  errorMessage,
  libraryRequest,
  type LibraryAction,
  type LibrarySnapshot,
} from "../settings/localChatLibraryApi";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle, DialogDescription } from "../ui/dialog";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

type Tab = "Projects" | "Files";

interface LibraryFile {
  id: string;
  project: string;
  thread: string;
  title: string;
  name: string;
  mime: string;
  size: number;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("rounded-xl border border-border/60 bg-card/40 p-3", className)}>
      {children}
    </div>
  );
}

async function reuseFile(
  resolveUrl: () => Promise<string | null>,
  file: LibraryFile,
  messages: { missing: string; unavailable: string; noChat: string },
) {
  const url = await resolveUrl();
  if (url === null) throw Error(messages.missing);
  const res = await fetch(url);
  if (!res.ok) throw Error(messages.unavailable);
  const bytes = await res.blob();
  const event = new CustomEvent("localchat:reuse-file", {
    cancelable: true,
    detail: { file: new File([bytes], file.name, { type: file.mime }), project: file.project },
  });
  if (window.dispatchEvent(event)) throw Error(messages.noChat);
}

export function LocalChatLibrary() {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LibrarySnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("Projects");
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [isolated, setIsolated] = useState(false);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState("");
  const [filter, setFilter] = useState("");
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const chats = useVisibleThreadShells();
  const navigate = useNavigate();
  const createAsset = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const envId = usePrimaryEnvironmentId();

  const project = data?.folders.find((f) => f.id === selected);
  const projectChats = chats.filter((c) =>
    data?.memberships.some((m) => m.thread_id === c.id && m.folder === selected),
  );
  const projectEntries = data?.entries.filter((x) => x.scope === selected) ?? [];

  async function attach(file: LibraryFile) {
    try {
      if (!envId) {
        setError(errorMessage(null, gt`Local environment unavailable.`));
        return;
      }
      const resolveUrl = async () => {
        const result = await createAsset({
          environmentId: envId,
          input: { resource: { _tag: "attachment", attachmentId: file.id } },
        });
        return result._tag === "Failure" ? null : result.value.relativeUrl;
      };
      await reuseFile(resolveUrl, file, {
        missing: gt`File no longer available.`,
        unavailable: gt`File unavailable.`,
        noChat: gt`Open a chat in the source project before reusing this file.`,
      });
      setOpen(false);
    } catch (e) {
      setError(errorMessage(e, gt`File unavailable.`));
    }
  }

  async function act(action: LibraryAction) {
    setError("");
    setBusy(true);
    try {
      const next = await libraryRequest(action, gt`Library unavailable.`);
      setData(next);
      if (["folder", "deleteFolder"].includes(String(action.action)))
        window.dispatchEvent(new Event("localchat:folders-changed"));
      setBusy(false);
      return next;
    } catch (e) {
      setError(errorMessage(e, gt`Library unavailable.`));
      setBusy(false);
      return null;
    }
  }

  function showProject(id: string, snapshot: LibrarySnapshot | null = data) {
    setSelected(id);
    const folder = snapshot?.folders.find((f) => f.id === id);
    const settings = snapshot?.projects.find((p) => p.id === id);
    setName(folder?.title ?? "");
    setInstructions(settings?.instructions ?? "");
    setIsolated(!!settings?.isolated);
    setNote("");
    setEditing("");
  }

  const openLibrary = useEffectEvent(() => {
    setOpen(true);
    setTab("Projects");
    setSelected("");
    setCreating(false);
    setNewName("");
    void act({ action: "list" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The dialog follows open requests from sidebar and composer actions.
  useEffect(() => {
    const request = () => openLibrary();
    window.addEventListener("localchat:library", request);
    return () => window.removeEventListener("localchat:library", request);
  }, []);

  function selectTab(next: Tab) {
    setTab(next);
    setFilter("");
    setError("");
    if (next === "Projects") setSelected("");
    if (next === "Files")
      void libraryRequest<{ files: LibraryFile[] }>(
        { action: "files" },
        gt`Unavailable or outside current scope.`,
      )
        .then((d) => setFiles(d.files))
        .catch((e: unknown) => setError(errorMessage(e, gt`Library unavailable.`)));
  }

  const openChat = (id: string) => {
    const chat = chats.find((c) => c.id === id);
    if (!chat) {
      setError(gt`This chat is no longer available here.`);
      return;
    }
    setOpen(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: chat.environmentId, threadId: chat.id },
    });
  };

  const tabs: { id: Tab; label: string; icon: ReactNode }[] = [
    { id: "Projects", label: gt`Projects`, icon: <FolderIcon /> },
    { id: "Files", label: gt`Files`, icon: <FileTextIcon /> },
  ];

  const chatCount = (id: string) =>
    chats.filter((c) => data?.memberships.some((m) => m.thread_id === c.id && m.folder === id))
      .length;

  const projectList = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {gt`Group related chats together and give them their own instructions.`}
        </p>
        <Button size="sm" onClick={() => setCreating(true)} disabled={creating}>
          <PlusIcon />
          {gt`New project`}
        </Button>
      </div>
      {creating && (
        <Card className="flex flex-col gap-3">
          <Field label={gt`Project name`}>
            <Input
              autoFocus
              maxLength={100}
              value={newName}
              placeholder={gt`For example: Trip planning`}
              onChange={(e) => setNewName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newName.trim()) {
                  e.preventDefault();
                  void act({ action: "folder", id: "", text: newName, parent: "" }).then((d) => {
                    if (d) {
                      setNewName("");
                      setCreating(false);
                    }
                  });
                }
              }}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!newName.trim()}
              onClick={() =>
                void act({ action: "folder", id: "", text: newName, parent: "" }).then((d) => {
                  if (d) {
                    setNewName("");
                    setCreating(false);
                  }
                })
              }
            >
              {gt`Create project`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setCreating(false);
                setNewName("");
              }}
            >
              {gt`Cancel`}
            </Button>
          </div>
        </Card>
      )}
      {data && data.folders.length === 0 && !creating && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {gt`No projects yet. Create one to keep related chats together.`}
        </p>
      )}
      <ul className="flex flex-col gap-1.5" aria-label={gt`Projects`}>
        {data?.folders.map((f) => {
          const count = chatCount(f.id);
          return (
            <li key={f.id}>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-border/60 bg-card/40 px-3 py-2.5 text-start outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/24"
                onClick={() => showProject(f.id)}
              >
                <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{f.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {count === 1 ? gt`1 chat` : gt`${{ count }} chats`}
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );

  const projectDetail = project && (
    <>
      <div>
        <Button size="sm" variant="ghost-muted" onClick={() => setSelected("")}>
          <ArrowLeftIcon />
          {gt`All projects`}
        </Button>
      </div>

      <Card className="flex flex-col gap-3">
        <Field label={gt`Name`}>
          <Input maxLength={100} value={name} onChange={(e) => setName(e.currentTarget.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!name.trim() || name.trim() === project.title}
            onClick={() =>
              void act({
                action: "folder",
                id: project.id,
                text: name,
                parent: project.parent ?? "",
              })
            }
          >
            {gt`Rename`}
          </Button>
          <Button
            size="sm"
            variant="destructive-outline"
            onClick={() => {
              if (
                window.confirm(
                  gt`Delete this project? Its chats are kept and move out of the project.`,
                )
              )
                void act({ action: "deleteFolder", id: project.id, mode: "keepChats" }).then(
                  (d) => {
                    if (d) setSelected("");
                  },
                );
            }}
          >
            {gt`Delete project`}
          </Button>
        </div>
      </Card>

      <Card className="flex flex-col gap-3">
        <Field label={gt`Project instructions`}>
          <Textarea
            rows={4}
            value={instructions}
            maxLength={12000}
            placeholder={gt`Tell Local Chat how to respond in this project.`}
            onChange={(e) => setInstructions(e.currentTarget.value)}
          />
        </Field>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">{gt`Project-only memory`}</p>
            <p className="text-xs text-muted-foreground">
              {gt`Keep what Local Chat learns in this project separate from your other chats. Works with Claude accounts only.`}
            </p>
          </div>
          <Switch
            aria-label={gt`Project-only memory`}
            checked={isolated}
            onCheckedChange={setIsolated}
          />
        </div>
        <div>
          <Button
            size="sm"
            onClick={() =>
              void act({ action: "project", scope: project.id, flag: isolated, text: instructions })
            }
          >
            {gt`Save project settings`}
          </Button>
        </div>
      </Card>

      <h3 className="text-sm font-semibold">{gt`Chats in this project`}</h3>
      {projectChats.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {gt`No chats yet. Add one from the chat menu in the sidebar.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {projectChats.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="w-full truncate rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent"
                onClick={() => openChat(c.id)}
              >
                {c.title}
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3 className="text-sm font-semibold">{gt`Sources & notes`}</h3>
      {projectEntries.length === 0 && (
        <p className="text-sm text-muted-foreground">{gt`Nothing here yet.`}</p>
      )}
      {projectEntries.map((x) => (
        <Card key={x.id} className="flex flex-col gap-2">
          <p className="whitespace-pre-wrap break-words text-sm">{x.body}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setNote(x.body);
                setEditing(x.id);
              }}
            >
              {gt`Edit`}
            </Button>
            <Button
              size="xs"
              variant="ghost-destructive"
              onClick={() => void act({ action: "remove", id: x.id })}
            >
              {gt`Remove`}
            </Button>
            {x.origin_thread && (
              <Button size="xs" variant="ghost" onClick={() => openChat(x.origin_thread!)}>
                {gt`Open original chat`}
              </Button>
            )}
          </div>
        </Card>
      ))}
      <Card className="flex flex-col gap-3">
        <Field label={editing ? gt`Edit note` : gt`New note`}>
          <Textarea
            rows={3}
            value={note}
            maxLength={12000}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        </Field>
        <Field label={gt`Import a text file`}>
          <Input
            type="file"
            accept=".txt,.md,.csv,.json"
            onChange={async (e) => {
              const f = e.currentTarget.files?.[0];
              if (!f) return;
              if (f.size > 12000) {
                setError(gt`Use a text file smaller than 12 KB.`);
                return;
              }
              setNote(await f.text());
            }}
          />
        </Field>
        <div>
          <Button
            size="sm"
            disabled={!note.trim()}
            onClick={() =>
              void act({
                action: editing ? "edit" : "add",
                id: editing,
                text: note,
                scope: project.id,
                mode: "source",
              }).then((d) => {
                if (d) {
                  setNote("");
                  setEditing("");
                }
              })
            }
          >
            {editing ? gt`Save changes` : gt`Add note`}
          </Button>
        </div>
      </Card>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup className="h-[min(44rem,90dvh)] max-w-3xl">
        <DialogHeader className="-mb-3 max-sm:mb-0">
          <DialogTitle>{gt`Library`}</DialogTitle>
          <DialogDescription>
            {gt`Your projects and files. Saved memories live in Settings.`}
          </DialogDescription>
        </DialogHeader>
        <div
          className="flex gap-1 border-b px-6 pb-3"
          role="tablist"
          aria-label={gt`Library sections`}
        >
          {tabs.map((t) => (
            <Button
              key={t.id}
              size="sm"
              role="tab"
              aria-selected={tab === t.id}
              variant={tab === t.id ? "secondary" : "ghost-muted"}
              onClick={() => selectTab(t.id)}
            >
              {t.icon}
              {t.label}
            </Button>
          ))}
        </div>
        <ScrollArea>
          <div className="flex flex-col gap-4 p-6">
            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/32 bg-destructive/8 px-3 py-2 text-sm text-destructive-foreground"
              >
                {error}
              </p>
            ) : null}
            {!data ? (
              <p className="text-sm text-muted-foreground">{gt`Loading…`}</p>
            ) : (
              <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
                {data.temporary
                  .filter((t) => chats.some((c) => c.id === t.thread_id))
                  .map((t) => (
                    <Card key={t.thread_id} className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {gt`Temporary chat:`} {chats.find((c) => c.id === t.thread_id)?.title}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void act({ action: "temporary", mode: "regular", id: t.thread_id })
                        }
                      >
                        {gt`Save as regular chat`}
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive-outline"
                        onClick={() => {
                          if (window.confirm(gt`Discard this temporary conversation?`))
                            void act({ action: "discardTemporary", id: t.thread_id });
                        }}
                      >
                        {gt`Discard`}
                      </Button>
                    </Card>
                  ))}

                {tab === "Projects" && (projectDetail || projectList)}

                {tab === "Files" && (
                  <>
                    <p className="text-sm text-muted-foreground">
                      {gt`Files attached to your chats. Reuse is explicit and stays in the same project.`}
                    </p>
                    <Field label={gt`Filter files`}>
                      <Input value={filter} onChange={(e) => setFilter(e.currentTarget.value)} />
                    </Field>
                    {files
                      .filter((f) => f.name.toLowerCase().includes(filter.toLowerCase()))
                      .map((f) => (
                        <Card key={f.thread + ":" + f.id} className="flex items-center gap-3">
                          <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{f.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {f.title} · {f.size.toLocaleString()} {gt`bytes`}
                            </p>
                          </div>
                          <Button size="sm" variant="outline" onClick={() => void attach(f)}>
                            {gt`Attach to current chat`}
                          </Button>
                        </Card>
                      ))}
                  </>
                )}
              </fieldset>
            )}
          </div>
        </ScrollArea>
      </DialogPopup>
    </Dialog>
  );
}
