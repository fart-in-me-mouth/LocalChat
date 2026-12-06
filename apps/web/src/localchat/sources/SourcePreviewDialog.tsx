import { useGT } from "gt-react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, FileTextIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { readSourcePreview, type SourcePreviewResponse } from "./api";

export interface SourcePreviewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly fileId: string | null;
  readonly initialPage?: number | undefined;
  readonly initialSeq?: number | undefined;
  readonly fallbackTitle?: string | undefined;
}

const PAGE_CHUNK_COUNT = 5;

export function SourcePreviewDialog({
  open,
  onOpenChange,
  fileId,
  initialPage,
  initialSeq,
  fallbackTitle,
}: SourcePreviewDialogProps) {
  const gt = useGT();
  const [data, setData] = useState<SourcePreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fetchChunks = async (opts: {
    readonly page?: number | undefined;
    readonly seq?: number | undefined;
  }) => {
    if (!fileId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await readSourcePreview({
        fileId,
        ...(opts.page !== undefined ? { page: opts.page } : {}),
        ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
        count: PAGE_CHUNK_COUNT,
      });
      setData(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not load source preview.`);
    } finally {
      setLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches source chunks when the preview dialog opens or target changes.
  useEffect(() => {
    if (!open || !fileId) return;
    let active = true;
    void readSourcePreview({
      fileId,
      ...(initialPage !== undefined ? { page: initialPage } : {}),
      ...(initialSeq !== undefined ? { seq: initialSeq } : {}),
      count: PAGE_CHUNK_COUNT,
    })
      .then((result) => {
        if (!active) return;
        setData(result);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : gt`Could not load source preview.`);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, fileId, initialPage, initialSeq, gt]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setCopied(false);
    } else if (fileId) {
      setLoading(true);
      setError(null);
      setCopied(false);
    }
    onOpenChange(nextOpen);
  };

  const firstSeq = data?.chunks[0]?.seq ?? 0;
  const canPrev = data !== null && firstSeq > 0;
  const canNext = data !== null && data.nextSeq !== null;

  const handleCopy = async () => {
    if (!data || data.chunks.length === 0) return;
    const text = data.chunks.map((chunk) => chunk.body).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable.
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2 pr-8">
            <FileTextIcon aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
            <DialogTitle>
              <span className="block truncate">
                {data?.file.name ?? fallbackTitle ?? gt`Source preview`}
              </span>
            </DialogTitle>
          </div>
          <DialogDescription>
            <span className="flex flex-wrap items-center gap-2">
              {data?.file.pages ? <span>{gt`${data.file.pages} pages`}</span> : null}
              {data?.file.chars ? (
                <span>{gt`${data.file.chars.toLocaleString()} chars`}</span>
              ) : null}
              {data?.file.originRef ? (
                <span className="truncate font-mono text-xs">{data.file.originRef}</span>
              ) : null}
            </span>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="max-h-[60vh] space-y-3">
            {loading ? (
              <div className="flex items-center justify-center py-12">
                <Spinner />
              </div>
            ) : error ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive-foreground text-sm"
              >
                {error}
              </p>
            ) : data && data.chunks.length === 0 ? (
              <div className="rounded-lg border border-border/60 bg-muted/40 p-4 text-muted-foreground text-sm">
                {data.file.error ?? gt`No extracted text is available for this source.`}
              </div>
            ) : (
              data?.chunks.map((chunk) => {
                const isTargetPage =
                  initialPage !== undefined && chunk.page !== null && chunk.page === initialPage;
                return (
                  <article
                    key={chunk.seq}
                    className={
                      isTargetPage
                        ? "space-y-1.5 rounded-xl border border-primary/40 bg-primary/5 p-3.5"
                        : "space-y-1.5 rounded-xl border border-border/60 bg-muted/30 p-3.5"
                    }
                  >
                    <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
                      {chunk.page !== null ? (
                        <Badge variant={isTargetPage ? "default" : "secondary"} size="sm">
                          {gt`Page ${chunk.page}`}
                        </Badge>
                      ) : (
                        <Badge variant="secondary" size="sm">
                          {gt`Chunk ${chunk.seq + 1}`}
                        </Badge>
                      )}
                      {chunk.heading ? (
                        <span className="truncate font-medium text-foreground/80">
                          {chunk.heading}
                        </span>
                      ) : null}
                    </div>
                    <p className="whitespace-pre-wrap break-words font-sans text-foreground/90 text-sm leading-relaxed select-text">
                      {chunk.body}
                    </p>
                  </article>
                );
              })
            )}
          </div>
        </DialogPanel>

        <DialogFooter className="items-center sm:justify-between">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canPrev || loading}
              onClick={() => void fetchChunks({ seq: Math.max(0, firstSeq - PAGE_CHUNK_COUNT) })}
            >
              <ChevronLeftIcon aria-hidden className="size-4" />
              {gt`Previous`}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canNext || loading}
              onClick={() => {
                if (data?.nextSeq !== null && data?.nextSeq !== undefined) {
                  void fetchChunks({ seq: data.nextSeq });
                }
              }}
            >
              {gt`Next`}
              <ChevronRightIcon aria-hidden className="size-4" />
            </Button>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!data || data.chunks.length === 0}
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <CheckIcon aria-hidden className="size-3.5 text-success" />
            ) : (
              <CopyIcon aria-hidden className="size-3.5" />
            )}
            {copied ? gt`Copied` : gt`Copy text`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
