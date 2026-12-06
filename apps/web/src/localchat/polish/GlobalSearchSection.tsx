import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BrainIcon, EyeIcon, FileTextIcon, LayoutGridIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { SourcePreviewDialog } from "~/localchat/sources/SourcePreviewDialog";

import {
  useGlobalLocalChatSearch,
  type GlobalSearchArtifactHit,
  type GlobalSearchChatHit,
  type GlobalSearchResults,
  type GlobalSearchSourceHit,
} from "./api";

export interface GlobalSearchSectionProps {
  readonly query: string;
  /** Optional pre-fetched results; when omitted, fetches automatically via `useGlobalLocalChatSearch`. */
  readonly results?: GlobalSearchResults | undefined;
  /** Optional project scope to include isolated-project items when searching inside a project. */
  readonly scope?: string | undefined;
  /** Max items per category (default 5). */
  readonly limit?: number | undefined;
  /** Include matching chats group (default false, since CommandPalette renders its own chats). */
  readonly includeChats?: boolean | undefined;
  /** Called after an item navigates or triggers selection (e.g., to close CommandPalette). */
  readonly onSelect?: (() => void) | undefined;
  /** Optional override when a source hit is clicked (e.g., to open a host-level SourcePreviewDialog). */
  readonly onSelectSource?: ((hit: GlobalSearchSourceHit) => void) | undefined;
  /** Optional override when a chat hit is clicked. */
  readonly onSelectChat?: ((hit: GlobalSearchChatHit) => void) | undefined;
  readonly className?: string;
}

const isProjectFolderScope = (scope: string): boolean =>
  scope.length > 0 && !scope.startsWith("thread:");

/**
 * Clean unified LocalChat results renderer (`Sources`, `Space`, `Memories`, plus optional `Chats`)
 * designed to plug directly into `CommandPalette.tsx`.
 */
