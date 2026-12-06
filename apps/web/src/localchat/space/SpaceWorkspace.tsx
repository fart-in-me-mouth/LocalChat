import { msg, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ClockIcon,
  Code2Icon,
  CopyPlusIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  Gamepad2Icon,
  GlobeIcon,
  ImageIcon,
  LayoutGridIcon,
  LayoutTemplateIcon,
  ListIcon,
  MoreHorizontalIcon,
  NetworkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  PresentationIcon,
  RotateCcwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { SidebarInset, SidebarTrigger } from "../../components/ui/sidebar";
import { Spinner } from "../../components/ui/spinner";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import {
  createArtifact,
  deleteArtifact,
  getArtifact,
  updateArtifactMeta,
  useArtifacts,
  type ArtifactRecord,
} from "./api";
import type { ArtifactKind } from "./artifactFence";
import { ARTIFACT_KIND_BADGE_CLASS, ARTIFACT_KIND_ICON, formatBytes } from "./artifactMeta";
import { ArtifactRightPanel } from "./ArtifactRightPanel";
import { LocalChatImage } from "./LocalChatImage";
import { SPACE_TEMPLATES, type SpaceTemplate } from "./templates";

type SpaceTab =
  | "recents"
  | "all"
  | "page"
  | "slides"
  | "sheet"
  | "image"
  | "site"
  | "game"
  | "trash";

function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return m(msg("Just now"));
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d`;
  return new Date(ts).toLocaleDateString();
}

function defaultStarterForKind(kind: ArtifactKind): {
  readonly title: string;
  readonly language: string;
  readonly body: string;
} {
  switch (kind) {
    case "page":
      return {
        title: m(msg("Untitled Page")),
        language: "markdown",
        body: "# Untitled Page\n\nStart writing notes, outlines, or checklists here.\n",
      };
    case "slides":
      return {
        title: m(msg("Untitled Deck")),
        language: "slides",
        body: "# Untitled Deck\n### Subtitle\n\n---\n\n## Key Points\n- Point one\n- Point two\n",
      };
    case "sheet":
      return {
        title: m(msg("Untitled Sheet")),
        language: "csv",
        body: "Name,Category,Value,Status\nItem 1,General,100,Active\nItem 2,General,250,Planned\n",
      };
    case "image":
      return {
        title: m(msg("Untitled Graphic")),
        language: "svg",
        body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200">
  <rect width="320" height="200" rx="16" fill="#0f172a"/>
  <circle cx="110" cy="100" r="46" fill="#6366f1" opacity="0.9"/>
  <circle cx="210" cy="100" r="46" fill="#10b981" opacity="0.85"/>
</svg>`,
      };
    case "site":
      return {
        title: m(msg("Untitled Site")),
        language: "html",
        body: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Untitled Site</title><style>body{font-family:system-ui,sans-serif;padding:40px;max-width:680px;margin:0 auto;color:#0f172a;}h1{margin-top:0;}</style></head>
<body><h1>Hello from Space</h1><p>Edit the HTML in Code or Split view to iterate live.</p></body>
</html>`,
      };
    case "game":
      return {
        title: m(msg("Untitled Game")),
        language: "html",
        body: SPACE_TEMPLATES.find((t) => t.kind === "game")?.body ?? "<h1>Game</h1>",
      };
    case "diagram":
      return {
        title: m(msg("Untitled Diagram")),
        language: "mermaid",
        body: "flowchart LR\n  Idea --> Prototype\n  Prototype --> Review\n  Review --> Launch\n",
      };
    case "code":
      return {
        title: m(msg("Untitled Snippet")),
        language: "typescript",
        body: "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
      };
  }
}

export interface SpaceWorkspaceProps {
  readonly scope?: string | undefined;
}

export function SpaceWorkspace({ scope = "" }: SpaceWorkspaceProps) {
  const gt = useGT();
  const [activeTab, setActiveTab] = useState<SpaceTab>("recents");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [creating, setCreating] = useState(false);

  const filterKind: ArtifactKind | undefined =
    activeTab === "recents" || activeTab === "all" || activeTab === "trash" ? undefined : activeTab;
  const filterTrashed = activeTab === "trash";

  const { artifacts, loading, error, reload } = useArtifacts({
    scope,
    kind: filterKind,
    query: searchQuery,
    trashed: filterTrashed,
    limit: activeTab === "recents" ? 30 : 200,
  });

  // Keep a separate lightweight recents feed for the left sidebar shortcuts.
  const { artifacts: recentShortcuts } = useArtifacts({
    scope,
    trashed: false,
    limit: 6,
  });

  const navItems: ReadonlyArray<{
    readonly id: SpaceTab;
    readonly label: string;
    readonly icon: typeof ClockIcon;
  }> = [
    { id: "recents", label: gt`Recents`, icon: ClockIcon },
    { id: "all", label: gt`All`, icon: LayoutGridIcon },
    { id: "page", label: gt`Pages`, icon: FileTextIcon },
    { id: "slides", label: gt`Slides`, icon: PresentationIcon },
    { id: "sheet", label: gt`Sheets`, icon: FileSpreadsheetIcon },
    { id: "image", label: gt`Images`, icon: ImageIcon },
    { id: "site", label: gt`Sites`, icon: GlobeIcon },
    { id: "game", label: gt`Games`, icon: Gamepad2Icon },
    { id: "trash", label: gt`Trash`, icon: Trash2Icon },
  ];

  const createOptions: ReadonlyArray<{
    readonly kind: ArtifactKind;
    readonly label: string;
    readonly icon: typeof FileTextIcon;
  }> = [
    { kind: "page", label: gt`Page`, icon: FileTextIcon },
    { kind: "slides", label: gt`Slides`, icon: PresentationIcon },
    { kind: "sheet", label: gt`Sheet`, icon: FileSpreadsheetIcon },
    { kind: "site", label: gt`Site`, icon: GlobeIcon },
    { kind: "game", label: gt`Game`, icon: Gamepad2Icon },
    { kind: "image", label: gt`SVG Image`, icon: ImageIcon },
    { kind: "diagram", label: gt`Diagram`, icon: NetworkIcon },
    { kind: "code", label: gt`Code`, icon: Code2Icon },
  ];

  const kindLabel = (kind: ArtifactKind): string => {
    switch (kind) {
      case "page":
        return gt`Page`;
      case "slides":
        return gt`Slides`;
      case "sheet":
        return gt`Sheet`;
      case "image":
        return gt`Image`;
      case "site":
        return gt`Site`;
      case "game":
        return gt`Game`;
      case "diagram":
        return gt`Diagram`;
      case "code":
        return gt`Code`;
    }
  };

  const handleCreateBlank = async (kind: ArtifactKind) => {
    if (creating) return;
    setCreating(true);
    try {
      const starter = defaultStarterForKind(kind);
      const created = await createArtifact({
        scope,
        kind,
        title: starter.title,
        language: starter.language,
        body: starter.body,
        author: "user",
      });
      if (activeTab === "trash") setActiveTab("all");
      setOpenArtifactId(created.artifact.id);
      reload();
    } finally {
      setCreating(false);
    }
  };

  const handleCreateFromTemplate = async (template: SpaceTemplate) => {
    if (creating) return;
    setCreating(true);
    try {
      const created = await createArtifact({
        scope,
        kind: template.kind,
        title: template.title,
        language: template.language,
        body: template.body,
        author: "user",
      });
      setOpenArtifactId(created.artifact.id);
      reload();
    } finally {
      setCreating(false);
    }
  };

  const handleTogglePin = async (item: ArtifactRecord) => {
    await updateArtifactMeta({ id: item.id, pinned: !item.pinned });
    reload();
  };

  const handleTrash = async (item: ArtifactRecord, trashed: boolean) => {
    await updateArtifactMeta({ id: item.id, trashed });
    if (trashed && openArtifactId === item.id) setOpenArtifactId(null);
    reload();
  };

  const handleDeleteForever = async (item: ArtifactRecord) => {
    await deleteArtifact(item.id);
    if (openArtifactId === item.id) setOpenArtifactId(null);
    reload();
  };

  const handleDuplicate = async (item: ArtifactRecord) => {
    const detail = await getArtifact(item.id);
    const copy = await createArtifact({
      scope: item.scope,
      kind: item.kind,
      title: `${item.title} (${gt`Copy`})`,
      language: item.language,
      body: detail.version.body,
      blob: detail.version.blob,
      author: "user",
    });
    setOpenArtifactId(copy.artifact.id);
    reload();
  };

  const commitRename = async () => {
    if (!renamingId) return;
    const trimmed = renameValue.trim();
    const targetId = renamingId;
    setRenamingId(null);
    if (!trimmed) return;
    await updateArtifactMeta({ id: targetId, title: trimmed });
    reload();
  };

  const showTemplates =
    !filterTrashed && !searchQuery.trim() && (activeTab === "recents" || activeTab === "all");

  return (
    <SidebarInset className="flex h-dvh min-h-0 min-w-0 flex-row overflow-hidden">
      {/* Left Space Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-border/70 bg-muted/20">
        <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="md:hidden" />
            <h1 className="text-base font-semibold tracking-tight text-foreground">{gt`Space`}</h1>
          </div>
          <Menu>
            <MenuTrigger render={<Button size="xs" disabled={creating} />}>
              <PlusIcon />
              {gt`Create`}
            </MenuTrigger>
            <MenuPopup align="end">
              {createOptions.map((option) => {
                const Icon = option.icon;
                return (
                  <MenuItem key={option.kind} onClick={() => void handleCreateBlank(option.kind)}>
                    <Icon className="size-4 text-muted-foreground" />
                    <span>{option.label}</span>
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        </div>

        <nav aria-label={gt`Space categories`} className="space-y-0.5 px-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors",
                  active
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Quick Recents Shortcuts */}
        {recentShortcuts.length > 0 ? (
          <div className="mt-5 flex min-h-0 flex-1 flex-col border-t border-border/60 px-2 pt-3 pb-3">
            <div className="px-2.5 pb-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
              {gt`Recent items`}
            </div>
            <div className="space-y-0.5 overflow-y-auto">
              {recentShortcuts.map((item) => {
                const Icon = ARTIFACT_KIND_ICON[item.kind];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setOpenArtifactId(item.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                      openArtifactId === item.id
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5 shrink-0 opacity-75" />
                    <span className="truncate">{item.title}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </aside>

      {/* Main Space Area */}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Controls */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/70 px-6 py-3.5">
          <InputGroup className="min-w-52 max-w-md flex-1">
            <InputGroupAddon>
              <SearchIcon className="size-4 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={gt`Search Space…`}
            />
          </InputGroup>

          <div className="flex items-center gap-2">
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="outline" disabled={creating} />}>
                <PlusIcon />
                {gt`Create`}
                <ChevronDownIcon className="size-3.5 opacity-70" />
              </MenuTrigger>
              <MenuPopup align="end">
                {createOptions.map((option) => {
                  const Icon = option.icon;
                  return (
                    <MenuItem key={option.kind} onClick={() => void handleCreateBlank(option.kind)}>
                      <Icon className="size-4 text-muted-foreground" />
                      <span>{option.label}</span>
                    </MenuItem>
                  );
                })}
              </MenuPopup>
            </Menu>

            <div
              role="group"
              aria-label={gt`Layout`}
              className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-0.5"
            >
              <Button
                size="icon-xs"
                variant={viewMode === "grid" ? "secondary" : "ghost"}
                aria-label={gt`Grid view`}
                onClick={() => setViewMode("grid")}
              >
                <LayoutGridIcon />
              </Button>
              <Button
                size="icon-xs"
                variant={viewMode === "list" ? "secondary" : "ghost"}
                aria-label={gt`List view`}
                onClick={() => setViewMode("list")}
              >
                <ListIcon />
              </Button>
            </div>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-6xl space-y-8">
            {/* Start with a template */}
            {showTemplates ? (
              <section aria-labelledby="space-templates-heading" className="space-y-3">
                <div className="flex items-center gap-2">
                  <LayoutTemplateIcon className="size-4 text-primary" />
                  <h2
                    id="space-templates-heading"
                    className="text-sm font-semibold text-foreground"
                  >
                    {gt`Start with a template`}
                  </h2>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  {SPACE_TEMPLATES.map((template) => {
                    const Icon = ARTIFACT_KIND_ICON[template.kind];
                    return (
                      <button
                        key={template.id}
                        type="button"
                        disabled={creating}
                        onClick={() => void handleCreateFromTemplate(template)}
                        className="group flex flex-col justify-between rounded-xl border border-border/75 bg-card p-3.5 text-left transition-all hover:border-primary/50 hover:shadow-sm disabled:opacity-60"
                      >
                        <div>
                          <div
                            className={cn(
                              "mb-3 flex h-16 items-center justify-center rounded-lg bg-gradient-to-br border border-border/40",
                              template.accentClassName,
                            )}
                          >
                            <Icon className="size-6 text-foreground/80 transition-transform group-hover:scale-110" />
                          </div>
                          <div className="text-sm font-medium text-foreground">
                            {template.title}
                          </div>
                          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {template.description}
                          </p>
                        </div>
                        <div className="mt-3 flex items-center justify-between">
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-2xs font-medium",
                              ARTIFACT_KIND_BADGE_CLASS[template.kind],
                            )}
                          >
                            {kindLabel(template.kind)}
                          </span>
                          <span className="text-2xs text-muted-foreground group-hover:text-primary">
                            {gt`Use`}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Artifacts List / Grid */}
            <section aria-labelledby="space-items-heading" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 id="space-items-heading" className="text-sm font-semibold text-foreground">
                  {navItems.find((n) => n.id === activeTab)?.label ?? gt`Space`}
                </h2>
                {!loading ? (
                  <span className="text-xs text-muted-foreground">
                    {artifacts.length} {artifacts.length === 1 ? gt`item` : gt`items`}
                  </span>
                ) : null}
              </div>

              {loading && artifacts.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                  <Spinner size="sm" />
                  {gt`Loading Space…`}
                </div>
              ) : error ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border/70 bg-card/50 py-12 text-center">
                  <p className="text-sm text-destructive">{error}</p>
                  <Button size="xs" variant="outline" onClick={reload}>
                    {gt`Retry`}
                  </Button>
                </div>
              ) : artifacts.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/15 py-16 text-center">
                  <LayoutGridIcon className="size-8 text-muted-foreground/50" />
                  <p className="text-sm font-medium text-foreground">
                    {filterTrashed
                      ? gt`Trash is empty`
                      : searchQuery.trim()
                        ? gt`No matching artifacts`
                        : gt`Nothing here yet`}
                  </p>
                  <p className="max-w-sm text-xs text-muted-foreground">
                    {filterTrashed
                      ? gt`Items moved to Trash stay here until you restore or delete them forever.`
                      : gt`Create a new page, deck, sheet, site, or game, or pick a template above.`}
                  </p>
                </div>
              ) : viewMode === "grid" ? (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                  {artifacts.map((item) => {
                    const Icon = ARTIFACT_KIND_ICON[item.kind];
                    const isRenaming = renamingId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="group relative flex flex-col justify-between rounded-xl border border-border/75 bg-card p-4 transition-all hover:border-primary/40 hover:shadow-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setOpenArtifactId(item.id)}
                            className="flex min-w-0 flex-1 items-start gap-3 text-left"
                          >
                            <span
                              className={cn(
                                "mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg",
                                ARTIFACT_KIND_BADGE_CLASS[item.kind],
                              )}
                            >
                              <Icon className="size-4.5" />
                            </span>
                            <div className="min-w-0 flex-1">
                              {isRenaming ? (
                                <Input
                                  size="compact"
                                  autoFocus
                                  value={renameValue}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setRenameValue(e.target.value)}
                                  onBlur={() => void commitRename()}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void commitRename();
                                    if (e.key === "Escape") setRenamingId(null);
                                  }}
                                />
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-foreground">
                                    {item.title}
                                  </span>
                                  {item.pinned ? (
                                    <PinIcon className="size-3 shrink-0 text-primary" />
                                  ) : null}
                                </div>
                              )}
                              <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                                <span>{kindLabel(item.kind)}</span>
                                <span aria-hidden="true">•</span>
                                <span className="font-mono">{`v${item.head}`}</span>
                                <span aria-hidden="true">•</span>
                                <span>{formatRelativeDate(item.updatedAt)}</span>
                              </div>
                            </div>
                          </button>

                          <ArtifactCardMenu
                            item={item}
                            trashed={filterTrashed}
                            onPin={() => void handleTogglePin(item)}
                            onRename={() => {
                              setRenamingId(item.id);
                              setRenameValue(item.title);
                            }}
                            onDuplicate={() => void handleDuplicate(item)}
                            onTrash={() => void handleTrash(item, true)}
                            onRestore={() => void handleTrash(item, false)}
                            onDeleteForever={() => void handleDeleteForever(item)}
                          />
                        </div>

                        {item.excerpt ? (
                          <button
                            type="button"
                            onClick={() => setOpenArtifactId(item.id)}
                            className="mt-3 line-clamp-2 text-left text-xs leading-relaxed text-muted-foreground"
                          >
                            {item.excerpt}
                          </button>
                        ) : item.kind === "image" && item.language === "png" ? (
                          <button
                            type="button"
                            aria-label={gt`Open ${item.title}`}
                            onClick={() => setOpenArtifactId(item.id)}
                            className="mt-3 flex h-36 cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-muted/30"
                          >
                            <LocalChatImage
                              artifactId={item.id}
                              alt={item.title}
                              className="h-full items-center"
                              imageClassName="max-h-36"
                            />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/75 bg-card">
                  {artifacts.map((item) => {
                    const Icon = ARTIFACT_KIND_ICON[item.kind];
                    const isRenaming = renamingId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-accent/40"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenArtifactId(item.id)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <span
                            className={cn(
                              "inline-flex size-8 shrink-0 items-center justify-center rounded-lg",
                              ARTIFACT_KIND_BADGE_CLASS[item.kind],
                            )}
                          >
                            <Icon className="size-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            {isRenaming ? (
                              <Input
                                size="compact"
                                autoFocus
                                value={renameValue}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onBlur={() => void commitRename()}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") void commitRename();
                                  if (e.key === "Escape") setRenamingId(null);
                                }}
                              />
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {item.title}
                                </span>
                                {item.pinned ? (
                                  <PinIcon className="size-3 shrink-0 text-primary" />
                                ) : null}
                              </div>
                            )}
                          </div>
                          <span className="hidden text-xs text-muted-foreground sm:inline">
                            {kindLabel(item.kind)}
                          </span>
                          <span className="hidden font-mono text-xs text-muted-foreground md:inline">
                            {`v${item.head}`}
                          </span>
                          <span className="hidden text-xs text-muted-foreground lg:inline">
                            {formatBytes(item.bytes)}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {formatRelativeDate(item.updatedAt)}
                          </span>
                        </button>

                        <ArtifactCardMenu
                          item={item}
                          trashed={filterTrashed}
                          onPin={() => void handleTogglePin(item)}
                          onRename={() => {
                            setRenamingId(item.id);
                            setRenameValue(item.title);
                          }}
                          onDuplicate={() => void handleDuplicate(item)}
                          onTrash={() => void handleTrash(item, true)}
                          onRestore={() => void handleTrash(item, false)}
                          onDeleteForever={() => void handleDeleteForever(item)}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>

        {/* Interactive Artifact Viewer / Editor Drawer */}
        {openArtifactId ? (
          <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-4xl border-l border-border bg-background shadow-2xl">
            <ArtifactRightPanel
              artifactId={openArtifactId}
              scope={scope}
              onClose={() => setOpenArtifactId(null)}
            />
          </div>
        ) : null}
      </main>
    </SidebarInset>
  );
}

function ArtifactCardMenu({
  item,
  trashed,
  onPin,
  onRename,
  onDuplicate,
  onTrash,
  onRestore,
  onDeleteForever,
}: {
  readonly item: ArtifactRecord;
  readonly trashed: boolean;
  readonly onPin: () => void;
  readonly onRename: () => void;
  readonly onDuplicate: () => void;
  readonly onTrash: () => void;
  readonly onRestore: () => void;
  readonly onDeleteForever: () => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost" aria-label={gt`Artifact actions`} />}
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {!trashed ? (
          <>
            <MenuItem onClick={onPin}>
              {item.pinned ? (
                <PinOffIcon className="size-4 text-muted-foreground" />
              ) : (
                <PinIcon className="size-4 text-muted-foreground" />
              )}
              <span>{item.pinned ? gt`Unpin` : gt`Pin`}</span>
            </MenuItem>
            <MenuItem onClick={onRename}>
              <PencilIcon className="size-4 text-muted-foreground" />
              <span>{gt`Rename`}</span>
            </MenuItem>
            <MenuItem onClick={onDuplicate}>
              <CopyPlusIcon className="size-4 text-muted-foreground" />
              <span>{gt`Duplicate`}</span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={onTrash}>
              <Trash2Icon className="size-4" />
              <span>{gt`Move to Trash`}</span>
            </MenuItem>
          </>
        ) : (
          <>
            <MenuItem onClick={onRestore}>
              <RotateCcwIcon className="size-4 text-muted-foreground" />
              <span>{gt`Restore`}</span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={onDeleteForever}>
              <Trash2Icon className="size-4" />
              <span>{gt`Delete forever`}</span>
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}
