import { useGT } from "gt-react";
import { GlobeIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { fetchWebPage, uploadSource, type SourceFile } from "./api";

export interface AddWebPageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly scope: string;
  readonly onAdded?: (file: SourceFile) => void;
}

function normalizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function deriveWebFileName(title: string, url: string): string {
  const cleanTitle = title
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleanTitle.length > 0) {
    const shortened = cleanTitle.slice(0, 96).trim();
    return shortened.endsWith(".md") ? shortened : `${shortened}.md`;
  }
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`.slice(0, 96);
  } catch {
    return "webpage.md";
  }
}

export function AddWebPageDialog({ open, onOpenChange, scope, onAdded }: AddWebPageDialogProps) {
  const gt = useGT();
  const [urlInput, setUrlInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setUrlInput("");
      setError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const validUrl = normalizeHttpUrl(urlInput);
    if (validUrl === null) {
      setError(gt`Enter a valid http:// or https:// URL.`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const fetched = await fetchWebPage(validUrl);
      const saved = await uploadSource({
        scope,
        name: deriveWebFileName(fetched.title, fetched.url),
        mime: fetched.mime || "text/markdown",
        origin: "url",
        originRef: fetched.url,
        text: fetched.text,
      });
      onAdded?.(saved);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not fetch web page.`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <form onSubmit={(event) => void handleSubmit(event)}>
          <DialogHeader>
            <div className="flex items-center gap-2">
              <GlobeIcon aria-hidden className="size-4.5 text-info" />
              <DialogTitle>{gt`Add web page`}</DialogTitle>
            </div>
            <DialogDescription>
              {gt`Fetch a public web page and index its readable text as a project source.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-2">
              <Label htmlFor="lc-web-source-url">{gt`Page URL`}</Label>
              <Input
                id="lc-web-source-url"
                type="url"
                autoFocus
                value={urlInput}
                disabled={submitting}
                onChange={(event) => setUrlInput(event.target.value)}
                placeholder="https://example.com/article"
              />
            </div>
            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive-foreground text-sm"
              >
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose
              render={<Button type="button" variant="outline" size="sm" disabled={submitting} />}
            >
              {gt`Cancel`}
            </DialogClose>
            <Button type="submit" size="sm" disabled={submitting || urlInput.trim().length === 0}>
              {submitting ? <Spinner className="size-3.5" /> : null}
              {submitting ? gt`Fetching…` : gt`Add source`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