export function GlobalSearchSection({
  query,
  results: preloadedResults,
  scope,
  limit = 5,
  includeChats = false,
  onSelect,
  onSelectSource,
  onSelectChat,
  className,
}: GlobalSearchSectionProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const trimmed = query.trim();

  const search = useGlobalLocalChatSearch(trimmed, {
    limit,
    scope,
    enabled: preloadedResults === undefined && trimmed.length > 0,
  });

  const [previewTarget, setPreviewTarget] = useState<{
    readonly fileId: string;
    readonly fileName: string;
    readonly page?: number | undefined;
    readonly seq?: number | undefined;
  } | null>(null);

  const results = preloadedResults ?? search.results;
  const loading = preloadedResults === undefined ? search.loading : false;

  const chats = includeChats ? results.chats : [];
  const { sources, artifacts, memories } = results;
  const hasVisibleHits =
    chats.length > 0 || sources.length > 0 || artifacts.length > 0 || memories.length > 0;

  if (trimmed.length === 0 || (!loading && !hasVisibleHits)) {
    return null;
  }

  const artifactKindLabel = (kind: string): string => {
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
      default:
        return gt`Code`;
    }
  };

  const handleSourceClick = (hit: GlobalSearchSourceHit) => {
    if (onSelectSource) {
      onSelectSource(hit);
      return;
    }
    if (isProjectFolderScope(hit.scope)) {
      void navigate({
        to: "/project/$folderId",
        params: { folderId: hit.scope },
      });
      onSelect?.();
      return;
    }
    setPreviewTarget({
      fileId: hit.fileId,
      fileName: hit.fileName,
      page: hit.page ?? undefined,
      seq: hit.seq,
    });
  };

  const handleArtifactClick = (_hit: GlobalSearchArtifactHit) => {
    void navigate({ to: "/space" });
    onSelect?.();
  };

  const handleMemoryClick = () => {
    void navigate({ to: "/settings/personalization" });
    onSelect?.();
  };

  return (
    <>
      <div
        data-slot="localchat-global-search"
        className={cn("space-y-2 border-t border-border/60 px-2 py-2", className)}
      >
        {loading && !hasVisibleHits ? (
          <div className="flex items-center gap-2 px-2 py-1.5 text-muted-foreground text-xs">
            <Spinner className="size-3.5" />
            <span>{gt`Searching sources, Space, and memories…`}</span>
          </div>
        ) : null}

        {chats.length > 0 ? (
          <section aria-label={gt`Chats`} className="space-y-0.5">
            <div className="px-2 py-1 font-medium text-muted-foreground text-xs">{gt`Chats`}</div>
            {chats.map((hit) => (
              <button
                key={hit.id}
                type="button"
                onClick={() => {
                  onSelectChat?.(hit);
                  onSelect?.();
                }}
                className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <MessageSquareIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground text-sm">
                    {hit.title || gt`Untitled chat`}
                  </div>
                  {hit.snippet ? (
                    <p className="mt-0.5 line-clamp-1 text-muted-foreground text-xs">
                      {hit.snippet}
                    </p>
                  ) : null}
                </div>
              </button>
            ))}
          </section>
        ) : null}

        {sources.length > 0 ? (
          <section aria-label={gt`Sources`} className="space-y-0.5">
            <div className="px-2 py-1 font-medium text-muted-foreground text-xs">{gt`Sources`}</div>
            {sources.map((hit) => (
              <div
                key={hit.id}
                className="group flex items-start gap-1 rounded-md transition-colors hover:bg-accent"
              >
                <button
                  type="button"
                  onClick={() => handleSourceClick(hit)}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <FileTextIcon
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground text-sm">
                        {hit.fileName}
                      </span>
                      {hit.page !== null && hit.page > 0 ? (
                        <Badge variant="secondary" size="sm">
                          {gt`p.${hit.page}`}
                        </Badge>
                      ) : null}
                    </div>
                    {hit.snippet ? (
                      <p className="mt-0.5 line-clamp-1 text-muted-foreground text-xs">
                        {hit.snippet}
                      </p>
                    ) : null}
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={gt`Preview ${hit.fileName}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setPreviewTarget({
                      fileId: hit.fileId,
                      fileName: hit.fileName,
                      page: hit.page ?? undefined,
                      seq: hit.seq,
                    });
                  }}
                  className="mt-1 mr-1 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background/70 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-hover:opacity-100"
                >
                  <EyeIcon aria-hidden className="size-3.5" />
                </button>
              </div>
            ))}
          </section>
        ) : null}

        {artifacts.length > 0 ? (
          <section aria-label={gt`Space`} className="space-y-0.5">
            <div className="px-2 py-1 font-medium text-muted-foreground text-xs">{gt`Space`}</div>
            {artifacts.map((hit) => (
              <button
                key={hit.id}
                type="button"
                onClick={() => handleArtifactClick(hit)}
                className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <LayoutGridIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-foreground text-sm">
                      {hit.title}
                    </span>
                    <Badge variant="secondary" size="sm">
                      {artifactKindLabel(hit.kind)}
                    </Badge>
                  </div>
                  {hit.snippet ? (
                    <p className="mt-0.5 line-clamp-1 text-muted-foreground text-xs">
                      {hit.snippet}
                    </p>
                  ) : null}
                </div>
              </button>
            ))}
          </section>
        ) : null}

        {memories.length > 0 ? (
          <section aria-label={gt`Memories`} className="space-y-0.5">
            <div className="px-2 py-1 font-medium text-muted-foreground text-xs">
              {gt`Memories`}
            </div>
            {memories.map((hit) => (
              <button
                key={hit.id}
                type="button"
                onClick={handleMemoryClick}
                className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <BrainIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <p className="min-w-0 flex-1 line-clamp-2 text-foreground text-sm leading-snug">
                  {hit.body}
                </p>
              </button>
            ))}
          </section>
        ) : null}
      </div>

      <SourcePreviewDialog
        open={previewTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewTarget(null);
        }}
        fileId={previewTarget?.fileId ?? null}
        initialPage={previewTarget?.page}
        initialSeq={previewTarget?.seq}
        fallbackTitle={previewTarget?.fileName}
      />
    </>
  );
}
