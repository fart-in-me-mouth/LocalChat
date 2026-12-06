import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  BookmarkPlusIcon,
  CheckIcon,
  Code2Icon,
  Columns2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  Maximize2Icon,
  Minimize2Icon,
  SaveIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { addArtifactVersion, createArtifact, useArtifactDetail, type ArtifactRecord } from "./api";
import type { ArtifactKind } from "./artifactFence";
import {
  ARTIFACT_KIND_BADGE_CLASS,
  ARTIFACT_KIND_ICON,
  downloadBlobFile,
  mimeTypeForArtifact,
  safeDownloadFilename,
} from "./artifactMeta";
import {
  exportArtifactCsv,
  exportArtifactHtml,
  exportArtifactMarkdown,
  exportArtifactPrintableHtml,
  exportArtifactSvg,
} from "./artifactExport";
import { ArtifactSandboxFrame } from "./ArtifactSandboxFrame";
import { CanvasSelectionEdit } from "./CanvasSelectionEdit";
import { GameStudioBar } from "./GameStudioControls";
import { LocalChatImage } from "./LocalChatImage";

export interface LiveArtifactDraft {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language?: string | null | undefined;
  readonly content: string;
  readonly streaming?: boolean | undefined;
}

export interface ArtifactRightPanelProps {
  readonly artifactId?: string | null | undefined;
  readonly liveDraft?: LiveArtifactDraft | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly scope?: string | undefined;
  readonly onSaved?: ((artifact: ArtifactRecord) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export const FIX_ARTIFACT_ERROR_EVENT = "localchat:fix-artifact-error";

export interface FixArtifactErrorDetail {
  readonly artifactId: string | null;
  readonly title: string;
  readonly error: string;
  readonly threadId: string | null;
}

const MAX_SELECTION_CHARS = 4000;
const NO_SELECTION = { text: "", start: -1, end: -1 } as const;

export function ArtifactRightPanel({
  artifactId,
  liveDraft,
  threadId = null,
  scope = "",
  onSaved,
  onClose,
  className,
}: ArtifactRightPanelProps) {
  const gt = useGT();
  const [seqState, setSeqState] = useState<{
    readonly id: string | null;
    readonly seq: number | undefined;
  }>({
    id: null,
    seq: undefined,
  });
  const [viewMode, setViewMode] = useState<"preview" | "code" | "split">("preview");
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savingToSpace, setSavingToSpace] = useState(false);
  const [savedArtifactId, setSavedArtifactId] = useState<string | null>(null);
  const [runtimeErrorState, setRuntimeErrorState] = useState<{
    readonly contentKey: string;
    readonly message: string | null;
  }>({ contentKey: "", message: null });
  const [codeDraftState, setCodeDraftState] = useState<{
    readonly contentKey: string;
    readonly value: string | null;
  }>({ contentKey: "", value: null });
  const [savingVersion, setSavingVersion] = useState(false);
  // Bumped by Restart: a new key remounts the sandboxed frame, which is the only clean reset.
  const [frameRun, setFrameRun] = useState(0);
  const [selectionState, setSelectionState] = useState<{
    readonly contentKey: string;
    readonly text: string;
    readonly start: number;
    readonly end: number;
  }>({ contentKey: "", text: "", start: -1, end: -1 });
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const effectiveId = artifactId ?? savedArtifactId;
  const selectedSeq = seqState.id === effectiveId ? seqState.seq : undefined;
  const { detail, loading, error, reload } = useArtifactDetail(effectiveId ?? null, selectedSeq);

  const activeKind: ArtifactKind = detail?.artifact.kind ?? liveDraft?.kind ?? "code";
  const activeTitle = detail?.artifact.title ?? liveDraft?.title ?? gt`Artifact`;
  const activeLanguage = detail?.artifact.language ?? liveDraft?.language ?? null;
  const activeContent = detail?.version.body ?? liveDraft?.content ?? "";
  const isStreaming = !detail && liveDraft?.streaming === true;
  const isUnsavedLive = !effectiveId && Boolean(liveDraft);
  const contentKey = `${effectiveId ?? "live"}:${detail?.version.seq ?? 0}:${activeContent}`;

  const runtimeError =
    runtimeErrorState.contentKey === contentKey ? runtimeErrorState.message : null;
  const codeDraft = codeDraftState.contentKey === contentKey ? codeDraftState.value : null;
  // A generated picture is stored as a PNG file, not as text: there is no source to show or edit.
  const storedImage = activeKind === "image" && detail != null && detail.version.blob !== null;
  const isGame = activeKind === "game";
  const editedCode = codeDraft ?? activeContent;
  const codeDirty = effectiveId !== null && codeDraft !== null && codeDraft !== activeContent;
  // Selection edits make a new version of a saved artifact; the chat's model patches it by id.
  const canEditSelection =
    effectiveId !== null && !isStreaming && (activeKind === "page" || activeKind === "code");
  const selection =
    canEditSelection && selectionState.contentKey === contentKey ? selectionState : NO_SELECTION;

  const readSelection = () => {
    if (!canEditSelection) return;
    const body = bodyRef.current;
    const active = document.activeElement;
    let text = "";
    let start = -1;
    if (active instanceof HTMLTextAreaElement && body?.contains(active)) {
      text = active.value.slice(active.selectionStart, active.selectionEnd);
      start = active.selectionStart;
    } else {
      const picked = window.getSelection();
      if (picked && !picked.isCollapsed && body?.contains(picked.anchorNode)) {
        text = picked.toString();
        // Rendered text is editable in place only where it appears once, verbatim, in the source.
        const first = editedCode.indexOf(text);
        start = first >= 0 && editedCode.indexOf(text, first + 1) < 0 ? first : -1;
      }
    }
    if (text.trim().length === 0 || text.length > MAX_SELECTION_CHARS) {
      text = "";
      start = -1;
    }
    if (text !== selection.text || start !== selection.start)
      setSelectionState({ contentKey, text, start, end: start < 0 ? -1 : start + text.length });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Handles Escape key to leave fullscreen overlay.
  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const KindIcon = ARTIFACT_KIND_ICON[activeKind];

  const handleCopy = () => {
    void navigator.clipboard?.writeText(activeContent).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const handleDownload = () => {
    downloadBlobFile(
      safeDownloadFilename(activeTitle, activeKind, activeLanguage),
      activeContent,
      mimeTypeForArtifact(activeKind, activeLanguage),
    );
  };

  const handleSaveToSpace = async () => {
    if (!liveDraft || savingToSpace) return;
    setSavingToSpace(true);
    try {
      const created = await createArtifact({
        scope,
        kind: liveDraft.kind,
        title: liveDraft.title,
        language: liveDraft.language,
        body: liveDraft.content,
        author: "user",
        thread: threadId,
      });
      setSavedArtifactId(created.artifact.id);
      onSaved?.(created.artifact);
    } finally {
      setSavingToSpace(false);
    }
  };

  const handleSaveNewVersion = async (nextContent: string) => {
    if (!effectiveId || savingVersion) return;
    setSavingVersion(true);
    try {
      const added = await addArtifactVersion({
        id: effectiveId,
        author: "user",
        body: nextContent,
        thread: threadId,
      });
      setSeqState({ id: effectiveId, seq: added.version.seq });
      setCodeDraftState({ contentKey: "", value: null });
      reload();
    } finally {
      setSavingVersion(false);
    }
  };

  const handleFixError = () => {
    if (!runtimeError) return;
    const detailPayload: FixArtifactErrorDetail = {
      artifactId: effectiveId ?? null,
      title: activeTitle,
      error: runtimeError,
      threadId,
    };
    window.dispatchEvent(new CustomEvent(FIX_ARTIFACT_ERROR_EVENT, { detail: detailPayload }));
  };

  return (
    <section
      aria-label={gt`Artifact panel`}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        fullscreen && "fixed inset-0 z-50 h-dvh w-dvw",
        className,
      )}
    >
      {/* Header Toolbar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-card/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-md",
              ARTIFACT_KIND_BADGE_CLASS[activeKind],
            )}
          >
            <KindIcon className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-medium text-foreground">{activeTitle}</h2>
              {isStreaming ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-2xs font-medium text-primary">
                  <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                  {gt`Live`}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Segmented View Switcher */}
          <div
            role="group"
            aria-label={gt`View mode`}
            className={cn(
              "inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5",
              storedImage && "hidden",
            )}
          >
            <button
              type="button"
              onClick={() => setViewMode("preview")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                viewMode === "preview"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <EyeIcon className="size-3.5" />
              {gt`Preview`}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("code")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                viewMode === "code"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Code2Icon className="size-3.5" />
              {gt`Code`}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("split")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                viewMode === "split"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Columns2Icon className="size-3.5" />
              {gt`Split`}
            </button>
          </div>

          {/* Version selector */}
          {detail && detail.versions.length > 0 ? (
            <select
              aria-label={gt`Artifact version`}
              value={String(detail.version.seq)}
              onChange={(event) => {
                const next = Number.parseInt(event.target.value, 10);
                if (Number.isFinite(next)) setSeqState({ id: effectiveId, seq: next });
              }}
              className="h-7 rounded-md border border-border/70 bg-background px-2 font-mono text-xs text-foreground outline-none focus:border-ring"
            >
              {[...detail.versions].reverse().map((v) => (
                <option key={v.seq} value={String(v.seq)}>
                  {`v${v.seq}`}
                </option>
              ))}
            </select>
          ) : null}

          {isUnsavedLive ? (
            <Button
              size="xs"
              variant="default"
              disabled={savingToSpace || isStreaming}
              onClick={() => void handleSaveToSpace()}
            >
              <BookmarkPlusIcon />
              {savingToSpace ? gt`Saving…` : gt`Save to Space`}
            </Button>
          ) : null}

          {storedImage ? null : (
            <>
              <Button size="icon-xs" variant="ghost" aria-label={gt`Copy`} onClick={handleCopy}>
                {copied ? <CheckIcon /> : <CopyIcon />}
              </Button>
              <Menu>
                <MenuTrigger
                  render={<Button size="icon-xs" variant="ghost" aria-label={gt`Export`} />}
                >
                  <DownloadIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={handleDownload}>{gt`Download source`}</MenuItem>
                  <MenuItem onClick={() => exportArtifactHtml(activeTitle, editedCode, activeKind)}>
                    {gt`Web page (.html)`}
                  </MenuItem>
                  {activeKind === "page" || activeKind === "slides" ? (
                    <MenuItem onClick={() => exportArtifactMarkdown(activeTitle, editedCode)}>
                      {gt`Markdown (.md)`}
                    </MenuItem>
                  ) : null}
                  {activeKind === "sheet" ? (
                    <MenuItem onClick={() => exportArtifactCsv(activeTitle, editedCode)}>
                      {gt`Spreadsheet (.csv)`}
                    </MenuItem>
                  ) : null}
                  {activeKind === "image" ? (
                    <MenuItem onClick={() => exportArtifactSvg(activeTitle, editedCode)}>
                      {gt`Vector image (.svg)`}
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    onClick={() => exportArtifactPrintableHtml(activeTitle, editedCode, activeKind)}
                  >
                    {gt`Printable page for PDF`}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={fullscreen ? gt`Exit fullscreen` : gt`Fullscreen`}
            onClick={() => setFullscreen((open) => !open)}
          >
            {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
          {onClose ? (
            <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={onClose}>
              <XIcon />
            </Button>
          ) : null}
        </div>
      </header>

      {isGame && (detail || liveDraft) ? (
        <GameStudioBar
          title={activeTitle}
          onRestart={() => {
            setRuntimeErrorState({ contentKey, message: null });
            setFrameRun((run) => run + 1);
          }}
          onToggleFullscreen={() => setFullscreen((open) => !open)}
          isFullscreen={fullscreen}
          errorCount={runtimeError ? 1 : 0}
          onFixErrors={threadId === null ? undefined : handleFixError}
        />
      ) : null}

      <CanvasSelectionEdit
        artifactId={effectiveId}
        artifactTitle={activeTitle}
        artifactKind={activeKind}
        currentSeq={detail?.version.seq ?? null}
        threadId={threadId}
        fullText={editedCode}
        selectedText={selection.text}
        selectionStart={selection.start}
        selectionEnd={selection.end}
        onApplied={({ seq }) => {
          setSeqState({ id: effectiveId, seq });
          setCodeDraftState({ contentKey: "", value: null });
          setSelectionState({ contentKey: "", ...NO_SELECTION });
          reload();
        }}
        onDiscard={() => setSelectionState({ contentKey: "", ...NO_SELECTION })}
      />

      {/* Runtime Error Banner */}
      {runtimeError ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangleIcon className="size-4 shrink-0" />
            <span className="truncate font-mono">{runtimeError}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isGame ? null : (
              <Button size="xs" variant="destructive-outline" onClick={handleFixError}>
                <WrenchIcon />
                {gt`Fix this`}
              </Button>
            )}
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              aria-label={gt`Dismiss error`}
              onClick={() => setRuntimeErrorState({ contentKey, message: null })}
            >
              <XIcon />
            </Button>
          </div>
        </div>
      ) : null}

      {/* Body */}
      <div
        ref={bodyRef}
        onMouseUp={readSelection}
        onKeyUp={readSelection}
        className="flex min-h-0 flex-1 overflow-hidden"
      >
        {loading && !detail && !liveDraft ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" />
            {gt`Loading artifact…`}
          </div>
        ) : error && !liveDraft ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-sm text-destructive">{error}</p>
            <Button size="xs" variant="outline" onClick={reload}>
              {gt`Retry`}
            </Button>
          </div>
        ) : !detail && !liveDraft ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
            {gt`Select an artifact to preview.`}
          </div>
        ) : storedImage && effectiveId !== null ? (
          <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-6">
            <LocalChatImage
              artifactId={effectiveId}
              alt={activeTitle}
              download
              className="max-h-full items-center"
              imageClassName="max-h-[70vh] shadow-md"
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            {viewMode === "preview" || viewMode === "split" ? (
              <ArtifactSandboxFrame
                key={frameRun}
                kind={activeKind}
                title={activeTitle}
                content={editedCode}
                language={activeLanguage}
                streaming={isStreaming}
                editable={Boolean(effectiveId) && viewMode === "preview"}
                onSaveContent={effectiveId ? handleSaveNewVersion : undefined}
                onRuntimeError={(msg) => setRuntimeErrorState({ contentKey, message: msg })}
                className={cn(viewMode === "split" && "w-1/2 border-r border-border/70")}
              />
            ) : null}

            {viewMode === "code" || viewMode === "split" ? (
              <div
                className={cn(
                  "flex min-h-0 flex-1 flex-col bg-background",
                  viewMode === "split" && "w-1/2",
                )}
              >
                {codeDirty ? (
                  <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3 py-1.5 text-xs">
                    <span className="text-muted-foreground">{gt`Unsaved edits`}</span>
                    <Button
                      size="xs"
                      disabled={savingVersion}
                      onClick={() => void handleSaveNewVersion(editedCode)}
                    >
                      <SaveIcon />
                      {savingVersion ? gt`Saving…` : gt`Save version`}
                    </Button>
                  </div>
                ) : null}
                <textarea
                  aria-label={gt`Artifact source code`}
                  value={editedCode}
                  readOnly={!effectiveId || isStreaming}
                  onChange={(event) => setCodeDraftState({ contentKey, value: event.target.value })}
                  spellCheck={false}
                  className="min-h-0 flex-1 resize-none bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none"
                />
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
