import { useGT } from "gt-react";
import { FileTextIcon } from "lucide-react";
import { useState } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { SourcePreviewDialog } from "./SourcePreviewDialog";

export interface SourceCitationChipProps {
  readonly refTag: string;
  readonly fileId?: string;
  readonly fileName?: string;
  readonly page?: number | null;
  readonly seq?: number;
  readonly onClick?: () => void;
  readonly className?: string;
}

/**
 * Reusable inline citation badge (e.g. `[S3 p.41]`). Clicking opens `SourcePreviewDialog`
 * directly when `fileId` is provided, or delegates to `onClick`.
 */
export function SourceCitationChip({
  refTag,
  fileId,
  fileName,
  page,
  seq,
  onClick,
  className,
}: SourceCitationChipProps) {
  const gt = useGT();
  const [previewOpen, setPreviewOpen] = useState(false);

  const normalizedRef = refTag.replace(/^\[|\]$/g, "");
  const label =
    page !== null && page !== undefined && page > 0 ? `${normalizedRef} p.${page}` : normalizedRef;

  const tooltipLabel = fileName
    ? page !== null && page !== undefined && page > 0
      ? gt`${fileName}, page ${page}`
      : fileName
    : gt`View source ${label}`;

  const interactive = Boolean(onClick || fileId);

  const handleClick = () => {
    if (onClick) {
      onClick();
      return;
    }
    if (fileId) {
      setPreviewOpen(true);
    }
  };

  return (
    <>
      <SharedTooltipTrigger
        label={tooltipLabel}
        side="top"
        render={
          <button
            type="button"
            disabled={!interactive}
            onClick={handleClick}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/70 px-1.5 py-0.5 align-baseline font-mono font-medium text-2xs text-foreground/90 tabular-nums transition-colors",
              interactive &&
                "cursor-pointer hover:border-foreground/30 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              !interactive && "cursor-default opacity-80",
              className,
            )}
          />
        }
      >
        <FileTextIcon aria-hidden className="size-3 text-muted-foreground" />
        <span>{label}</span>
      </SharedTooltipTrigger>

      {fileId && !onClick ? (
        <SourcePreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          fileId={fileId}
          initialPage={page ?? undefined}
          initialSeq={seq}
          fallbackTitle={fileName}
        />
      ) : null}
    </>
  );
}
