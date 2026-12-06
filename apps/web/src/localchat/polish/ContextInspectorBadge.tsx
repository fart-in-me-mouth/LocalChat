import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BookmarkIcon,
  BrainIcon,
  ChevronRightIcon,
  FileTextIcon,
  LayersIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import { SourcePreviewDialog } from "~/localchat/sources/SourcePreviewDialog";

import { useThreadContextUsage, type ContextUsageItem, type RunContextUsage } from "./api";

export interface ContextInspectorBadgeProps {
  readonly threadId: string | null | undefined;
  readonly runId: string | null | undefined;
  /** Optionally pass preloaded usage for this run to skip lookup. */
  readonly usage?: RunContextUsage | null | undefined;
  readonly className?: string;
}

/**
 * Subtle muted pill displayed under completed assistant replies when memories, source passages,
 * or past messages were injected for that run. Clicking opens a crisp popover listing each item.
 */
export function ContextInspectorBadge({
  threadId,
  runId,
  usage: preloadedUsage,
  className,
}: ContextInspectorBadgeProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { byRunId } = useThreadContextUsage(preloadedUsage === undefined ? threadId : null, {
    expectedRunId: runId,
  });

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<{
    readonly fileId: string;
    readonly title: string;
  } | null>(null);

  const usage = preloadedUsage ?? (runId ? byRunId.get(runId) : undefined);
  if (!usage) return null;

  const totalCount = usage.memoriesCount + usage.sourcesCount + usage.pastMessagesCount;
  if (totalCount === 0 || usage.items.length === 0) return null;

  const summaryParts: string[] = [];
  if (usage.memoriesCount > 0) {
    summaryParts.push(
      usage.memoriesCount === 1 ? gt`1 memory` : gt`${usage.memoriesCount} memories`,
    );
  }
  if (usage.sourcesCount > 0) {
    summaryParts.push(usage.sourcesCount === 1 ? gt`1 source` : gt`${usage.sourcesCount} sources`);
  }
  if (usage.pastMessagesCount > 0) {
    summaryParts.push(
      usage.pastMessagesCount === 1 ? gt`1 past chat` : gt`${usage.pastMessagesCount} past chats`,
    );
  }

  const summaryLabel = gt`Used ${summaryParts.join(" · ")}`;

  const kindLabel = (kind: string): string => {
    if (kind === "memory") return gt`Memory`;
    if (kind === "source file" || kind === "source_file") return gt`Source`;
    if (kind === "source") return gt`Saved note`;
    if (kind === "past message") return gt`Past chat`;
    return gt`Context`;
  };

  const renderIcon = (kind: string) => {
    if (kind === "memory") {
      return <BrainIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
    }
    if (kind === "source file" || kind === "source_file") {
      return <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
    }
    if (kind === "source") {
      return <BookmarkIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
    }
    return <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  };

  const isInteractive = (item: ContextUsageItem): boolean =>
    !item.removed &&
    (item.kind === "source file" || item.kind === "source_file" || item.kind === "memory");

  const handleItemClick = (item: ContextUsageItem) => {
    if (item.removed) return;
    if (item.kind === "source file" || item.kind === "source_file") {
      setPopoverOpen(false);
      setPreviewTarget({ fileId: item.id, title: item.label });
      return;
    }
    if (item.kind === "memory") {
      setPopoverOpen(false);
      void navigate({ to: "/settings/personalization" });
    }
  };

  return (
    <>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={summaryLabel}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:border-border hover:bg-muted/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                className,
              )}
            />
          }
        >
          <LayersIcon aria-hidden className="size-3 shrink-0 opacity-75" />
          <span>{summaryLabel}</span>
        </PopoverTrigger>

        <PopoverPopup align="start" side="top" width="md" padding="compact">
          <div className="space-y-2.5 py-1">
            <div className="flex items-center justify-between gap-2">
              <PopoverTitle>{gt`Context used for this reply`}</PopoverTitle>
              <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                {usage.items.length}
              </span>
            </div>

            <ul className="max-h-64 space-y-1 overflow-y-auto pr-0.5">
              {usage.items.map((item) => {
                const clickable = isInteractive(item);
                const content = (
                  <>
                    <span className="mt-0.5 shrink-0">{renderIcon(item.kind)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="secondary" size="sm">
                          {kindLabel(item.kind)}
                        </Badge>
                        {item.removed ? (
                          <span className="text-3xs text-muted-foreground italic">
                            {gt`Removed`}
                          </span>
                        ) : null}
                      </div>
                      <p
                        className={cn(
                          "mt-0.5 line-clamp-2 text-xs leading-snug",
                          item.removed ? "text-muted-foreground italic" : "text-foreground",
                        )}
                      >
                        {item.label}
                      </p>
                    </div>
                    {clickable ? (
                      <ChevronRightIcon
                        aria-hidden
                        className="mt-1 size-3.5 shrink-0 text-muted-foreground/70"
                      />
                    ) : null}
                  </>
                );

                return (
                  <li key={`${item.kind}:${item.id}`}>
                    {clickable ? (
                      <button
                        type="button"
                        onClick={() => handleItemClick(item)}
                        className="flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="flex items-start gap-2 rounded-md px-2 py-1.5">{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </PopoverPopup>
      </Popover>

      <SourcePreviewDialog
        open={previewTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewTarget(null);
        }}
        fileId={previewTarget?.fileId ?? null}
        fallbackTitle={previewTarget?.title}
      />
    </>
  );
}
