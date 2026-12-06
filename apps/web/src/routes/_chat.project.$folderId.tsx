import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CheckSquareIcon,
  DownloadIcon,
  EllipsisIcon,
  FileTextIcon,
  GlobeIcon,
  LockIcon,
  MessageSquareIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UploadCloudIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type DragEvent, type FormEvent } from "react";

import { sortScopedProjectsForSidebar } from "~/components/Sidebar.logic";
import { useLibraryFolders } from "~/components/sidebar/useLibraryFolders";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { cn, newThreadId } from "~/lib/utils";
import { downloadProjectExport } from "~/localchat/scheduled";
import { AddWebPageDialog } from "~/localchat/sources/AddWebPageDialog";
import {
  deleteSources,
  uploadFileToSources,
  useProjectMeta,
  useProjectSources,
  type SourceFile,
  type UploadProgress,
} from "~/localchat/sources/api";
import { ProjectIconBadge } from "~/localchat/sources/ProjectIconPicker";
import { ProjectSettingsModal } from "~/localchat/sources/ProjectSettingsModal";
import { SourcePreviewDialog } from "~/localchat/sources/SourcePreviewDialog";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { environmentServerConfigsAtom } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "~/types";

type ProjectTab = "chats" | "sources";
type SourceFilter = "all" | "pdf" | "docs" | "code" | "web";
type SourceSort = "newest" | "name" | "size";

interface UploadQueueItem {
  readonly id: string;
  readonly name: string;
  readonly progress: UploadProgress;
  readonly error?: string;
}

const CODE_EXTENSIONS = new Set([
  "json",
  "jsonl",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "tsx",
  "py",
  "rb",
  "rs",
  "go",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "sql",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "graphql",
  "proto",
  "ipynb",
]);

const SHEET_EXTENSIONS = new Set(["csv", "tsv", "xlsx", "ods"]);

function getExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function classifySourceKind(file: SourceFile): "pdf" | "web" | "sheet" | "code" | "doc" {
  if (file.origin === "url") return "web";
  const ext = getExtension(file.name);
  const mime = file.mime.toLowerCase();
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (SHEET_EXTENSIONS.has(ext) || mime.includes("spreadsheet") || mime === "text/csv") {
    return "sheet";
  }
  if (
    CODE_EXTENSIONS.has(ext) ||
    mime === "application/json" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime === "application/xml"
  ) {
    return "code";
  }
  return "doc";
}

function matchesSourceFilter(file: SourceFile, filter: SourceFilter): boolean {
  if (filter === "all") return true;
  const kind = classifySourceKind(file);
  if (filter === "pdf") return kind === "pdf";
  if (filter === "web") return kind === "web";
  if (filter === "code") return kind === "code";
  return kind === "doc" || kind === "sheet";
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCharCount(chars: number): string {
  if (chars < 1000) return `${chars}`;
  return `${(chars / 1000).toFixed(1)}k`;
}

function formatShortDate(input: string | number): string {
  const date = typeof input === "number" ? new Date(input) : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  }).format(date);
}

const SOURCE_BADGE_HEX: Record<"pdf" | "web" | "code" | "sheet" | "doc", string> = {
  pdf: "#ef4444",
  web: "#06b6d4",
  code: "#f59e0b",
  sheet: "#10b981",
  doc: "#3b82f6",
};

