import { useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  GlobeIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useLocalChatEvents } from "../events";
import type { WebSearchResultItem, WebSourcesPayload } from "./api";

/**
 * Reusable `[1]` inline citation pill for assistant responses grounded by Web Search.
 * Exported for integration into ChatMarkdown / message renderers.
 */
export function WebSourceCitationPill({
  index,
  title,
  url,
  domain,
  onClick,
  className,
}: {
  readonly index: number;
  readonly title?: string | undefined;
  readonly url?: string | undefined;
  readonly domain?: string | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const label = `[${index}]`;
  const tooltip = [title, domain].filter(Boolean).join(": ") || url;

  const pillClasses = cn(
    "inline-flex h-4.5 min-w-5 items-center justify-center rounded-full border border-border/80 bg-muted/70 px-1.5 align-baseline font-mono text-2xs font-medium leading-none text-foreground/85 transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary",
    className,
  );

  const trigger =
    url && /^https?:\/\//i.test(url) && onClick === undefined ? (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={tooltip ?? label}
        className={pillClasses}
      >
        {label}
      </a>
    ) : (
      <button type="button" aria-label={tooltip ?? label} onClick={onClick} className={pillClasses}>
        {label}
      </button>
    );

  if (!tooltip) return trigger;

  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipPopup>{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * Subscribes to `web-sources` SSE events for a given thread and stores the latest grounded search
 * results so `WebSourcesDrawer` can display them beside assistant messages.
 */
export function useThreadWebSources(threadId: string | null | undefined) {
  const [payload, setPayload] = useState<WebSourcesPayload | null>(null);

  useLocalChatEvents("web-sources", (event) => {
    if (!threadId || event.topic !== "web-sources" || event.thread !== threadId) return;
    if (typeof event.data !== "object" || event.data === null) return;
    const raw = event.data as {
      query?: unknown;
      results?: unknown;
      provider?: unknown;
      warning?: unknown;
    };
    if (!Array.isArray(raw.results)) return;
    const results: WebSearchResultItem[] = [];
    for (const item of raw.results) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.index === "number" &&
        typeof rec.title === "string" &&
        typeof rec.url === "string" &&
        typeof rec.domain === "string" &&
        typeof rec.snippet === "string"
      ) {
        results.push({
          index: rec.index,
          title: rec.title,
          url: rec.url,
          domain: rec.domain,
          snippet: rec.snippet,
        });
      }
    }
    setPayload({
      query: typeof raw.query === "string" ? raw.query : "",
      results,
      ...(typeof raw.provider === "string" ? { provider: raw.provider } : {}),
      ...(typeof raw.warning === "string" ? { warning: raw.warning } : {}),
    });
  });

  return payload;
}

/**
 * Collapsible "Sources (N)" drawer displaying web search result cards with domain badges,
 * titles, snippets, and safe external links.
 */
export function WebSourcesDrawer({
  sources,
  query,
  provider,
  warning,
  defaultOpen = false,
  className,
}: {
  readonly sources: ReadonlyArray<WebSearchResultItem>;
  readonly query?: string | undefined;
  readonly provider?: string | undefined;
  readonly warning?: string | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultOpen);

  const notice =
    sources.length === 0 || warning !== undefined ? (
      <div
        role="status"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-warning/35 bg-warning-surface px-3 py-1.5 text-xs text-warning-foreground"
      >
        <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          {warning ??
            (query
              ? gt`Web search found no results for "${query}".`
              : gt`Web search found no results.`)}
        </span>
        {provider === undefined || provider === "builtin" ? (
          <Link
            to="/plugins"
            className="shrink-0 rounded-md border border-current/25 px-2 py-0.5 text-2xs font-medium transition-colors hover:bg-background/50"
          >
            {gt`Add a Brave or Tavily key`}
          </Link>
        ) : null}
      </div>
    ) : null;

  if (sources.length === 0) return <div className={cn("mt-2.5", className)}>{notice}</div>;

  const uniqueDomains = Array.from(new Set(sources.map((s) => s.domain).filter(Boolean))).slice(
    0,
    3,
  );

  return (
    <div className={cn("mt-2.5 flex flex-col items-start gap-2", className)}>
      {notice}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border/80 bg-muted/45 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted/80"
      >
        <GlobeIcon className="size-3.5 text-info-foreground" aria-hidden="true" />
        <span>{gt`Sources (${sources.length})`}</span>
        {uniqueDomains.length > 0 ? (
          <span className="hidden items-center -space-x-1 sm:inline-flex" aria-hidden="true">
            {uniqueDomains.map((domain) => (
              <span
                key={domain}
                className="inline-flex size-4 items-center justify-center rounded-full border border-background bg-secondary text-3xs font-semibold uppercase text-secondary-foreground"
              >
                {domain.slice(0, 1)}
              </span>
            ))}
          </span>
        ) : null}
        {open ? (
          <ChevronUpIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronDownIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
        )}
      </button>

      {open ? (
        <div className="w-full rounded-xl border border-border/75 bg-card/70 p-2.5">
          {query ? (
            <p className="mb-2 truncate px-1 text-xs text-muted-foreground">
              {gt`Search query: ${query}`}
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {sources.map((source) => (
              <a
                key={`${source.index}-${source.url}`}
                href={/^https?:\/\//i.test(source.url) ? source.url : undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex flex-col gap-1 rounded-lg border border-border/60 bg-background/80 p-2.5 text-left transition-colors hover:border-border hover:bg-accent/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-secondary font-mono text-3xs font-semibold text-secondary-foreground">
                      {source.index}
                    </span>
                    <span className="truncate text-2xs font-medium text-muted-foreground">
                      {source.domain}
                    </span>
                  </div>
                  <ExternalLinkIcon
                    className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                    aria-hidden="true"
                  />
                </div>
                <div className="line-clamp-1 text-xs font-medium text-foreground">
                  {source.title}
                </div>
                {source.snippet ? (
                  <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                    {source.snippet}
                  </p>
                ) : null}
              </a>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
