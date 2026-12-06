import { useGT } from "gt-react";
import {
  CheckIcon,
  Columns2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PencilLineIcon,
  RefreshCwIcon,
  Rows2Icon,
  SendHorizontalIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { addArtifactVersion } from "./api";
import type { ArtifactKind } from "./artifactFence";

export const EDIT_ARTIFACT_SELECTION_EVENT = "localchat:edit-artifact-selection";

export interface EditArtifactSelectionDetail {
  readonly title: string;
  readonly selection: string;
  readonly instruction: string;
  readonly threadId: string;
}

export type LineDiffKind = "unchanged" | "added" | "removed";

export interface LineDiffEntry {
  readonly kind: LineDiffKind;
  readonly text: string;
  readonly originalLine: number | null;
  readonly updatedLine: number | null;
}

export interface LineDiffResult {
  readonly lines: ReadonlyArray<LineDiffEntry>;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly unchangedCount: number;
  readonly hasChanges: boolean;
}

export type CanvasQuickEditAction = "rewrite" | "shorter" | "expand" | "fix";

export interface CanvasSelectionEditRequest {
  readonly action: CanvasQuickEditAction | "custom";
  readonly instruction: string;
  readonly selectedText: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly artifactId: string | null;
  readonly artifactTitle: string;
  readonly artifactKind?: ArtifactKind | undefined;
  readonly threadId?: string | null | undefined;
}

export interface CanvasSelectionEditProps {
  readonly artifactId: string | null;
  readonly artifactTitle: string;
  readonly artifactKind?: ArtifactKind | undefined;
  readonly currentSeq?: number | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly fullText: string;
  readonly selectedText: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  /** Proposed replacement text (e.g., returned by the model) to review in Inline Diff & Apply mode. */
  readonly proposedReplacement?: string | null | undefined;
  /**
   * Called when the user clicks a quick action or submits "Ask AI…".
   * If it resolves to a string, the component automatically enters Inline Diff & Apply mode.
   */
  readonly onRequestEdit?:
    | ((
        request: CanvasSelectionEditRequest,
      ) => void | string | null | Promise<string | null | void>)
    | undefined;
  /** Called after `addArtifactVersion` succeeds with the saved version sequence and full updated body. */
  readonly onApplied?:
    | ((result: { readonly body: string; readonly seq: number }) => void)
    | undefined;
  /** Called when the user discards the proposed diff or clears the selection bar. */
  readonly onDiscard?: (() => void) | undefined;
  /** Visual layout mode: pinned toolbar strip or elevated floating card. Defaults to `"pinned"`. */
  readonly placement?: "pinned" | "floating" | undefined;
  readonly className?: string | undefined;
}

const MAX_LCS_CELLS = 250_000;

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/**
 * Computes a clean line-level diff between `original` and `updated` using
 * common prefix/suffix trimming and an LCS DP table for the differing middle span.
 */
export function computeLineDiff(original: string, updated: string): LineDiffResult {
  const origLines = splitLines(original);
  const updLines = splitLines(updated);

  let prefixLen = 0;
  const maxPrefix = Math.min(origLines.length, updLines.length);
  while (prefixLen < maxPrefix && origLines[prefixLen] === updLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  const maxSuffix = Math.min(origLines.length - prefixLen, updLines.length - prefixLen);
  while (
    suffixLen < maxSuffix &&
    origLines[origLines.length - 1 - suffixLen] === updLines[updLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const lines: LineDiffEntry[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;

  // Leading unchanged lines.
  for (let i = 0; i < prefixLen; i++) {
    lines.push({
      kind: "unchanged",
      text: origLines[i]!,
      originalLine: i + 1,
      updatedLine: i + 1,
    });
    unchangedCount += 1;
  }

  const midOrig = origLines.slice(prefixLen, origLines.length - suffixLen);
  const midUpd = updLines.slice(prefixLen, updLines.length - suffixLen);
  const m = midOrig.length;
  const n = midUpd.length;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j++) {
      lines.push({
        kind: "added",
        text: midUpd[j]!,
        originalLine: null,
        updatedLine: prefixLen + j + 1,
      });
      addedCount += 1;
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i++) {
      lines.push({
        kind: "removed",
        text: midOrig[i]!,
        originalLine: prefixLen + i + 1,
        updatedLine: null,
      });
      removedCount += 1;
    }
  } else if (m > 0 && n > 0) {
    if (m * n <= MAX_LCS_CELLS) {
      // Bottom-up LCS table over the trimmed middle slice.
      const cols = n + 1;
      const dp = new Int32Array((m + 1) * cols);
      for (let i = m - 1; i >= 0; i--) {
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        const left = midOrig[i];
        for (let j = n - 1; j >= 0; j--) {
          if (left === midUpd[j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
          } else {
            const down = dp[nextRowOffset + j]!;
            const right = dp[rowOffset + j + 1]!;
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (midOrig[i] === midUpd[j]) {
          lines.push({
            kind: "unchanged",
            text: midOrig[i]!,
            originalLine: prefixLen + i + 1,
            updatedLine: prefixLen + j + 1,
          });
          unchangedCount += 1;
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
          lines.push({
            kind: "removed",
            text: midOrig[i]!,
            originalLine: prefixLen + i + 1,
            updatedLine: null,
          });
          removedCount += 1;
          i += 1;
        } else {
          lines.push({
            kind: "added",
            text: midUpd[j]!,
            originalLine: null,
            updatedLine: prefixLen + j + 1,
          });
          addedCount += 1;
          j += 1;
        }
      }
      while (i < m) {
        lines.push({
          kind: "removed",
          text: midOrig[i]!,
          originalLine: prefixLen + i + 1,
          updatedLine: null,
        });
        removedCount += 1;
        i += 1;
      }
      while (j < n) {
        lines.push({
          kind: "added",
          text: midUpd[j]!,
          originalLine: null,
          updatedLine: prefixLen + j + 1,
        });
        addedCount += 1;
        j += 1;
      }
    } else {
      // Safe fallback for very large middle spans to keep UI responsive.
      for (let i = 0; i < m; i++) {
        lines.push({
          kind: "removed",
          text: midOrig[i]!,
          originalLine: prefixLen + i + 1,
          updatedLine: null,
        });
        removedCount += 1;
      }
      for (let j = 0; j < n; j++) {
        lines.push({
          kind: "added",
          text: midUpd[j]!,
          originalLine: null,
          updatedLine: prefixLen + j + 1,
        });
        addedCount += 1;
      }
    }
  }

  // Trailing unchanged lines.
  const origSuffixStart = origLines.length - suffixLen;
  const updSuffixStart = updLines.length - suffixLen;
  for (let k = 0; k < suffixLen; k++) {
    lines.push({
      kind: "unchanged",
      text: origLines[origSuffixStart + k]!,
      originalLine: origSuffixStart + k + 1,
      updatedLine: updSuffixStart + k + 1,
    });
    unchangedCount += 1;
  }

  return {
    lines,
    addedCount,
    removedCount,
    unchangedCount,
    hasChanges: addedCount > 0 || removedCount > 0,
  };
}

function clampOffset(offset: number, length: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(length, Math.trunc(offset)));
}

/**
 * Replaces the substring in `fullText` between `startOffset` and `endOffset` with `replacement`,
 * clamping out-of-range offsets and normalizing inverted ranges safely.
 */
export function applySelectionReplacement(
  fullText: string,
  startOffset: number,
  endOffset: number,
  replacement: string,
): string {
  const safeStart = clampOffset(startOffset, fullText.length);
  const safeEnd = clampOffset(endOffset, fullText.length);
  const from = Math.min(safeStart, safeEnd);
  const to = Math.max(safeStart, safeEnd);
  return fullText.slice(0, from) + replacement + fullText.slice(to);
}

interface SideBySideRow {
  readonly left: LineDiffEntry | null;
  readonly right: LineDiffEntry | null;
}

function buildSideBySideRows(entries: ReadonlyArray<LineDiffEntry>): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let i = 0;
  while (i < entries.length) {
    const entry = entries[i]!;
    if (entry.kind === "unchanged") {
      rows.push({ left: entry, right: entry });
      i += 1;
      continue;
    }
    const removed: LineDiffEntry[] = [];
    const added: LineDiffEntry[] = [];
    while (i < entries.length && entries[i]!.kind !== "unchanged") {
      if (entries[i]!.kind === "removed") removed.push(entries[i]!);
      else added.push(entries[i]!);
      i += 1;
    }
    const count = Math.max(removed.length, added.length);
    for (let k = 0; k < count; k++) {
      rows.push({ left: removed[k] ?? null, right: added[k] ?? null });
    }
  }
  return rows;
}

const QUICK_ACTION_PROMPTS: Readonly<Record<CanvasQuickEditAction, string>> = {
  rewrite: "Rewrite the selected passage for clarity and flow while preserving its meaning.",
  shorter: "Make the selected passage more concise without losing key information.",
  expand: "Expand the selected passage with clearer detail and supporting context.",
  fix: "Fix grammar, spelling, or code syntax and logic issues in the selected passage.",
};

export function CanvasSelectionEdit({
  artifactId,
  artifactTitle,
  artifactKind,
  currentSeq = null,
  threadId = null,
  fullText,
  selectedText,
  selectionStart,
  selectionEnd,
  proposedReplacement = null,
  onRequestEdit,
  onApplied,
  onDiscard,
  placement = "pinned",
  className,
}: CanvasSelectionEditProps) {
  const gt = useGT();
  const [customInstruction, setCustomInstruction] = useState("");
  const [requestingAction, setRequestingAction] = useState<CanvasQuickEditAction | "custom" | null>(
    null,
  );
  const [localProposalState, setLocalProposalState] = useState<{
    readonly selectionKey: string;
    readonly text: string | null;
  }>({ selectionKey: "", text: null });
  const [editingDraft, setEditingDraft] = useState(false);
  const [diffLayout, setDiffLayout] = useState<"unified" | "split">("unified");
  const [applying, setApplying] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectionKey = `${artifactId ?? "live"}:${currentSeq ?? 0}:${selectionStart}:${selectionEnd}:${selectedText}`;
  const localProposal =
    localProposalState.selectionKey === selectionKey ? localProposalState.text : null;
  const activeProposal = localProposal ?? proposedReplacement;

  const diff = activeProposal !== null ? computeLineDiff(selectedText, activeProposal) : null;
  const splitRows = diff ? buildSideBySideRows(diff.lines) : [];

  // The chat's model edits the artifact by id; a Space artifact has no chat to ask.
  const canAskAi = onRequestEdit !== undefined || threadId !== null;
  // A selection made in the rendered preview may not be found verbatim in the source.
  const canEditByHand = selectionStart >= 0;

  if ((selectedText.length === 0 && activeProposal === null) || (!canAskAi && !canEditByHand)) {
    return null;
  }

  const quickActions: ReadonlyArray<{
    readonly id: CanvasQuickEditAction;
    readonly label: string;
    readonly icon: typeof RefreshCwIcon;
  }> = [
    { id: "rewrite", label: gt`Rewrite`, icon: RefreshCwIcon },
    { id: "shorter", label: gt`Shorter`, icon: Minimize2Icon },
    { id: "expand", label: gt`Expand`, icon: Maximize2Icon },
    { id: "fix", label: gt`Fix`, icon: WrenchIcon },
  ];

  const triggerEditRequest = async (
    action: CanvasQuickEditAction | "custom",
    instruction: string,
  ) => {
    const trimmed = instruction.trim();
    if (!trimmed || requestingAction !== null) return;
    setErrorMessage(null);

    if (onRequestEdit) {
      setRequestingAction(action);
      try {
        const result = await onRequestEdit({
          action,
          instruction: trimmed,
          selectedText,
          selectionStart,
          selectionEnd,
          artifactId,
          artifactTitle,
          artifactKind,
          threadId,
        });
        if (typeof result === "string") {
          setLocalProposalState({ selectionKey, text: result });
          setEditingDraft(false);
        }
        if (action === "custom") setCustomInstruction("");
      } catch (error) {
        setErrorMessage(
          error instanceof Error && error.message
            ? error.message
            : gt`Could not generate edit for this selection.`,
        );
      } finally {
        setRequestingAction(null);
      }
      return;
    }

    if (threadId !== null) {
      const detail: EditArtifactSelectionDetail = {
        title: artifactTitle,
        selection: selectedText,
        instruction: trimmed,
        threadId,
      };
      window.dispatchEvent(new CustomEvent(EDIT_ARTIFACT_SELECTION_EVENT, { detail }));
      if (action === "custom") setCustomInstruction("");
      onDiscard?.();
    }
  };

  const handleCustomSubmit = (event: FormEvent) => {
    event.preventDefault();
    void triggerEditRequest("custom", customInstruction);
  };

  const handleApplyEdit = async () => {
    if (activeProposal === null || applying) return;
    setErrorMessage(null);
    const nextBody = applySelectionReplacement(
      fullText,
      selectionStart,
      selectionEnd,
      activeProposal,
    );

    if (!artifactId) {
      onApplied?.({ body: nextBody, seq: (currentSeq ?? 0) + 1 });
      setLocalProposalState({ selectionKey: "", text: null });
      setEditingDraft(false);
      return;
    }

    setApplying(true);
    try {
      const added = await addArtifactVersion({
        id: artifactId,
        author: "selection",
        parent: currentSeq ?? null,
        body: nextBody,
        thread: threadId ?? null,
      });
      setLocalProposalState({ selectionKey: "", text: null });
      setEditingDraft(false);
      onApplied?.({ body: nextBody, seq: added.version.seq });
    } catch (error) {
      setErrorMessage(
        error instanceof Error && error.message
          ? error.message
          : gt`Could not save the edited version.`,
      );
    } finally {
      setApplying(false);
    }
  };

  const handleDiscard = () => {
    setLocalProposalState({ selectionKey: "", text: null });
    setEditingDraft(false);
    setErrorMessage(null);
    onDiscard?.();
  };

  const containerClass =
    placement === "floating"
      ? "rounded-xl border border-primary/30 bg-card/95 shadow-lg backdrop-blur-md"
      : "border-b border-primary/25 bg-primary/5";

  return (
    <div
      role="region"
      aria-label={gt`Selection edit`}
      className={cn("shrink-0 text-xs text-foreground", containerClass, className)}
    >
      {/* Selection Quick Actions + Custom Instruction Bar */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 pr-1">
          <PencilLineIcon className="size-3.5 shrink-0 text-primary" />
          <span className="max-w-44 truncate text-muted-foreground">
            {gt`Selected:`}{" "}
            <span className="font-medium text-foreground">
              {selectedText.replace(/\s+/g, " ").slice(0, 80)}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {(canAskAi ? quickActions : []).map((action) => {
            const Icon = action.icon;
            const busy = requestingAction === action.id;
            return (
              <Button
                key={action.id}
                type="button"
                size="xs"
                variant="outline"
                disabled={requestingAction !== null || applying}
                onClick={() => void triggerEditRequest(action.id, QUICK_ACTION_PROMPTS[action.id])}
              >
                {busy ? <Spinner size="xs" /> : <Icon className="size-3" />}
                {action.label}
              </Button>
            );
          })}

          {activeProposal === null && canEditByHand ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={requestingAction !== null || applying}
              onClick={() => {
                setLocalProposalState({ selectionKey, text: selectedText });
                setEditingDraft(true);
              }}
            >
              <PencilLineIcon className="size-3" />
              {gt`Edit by hand`}
            </Button>
          ) : null}
        </div>

        <form
          onSubmit={handleCustomSubmit}
          className={cn("flex min-w-44 flex-1 items-center gap-1", !canAskAi && "hidden")}
        >
          <input
            type="text"
            value={customInstruction}
            disabled={requestingAction !== null || applying}
            onChange={(event) => setCustomInstruction(event.target.value)}
            placeholder={gt`Ask AI…`}
            aria-label={gt`Custom edit instruction`}
            className="h-7 min-w-0 flex-1 rounded-md border border-border/80 bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
          />
          <Button
            type="submit"
            size="icon-xs"
            disabled={
              requestingAction !== null || applying || customInstruction.trim().length === 0
            }
            aria-label={gt`Send edit instruction`}
          >
            {requestingAction === "custom" ? <Spinner size="xs" /> : <SendHorizontalIcon />}
          </Button>
        </form>

        {activeProposal === null && onDiscard ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Dismiss selection`}
            onClick={handleDiscard}
          >
            <XIcon />
          </Button>
        ) : null}
      </div>

      {/* Error Notice */}
      {errorMessage ? (
        <div
          role="alert"
          className="border-t border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Inline Diff & Apply Review Panel */}
      {activeProposal !== null && diff !== null ? (
        <div className="border-t border-border/70 bg-background/90">
          {/* Diff Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5">
            <div className="flex items-center gap-2">
              <span className="font-medium text-foreground">{gt`Proposed edit`}</span>
              <span className="font-mono text-2xs text-diff-addition-foreground">
                {`+${diff.addedCount}`}
              </span>
              <span className="font-mono text-2xs text-diff-deletion-foreground">
                {`-${diff.removedCount}`}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant={editingDraft ? "secondary" : "ghost"}
                onClick={() => setEditingDraft((open) => !open)}
              >
                <PencilLineIcon className="size-3" />
                {editingDraft ? gt`Hide editor` : gt`Tweak`}
              </Button>

              <div
                role="group"
                aria-label={gt`Diff layout`}
                className="inline-flex rounded-md border border-border/70 bg-background p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setDiffLayout("unified")}
                  aria-label={gt`Unified diff`}
                  aria-pressed={diffLayout === "unified"}
                  className={cn(
                    "inline-flex items-center rounded px-1.5 py-0.5 text-2xs transition-colors",
                    diffLayout === "unified"
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Rows2Icon className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setDiffLayout("split")}
                  aria-label={gt`Side-by-side diff`}
                  aria-pressed={diffLayout === "split"}
                  className={cn(
                    "inline-flex items-center rounded px-1.5 py-0.5 text-2xs transition-colors",
                    diffLayout === "split"
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Columns2Icon className="size-3" />
                </button>
              </div>

              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={applying}
                onClick={handleDiscard}
              >
                <XIcon className="size-3" />
                {gt`Discard`}
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={applying || !diff.hasChanges}
                onClick={() => void handleApplyEdit()}
              >
                {applying ? <Spinner size="xs" /> : <CheckIcon className="size-3" />}
                {applying ? gt`Applying…` : gt`Apply edit`}
              </Button>
            </div>
          </div>

          {/* Optional Direct Edit Textarea */}
          {editingDraft ? (
            <div className="border-b border-border/60 p-2.5">
              <textarea
                aria-label={gt`Replacement text`}
                value={activeProposal}
                onChange={(event) =>
                  setLocalProposalState({ selectionKey, text: event.target.value })
                }
                rows={Math.min(8, Math.max(3, activeProposal.split("\n").length + 1))}
                spellCheck={artifactKind !== "code"}
                className="w-full resize-y rounded-md border border-border bg-background p-2 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-ring"
              />
            </div>
          ) : null}

          {/* Unified or Side-by-Side Diff View */}
          <div className="max-h-60 overflow-auto font-mono text-xs leading-relaxed">
            {diff.lines.length === 0 ? (
              <div className="px-3 py-4 text-center text-muted-foreground">{gt`No changes`}</div>
            ) : diffLayout === "unified" ? (
              <div className="divide-y divide-border/20">
                {diff.lines.map((line) => (
                  <div
                    key={`${line.kind}:${line.originalLine ?? "x"}:${line.updatedLine ?? "x"}`}
                    className={cn(
                      "flex items-start gap-2 px-2.5 py-0.5 whitespace-pre-wrap break-words",
                      line.kind === "added" && "bg-diff-addition/12 text-diff-addition-foreground",
                      line.kind === "removed" &&
                        "bg-diff-deletion/12 text-diff-deletion-foreground",
                      line.kind === "unchanged" && "text-muted-foreground",
                    )}
                  >
                    <span className="w-7 shrink-0 select-none text-right text-2xs opacity-60">
                      {line.originalLine ?? ""}
                    </span>
                    <span className="w-7 shrink-0 select-none text-right text-2xs opacity-60">
                      {line.updatedLine ?? ""}
                    </span>
                    <span className="w-3 shrink-0 select-none font-semibold">
                      {line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}
                    </span>
                    <span className="min-w-0 flex-1">{line.text || " "}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 divide-x divide-border/60">
                <div className="divide-y divide-border/20">
                  {splitRows.map((row) => (
                    <div
                      key={`l:${row.left?.originalLine ?? "x"}:${row.right?.updatedLine ?? "x"}`}
                      className={cn(
                        "flex min-h-[1.375rem] items-start gap-2 px-2 py-0.5 whitespace-pre-wrap break-words",
                        row.left?.kind === "removed" &&
                          "bg-diff-deletion/12 text-diff-deletion-foreground",
                        row.left?.kind === "unchanged" && "text-muted-foreground",
                        row.left === null && "bg-muted/20",
                      )}
                    >
                      <span className="w-6 shrink-0 select-none text-right text-2xs opacity-60">
                        {row.left?.originalLine ?? ""}
                      </span>
                      <span className="min-w-0 flex-1">{row.left?.text ?? " "}</span>
                    </div>
                  ))}
                </div>
                <div className="divide-y divide-border/20">
                  {splitRows.map((row) => (
                    <div
                      key={`r:${row.left?.originalLine ?? "x"}:${row.right?.updatedLine ?? "x"}`}
                      className={cn(
                        "flex min-h-[1.375rem] items-start gap-2 px-2 py-0.5 whitespace-pre-wrap break-words",
                        row.right?.kind === "added" &&
                          "bg-diff-addition/12 text-diff-addition-foreground",
                        row.right?.kind === "unchanged" && "text-muted-foreground",
                        row.right === null && "bg-muted/20",
                      )}
                    >
                      <span className="w-6 shrink-0 select-none text-right text-2xs opacity-60">
                        {row.right?.updatedLine ?? ""}
                      </span>
                      <span className="min-w-0 flex-1">{row.right?.text ?? " "}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