function SourceTypeBadge({ file }: { readonly file: SourceFile }) {
  const kind = classifySourceKind(file);
  const ext = getExtension(file.name);
  const hex = SOURCE_BADGE_HEX[kind];
  const label =
    kind === "pdf"
      ? "PDF"
      : kind === "web"
        ? "WEB"
        : kind === "code"
          ? "</>"
          : kind === "sheet"
            ? ext === "csv"
              ? "CSV"
              : "XLS"
            : ext === "md" || ext === "markdown"
              ? "MD"
              : "DOC";

  return (
    <span
      style={{
        backgroundColor: `color-mix(in srgb, ${hex} 14%, transparent)`,
        color: hex,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${hex} 28%, transparent)`,
      }}
      className="inline-flex h-8 w-10 shrink-0 items-center justify-center rounded-lg font-mono font-semibold text-2xs"
    >
      {label}
    </span>
  );
}

function ProjectHomePage() {
  const { folderId } = Route.useParams();
  const gt = useGT();
  const navigate = useNavigate();

  const { index: folderIndex, moveChat } = useLibraryFolders();
  const { folder: metaFolder, meta, refresh: refreshMeta, setMeta } = useProjectMeta(folderId);
  const { files, loading: sourcesLoading, refresh: refreshSources } = useProjectSources(folderId);

  const projects = useProjects();
  const visibleThreads = useVisibleThreadShells();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const handleNewThread = useNewThreadHandler();
  const { openScratchProject, scratchEnvironmentId } = useScratchProject();
  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });

  const [activeTab, setActiveTab] = useState<ProjectTab>("chats");
  const [promptInput, setPromptInput] = useState("");
  const [startingChat, setStartingChat] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [webDialogOpen, setWebDialogOpen] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<{
    readonly fileId: string;
    readonly title: string;
  } | null>(null);

  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [sourceSort, setSourceSort] = useState<SourceSort>("newest");
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dragActive, setDragActive] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<ReadonlyArray<UploadQueueItem>>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const folderRecord =
    folderIndex.folders.find((candidate) => candidate.id === folderId) ?? metaFolder;
  const projectTitle = folderRecord?.title ?? gt`Project`;

  const memberThreadIds = new Set<string>();
  for (const membership of folderIndex.members) {
    if (membership.folder === folderId) memberThreadIds.add(membership.thread_id);
  }

  const projectThreads = visibleThreads
    .filter((thread) => memberThreadIds.has(thread.id))
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const filteredSortedSources = files
    .filter((file) => matchesSourceFilter(file, sourceFilter))
    .toSorted((left, right) => {
      if (sourceSort === "name") return left.name.localeCompare(right.name);
      if (sourceSort === "size") return right.bytes - left.bytes;
      return right.createdAt.localeCompare(left.createdAt);
    });

  const [exporting, setExporting] = useState(false);
  const handleExport = async (format: "markdown" | "zip") => {
    setExporting(true);
    try {
      await downloadProjectExport(folderId, format);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not export this project`,
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setExporting(false);
    }
  };

  const handleStartProjectChat = async (event: FormEvent) => {
    event.preventDefault();
    if (startingChat) return;
    setStartingChat(true);
    const prompt = promptInput.trim();

    try {
      const activeProjects = projects.filter((project) => project.archivedAt == null);
      let targetProject =
        sortScopedProjectsForSidebar(activeProjects, visibleThreads, "updated_at")[0] ?? null;

      if (targetProject === null) {
        const envId = scratchEnvironmentId(primaryEnvironmentId);
        if (envId !== null) {
          targetProject = await openScratchProject(envId);
        }
      }
      if (targetProject === null) return;

      const projectRef = scopeProjectRef(targetProject.environmentId, targetProject.id);
      const serverConfig = appAtomRegistry
        .get(environmentServerConfigsAtom)
        .get(targetProject.environmentId);
      const targetServerSettings = serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
      const providers = serverConfig?.providers ?? [];
      const projectSettings = resolveProjectSettings(
        targetServerSettings,
        targetProject.id,
        targetProject,
      );
      const modelResolution = resolveNewThreadModelSelection({
        defaultSelection:
          projectSettings.settings.defaultModelSelection ??
          resolveProjectDefaultProviderModelSelection(
            providers,
            targetServerSettings,
            targetProject.id,
          ),
        fallbackSelection: targetServerSettings.fallbackModelSelection ?? null,
        providers,
        settings: targetServerSettings,
        projectId: targetProject.id,
        now: Date.now(),
      });

      if (modelResolution.selection !== null) {
        const threadId = newThreadId();
        const title = prompt.length > 0 ? prompt.slice(0, 72) : gt`New chat`;
        const created = await createThread({
          environmentId: targetProject.environmentId,
          input: {
            threadId,
            projectId: targetProject.id,
            title,
            modelSelection: modelResolution.selection,
            runtimeMode: projectSettings.settings.defaultRuntimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
          },
        });
        if (created._tag === "Success") {
          await moveChat(threadId, folderId);
          if (prompt.length > 0) {
            useComposerDraftStore
              .getState()
              .setPrompt(scopeThreadRef(targetProject.environmentId, threadId), prompt);
          }
          setPromptInput("");
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(targetProject.environmentId, threadId)),
          });
          return;
        }
      }

      // Fallback when no model selection is available yet: open a draft with the prompt seeded.
      const opened = await handleNewThread(projectRef, prompt.length > 0 ? { prompt } : undefined);
      if (opened !== null) {
        void moveChat(opened.threadId, folderId);
        setPromptInput("");
      }
    } finally {
      setStartingChat(false);
    }
  };

  const enqueueUploads = async (incoming: ReadonlyArray<File>) => {
    if (incoming.length === 0) return;
    setActiveTab("sources");

    for (const file of incoming) {
      const itemId = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setUploadQueue((current) => [
        ...current,
        { id: itemId, name: file.name, progress: { stage: "reading", percent: 5 } },
      ]);

      try {
        await uploadFileToSources(folderId, file, (progress) => {
          setUploadQueue((current) =>
            current.map((entry) => (entry.id === itemId ? { ...entry, progress } : entry)),
          );
        });
        setUploadQueue((current) => current.filter((entry) => entry.id !== itemId));
        void refreshSources();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : gt`Upload failed.`;
        setUploadQueue((current) =>
          current.map((entry) => (entry.id === itemId ? { ...entry, error: message } : entry)),
        );
      }
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length > 0) void enqueueUploads(dropped);
  };

  const handleDeleteSourceIds = async (ids: ReadonlyArray<string>) => {
    if (ids.length === 0) return;
    setDeletingIds((current) => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      return next;
    });
    try {
      await deleteSources(ids);
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
      await refreshSources();
    } finally {
      setDeletingIds((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  };

  const toggleSelection = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const filterLabels: ReadonlyArray<{ readonly id: SourceFilter; readonly label: string }> = [
    { id: "all", label: gt`All` },
    { id: "pdf", label: gt`PDF` },
    { id: "docs", label: gt`Docs` },
    { id: "code", label: gt`Code` },
    { id: "web", label: gt`Web` },
  ];

  return (
    <SidebarInset
      role="main"
      className="flex h-dvh min-h-0 flex-col overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/50"
      >
        <div className="flex min-w-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
          <ProjectIconBadge icon={meta.icon || "Folder"} color={meta.color || "blue"} size="sm" />
          <h1 className="truncate font-semibold text-foreground text-sm">{projectTitle}</h1>
          {meta.isolated ? (
            <Badge variant="secondary" size="sm">
              <LockIcon aria-hidden className="size-2.5" />
              {gt`Project-only`}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          <Menu>
            <MenuTrigger
              render={<Button type="button" variant="ghost-muted" size="sm" disabled={exporting} />}
            >
              <DownloadIcon aria-hidden className="size-3.5" />
              {exporting ? gt`Exporting…` : gt`Export`}
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                onClick={() => void handleExport("markdown")}
              >{gt`Markdown (.md)`}</MenuItem>
              <MenuItem onClick={() => void handleExport("zip")}>
                {gt`Project bundle (.zip)`}
              </MenuItem>
            </MenuPopup>
          </Menu>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Project settings`}
            onClick={() => setSettingsOpen(true)}
          >
            <EllipsisIcon aria-hidden className="size-4" />
          </Button>
        </div>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8">
          {/* Hero & Centered Pill Composer */}
          <section className="flex flex-col items-center gap-4 text-center">
            <ProjectIconBadge icon={meta.icon || "Folder"} color={meta.color || "blue"} size="lg" />
            <div className="space-y-1">
              <h2 className="font-semibold text-2xl text-foreground tracking-tight">
                {projectTitle}
              </h2>
              {meta.instructions ? (
                <p className="mx-auto line-clamp-2 max-w-xl text-muted-foreground text-sm">
                  {meta.instructions}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground text-xs transition-colors hover:text-foreground"
                >
                  <SlidersHorizontalIcon aria-hidden className="size-3" />
                  {gt`Add project instructions`}
                </button>
              )}
            </div>

            <form
              onSubmit={(event) => void handleStartProjectChat(event)}
              className="mt-1 flex w-full max-w-2xl items-center gap-2 rounded-full border border-input bg-card/80 py-1.5 pr-2 pl-5 shadow-sm transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/20"
            >
              <input
                type="text"
                value={promptInput}
                disabled={startingChat}
                onChange={(event) => setPromptInput(event.target.value)}
                placeholder={gt`New chat in ${projectTitle}`}
                aria-label={gt`New chat in ${projectTitle}`}
                className="min-w-0 flex-1 bg-transparent text-foreground text-sm outline-none placeholder:text-muted-foreground"
              />
              <Button
                type="submit"
                size="icon-sm-pill"
                disabled={startingChat}
                aria-label={gt`Start chat`}
              >
                {startingChat ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <ArrowUpIcon aria-hidden className="size-4" />
                )}
              </Button>
            </form>
          </section>

          {/* Tabs */}
          <div className="flex items-center justify-between border-b border-border/60">
            <div role="tablist" className="flex items-center gap-5">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "chats"}
                onClick={() => setActiveTab("chats")}
                className={cn(
                  "relative flex cursor-pointer items-center gap-2 pb-2.5 font-medium text-sm transition-colors outline-none",
                  activeTab === "chats"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {gt`Chats`}
                <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                  {projectThreads.length}
                </span>
                {activeTab === "chats" ? (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground" />
                ) : null}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "sources"}
                onClick={() => setActiveTab("sources")}
                className={cn(
                  "relative flex cursor-pointer items-center gap-2 pb-2.5 font-medium text-sm transition-colors outline-none",
                  activeTab === "sources"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {gt`Sources`}
                <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                  {files.length}
                </span>
                {activeTab === "sources" ? (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground" />
                ) : null}
              </button>
            </div>
          </div>

          {/* Chats Tab */}
          {activeTab === "chats" ? (
            <section className="space-y-1.5">
              {projectThreads.length === 0 ? (
                <div className="rounded-2xl border border-border/60 border-dashed py-4">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <MessageSquareIcon />
                      </EmptyMedia>
                      <EmptyTitle>{gt`No chats in this project yet`}</EmptyTitle>
                      <EmptyDescription>
                        {gt`Start a conversation above or drag an existing chat into this project from the sidebar.`}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/40">
                  {projectThreads.map((thread) => (
                    <li key={`${thread.environmentId}:${thread.id}`}>
                      <button
                        type="button"
                        onClick={() =>
                          void navigate({
                            to: "/$environmentId/$threadId",
                            params: buildThreadRouteParams(
                              scopeThreadRef(thread.environmentId, thread.id),
                            ),
                          })
                        }
                        className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <MessageSquareIcon
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-foreground text-sm">
                            {thread.title || gt`Untitled chat`}
                          </p>
                          <p className="truncate text-muted-foreground text-xs">
                            {thread.modelSelection.model}
                          </p>
                        </div>
                        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                          {formatShortDate(thread.updatedAt)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            /* Sources Tab */
            <section
              onDragOver={(event) => {
                event.preventDefault();
                if (!dragActive) setDragActive(true);
              }}
              onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setDragActive(false);
              }}
              onDrop={handleDrop}
              className={cn(
                "space-y-4 rounded-2xl transition-colors",
                dragActive &&
                  "bg-primary/5 ring-2 ring-primary/40 ring-offset-4 ring-offset-background",
              )}
            >
              {/* Action & Filter Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {filterLabels.map((item) => {
                    const active = sourceFilter === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSourceFilter(item.id)}
                        className={cn(
                          "cursor-pointer rounded-full px-2.5 py-1 font-medium text-xs transition-colors",
                          active
                            ? "bg-foreground text-background"
                            : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-28">
                    <Select
                      value={sourceSort}
                      onValueChange={(value) => {
                        if (value === "newest" || value === "name" || value === "size") {
                          setSourceSort(value);
                        }
                      }}
                    >
                      <SelectTrigger size="compact" aria-label={gt`Sort sources`}>
                        <SelectValue>
                          {sourceSort === "name"
                            ? gt`Name`
                            : sourceSort === "size"
                              ? gt`Size`
                              : gt`Newest`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="newest">{gt`Newest`}</SelectItem>
                        <SelectItem value="name">{gt`Name`}</SelectItem>
                        <SelectItem value="size">{gt`Size`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>

                  {files.length > 0 ? (
                    <Button
                      type="button"
                      variant={selecting ? "secondary" : "outline"}
                      size="compact"
                      onClick={() => {
                        setSelecting((current) => !current);
                        setSelectedIds(new Set());
                      }}
                    >
                      <CheckSquareIcon aria-hidden className="size-3.5" />
                      {selecting ? gt`Done` : gt`Select files`}
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    variant="outline"
                    size="compact"
                    onClick={() => setWebDialogOpen(true)}
                  >
                    <GlobeIcon aria-hidden className="size-3.5" />
                    {gt`Add web page`}
                  </Button>

                  <Button
                    type="button"
                    size="compact"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <PlusIcon aria-hidden className="size-3.5" />
                    {gt`Add sources`}
                  </Button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      const chosen = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      if (chosen.length > 0) void enqueueUploads(chosen);
                    }}
                  />
                </div>
              </div>

              {/* Bulk Selection Bar */}
              {selecting ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/50 px-3.5 py-2 text-sm">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      className="cursor-pointer font-medium text-foreground text-xs underline-offset-4 hover:underline"
                      onClick={() => {
                        if (selectedIds.size === filteredSortedSources.length) {
                          setSelectedIds(new Set());
                        } else {
                          setSelectedIds(new Set(filteredSortedSources.map((file) => file.id)));
                        }
                      }}
                    >
                      {selectedIds.size === filteredSortedSources.length
                        ? gt`Clear selection`
                        : gt`Select all`}
                    </button>
                    <span className="text-muted-foreground text-xs">
                      {gt`${selectedIds.size} selected`}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    disabled={selectedIds.size === 0}
                    onClick={() => void handleDeleteSourceIds([...selectedIds])}
                  >
                    <Trash2Icon aria-hidden className="size-3.5" />
                    {gt`Delete selected`}
                  </Button>
                </div>
              ) : null}

              {/* Active Upload Progress Queue */}
              {uploadQueue.length > 0 ? (
                <div className="space-y-2">
                  {uploadQueue.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center gap-3 rounded-xl border border-border/70 bg-card/70 px-3.5 py-2.5 text-sm"
                    >
                      {item.error ? (
                        <AlertTriangleIcon
                          aria-hidden
                          className="size-4 shrink-0 text-destructive"
                        />
                      ) : (
                        <Spinner className="size-4 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-foreground text-xs">
                            {item.name}
                          </span>
                          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                            {item.error
                              ? item.error
                              : item.progress.stage === "extracting"
                                ? item.progress.detail
                                  ? gt`Extracting PDF (${item.progress.detail})…`
                                  : gt`Extracting PDF…`
                                : item.progress.stage === "uploading"
                                  ? gt`Indexing…`
                                  : gt`Reading…`}
                          </span>
                        </div>
                        {!item.error ? (
                          <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary transition-[width] duration-150"
                              style={{ width: `${item.progress.percent}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                      {item.error ? (
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-xs"
                          aria-label={gt`Dismiss error`}
                          onClick={() =>
                            setUploadQueue((current) =>
                              current.filter((entry) => entry.id !== item.id),
                            )
                          }
                        >
                          <XIcon aria-hidden className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Drag-and-drop Upload Zone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={cn(
                  "flex cursor-pointer items-center justify-center gap-3 rounded-xl border border-border/70 border-dashed bg-muted/20 px-4 py-4 text-muted-foreground text-sm transition-colors hover:border-foreground/30 hover:bg-muted/40 hover:text-foreground",
                  dragActive && "border-primary bg-primary/10 text-foreground",
                )}
              >
                <UploadCloudIcon aria-hidden className="size-4.5 shrink-0" />
                <span>
                  {dragActive
                    ? gt`Drop files to add them as project sources`
                    : gt`Drag and drop PDFs, documents, code, or text files here, or click to browse`}
                </span>
              </div>

              {/* Source File List */}
              {sourcesLoading ? (
                <div className="flex justify-center py-10">
                  <Spinner />
                </div>
              ) : filteredSortedSources.length === 0 ? (
                <div className="rounded-2xl border border-border/60 py-2">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <FileTextIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        {files.length === 0
                          ? gt`No sources added yet`
                          : gt`No sources match this filter`}
                      </EmptyTitle>
                      <EmptyDescription>
                        {files.length === 0
                          ? gt`Upload PDFs, notes, spreadsheets, code, or web pages so every chat in this project can search and cite them.`
                          : gt`Try switching back to All to see every file in this project.`}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/40">
                  {filteredSortedSources.map((file) => {
                    const isSelected = selectedIds.has(file.id);
                    const isDeleting = deletingIds.has(file.id);
                    const needsOcr =
                      file.status === "unsupported" &&
                      (file.error?.toLowerCase().includes("ocr") ?? false);

                    return (
                      <li
                        key={file.id}
                        className="group flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-accent/40"
                      >
                        {selecting ? (
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={() => toggleSelection(file.id)}
                            aria-label={gt`Select ${file.name}`}
                          />
                        ) : null}

                        <button
                          type="button"
                          onClick={() => {
                            if (selecting) {
                              toggleSelection(file.id);
                              return;
                            }
                            setPreviewTarget({ fileId: file.id, title: file.name });
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none"
                        >
                          <SourceTypeBadge file={file} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-medium text-foreground text-sm">
                                {file.name}
                              </span>
                              {needsOcr ? (
                                <Badge variant="warning" size="sm">
                                  {gt`Needs OCR`}
                                </Badge>
                              ) : file.status === "failed" || file.status === "unsupported" ? (
                                <Badge variant="error" size="sm">
                                  {file.status === "failed" ? gt`Failed` : gt`Unsupported`}
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
                              {file.pages !== null && file.pages > 0 ? (
                                <span className="tabular-nums">{gt`${file.pages} pages`}</span>
                              ) : null}
                              {file.chars > 0 ? (
                                <span className="tabular-nums">
                                  {gt`${formatCharCount(file.chars)} chars`}
                                </span>
                              ) : null}
                              <span className="tabular-nums">{formatByteSize(file.bytes)}</span>
                              {file.originRef ? (
                                <span className="max-w-xs truncate font-mono text-2xs">
                                  {file.originRef}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <span className="hidden shrink-0 text-muted-foreground text-xs tabular-nums sm:inline">
                            {formatShortDate(file.createdAt)}
                          </span>
                        </button>

                        {!selecting ? (
                          <span className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                            <Button
                              type="button"
                              variant="ghost-destructive"
                              size="icon-xs"
                              disabled={isDeleting}
                              aria-label={gt`Delete ${file.name}`}
                              onClick={() => void handleDeleteSourceIds([file.id])}
                            >
                              {isDeleting ? (
                                <Spinner className="size-3.5" />
                              ) : (
                                <Trash2Icon aria-hidden className="size-3.5" />
                              )}
                            </Button>
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </div>
      </ScrollArea>

      <ProjectSettingsModal
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        scope={folderId}
        initialTitle={projectTitle}
        initialMeta={meta}
        onSaved={({ meta: nextMeta }) => {
          setMeta(nextMeta);
          void refreshMeta();
        }}
      />

      <AddWebPageDialog
        open={webDialogOpen}
        onOpenChange={setWebDialogOpen}
        scope={folderId}
        onAdded={() => {
          void refreshSources();
        }}
      />

      <SourcePreviewDialog
        open={previewTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewTarget(null);
        }}
        fileId={previewTarget?.fileId ?? null}
        fallbackTitle={previewTarget?.title}
      />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/project/$folderId")({
  component: ProjectHomePage,
});
