import { useGT } from "gt-react";
import { DownloadIcon, ImageOffIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { lcFetch } from "../api";
import { downloadBlobFile, safeDownloadFilename } from "./artifactMeta";

const IMAGE_BLOB_PATH = "/api/localchat/plugins/image-blob";

/** The artifact a generated image's markdown link points at, or null for any other image. */
export function localChatImageArtifactId(src: string): string | null {
  if (!src.startsWith(IMAGE_BLOB_PATH + "?")) return null;
  return new URLSearchParams(src.slice(IMAGE_BLOB_PATH.length + 1)).get("id");
}

type Loaded =
  | { readonly id: string; readonly state: "ready"; readonly url: string; readonly blob: Blob }
  | { readonly id: string; readonly state: "failed" };

/**
 * An `<img>` cannot send the `X-Local-Chat` header every LocalChat route requires, so the PNG is
 * fetched like any other API call and shown from a Blob URL, which the desktop CSP allows.
 */
function useImageBlob(artifactId: string) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches the image from the local server and owns the Blob URL's lifetime.
  useEffect(() => {
    let url: string | null = null;
    let current = true;
    void lcFetch(`${IMAGE_BLOB_PATH}?id=${encodeURIComponent(artifactId)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const blob = await response.blob();
        if (!current) return;
        url = URL.createObjectURL(blob);
        setLoaded({ id: artifactId, state: "ready", url, blob });
      })
      .catch(() => {
        if (current) setLoaded({ id: artifactId, state: "failed" });
      });
    return () => {
      current = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [artifactId]);
  return loaded?.id === artifactId ? loaded : null;
}

/** A generated PNG stored by LocalChat, by artifact id. */
export function LocalChatImage(props: {
  readonly artifactId: string;
  readonly alt: string;
  /** Adds a Download PNG button under the image. */
  readonly download?: boolean | undefined;
  readonly className?: string | undefined;
  readonly imageClassName?: string | undefined;
}) {
  const gt = useGT();
  const image = useImageBlob(props.artifactId);
  if (image === null)
    return (
      <span
        role="status"
        aria-label={gt`Loading image…`}
        className={cn(
          "inline-flex min-h-24 min-w-24 items-center justify-center rounded-lg bg-muted/40",
          props.className,
        )}
      >
        <Spinner size="sm" />
      </span>
    );
  if (image.state === "failed")
    return (
      <span
        className={cn(
          "inline-flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-muted-foreground text-xs",
          props.className,
        )}
      >
        <ImageOffIcon className="size-4 shrink-0" aria-hidden />
        {gt`This image is no longer available.`}
      </span>
    );
  return (
    <span className={cn("inline-flex max-w-full flex-col items-start gap-2", props.className)}>
      <img
        src={image.url}
        alt={props.alt}
        data-localchat-image={props.artifactId}
        className={cn("max-h-full max-w-full rounded-lg object-contain", props.imageClassName)}
      />
      {props.download === true ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            downloadBlobFile(
              safeDownloadFilename(props.alt || "image", "image", "png"),
              image.blob,
              "image/png",
            )
          }
        >
          <DownloadIcon />
          {gt`Download PNG`}
        </Button>
      ) : null}
    </span>
  );
}
