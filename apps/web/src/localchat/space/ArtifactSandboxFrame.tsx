import DOMPurify from "dompurify";
import { useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  Maximize2Icon,
  Minimize2Icon,
  SaveIcon,
  SearchIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import {
  Fragment,
  Suspense,
  useEffect,
  useEffectEvent,
  useId,
  useState,
  type ReactNode,
} from "react";

import { MermaidDiagram } from "../../components/chat/MermaidDiagram";
import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import type { ArtifactKind } from "./artifactFence";
import { downloadBlobFile, mimeTypeForArtifact, safeDownloadFilename } from "./artifactMeta";

const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

function buildSandboxSrcDoc(rawHtml: string, channel: string): string {
  const safeChannel = JSON.stringify(channel);
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`;
  const errorShim = `<script>(function(){var ch=${safeChannel};function send(msg){try{window.parent.postMessage({source:"lc-sandbox",channel:ch,type:"error",message:String(msg||"Runtime error")},"*");}catch(_e){}}window.onerror=function(message,_src,line,col){var loc=line?(" (line "+line+(col?(":"+col):"")+")"):"";send(String(message||"Script error")+loc);};window.addEventListener("unhandledrejection",function(ev){var reason=ev&&ev.reason;send(reason&&reason.message?reason.message:String(reason||"Unhandled promise rejection"));});var origErr=console.error;console.error=function(){try{var parts=[];for(var i=0;i<arguments.length;i++){var a=arguments[i];parts.push(a instanceof Error?a.message:typeof a==="object"?JSON.stringify(a):String(a));}send(parts.join(" "));}catch(_e){}if(origErr){return origErr.apply(console,arguments);}};})();</script>`;
  const injection = `${cspTag}\n${errorShim}`;
  const trimmed = rawHtml.trim();

  if (/<head[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<head([^>]*)>/i, `<head$1>\n${injection}`);
  }
  if (/<html[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<html([^>]*)>/i, `<html$1>\n<head>${injection}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${injection}<style>body{margin:0;font-family:system-ui,-apple-system,sans-serif;}</style></head><body>${trimmed}</body></html>`;
}

export interface ArtifactSandboxFrameProps {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly content: string;
  readonly language?: string | null | undefined;
  readonly streaming?: boolean | undefined;
  readonly editable?: boolean | undefined;
  readonly onSaveContent?: ((nextContent: string) => void | Promise<void>) | undefined;
  readonly onRuntimeError?: ((errorMessage: string) => void) | undefined;
  readonly className?: string | undefined;
}

export function ArtifactSandboxFrame({
  kind,
  title,
  content,
  language,
  streaming = false,
  editable = true,
  onSaveContent,
  onRuntimeError,
  className,
}: ArtifactSandboxFrameProps) {
  if (kind === "site" || kind === "game") {
    return (
      <HtmlSandboxViewer
        title={title}
        html={content}
        streaming={streaming}
        onRuntimeError={onRuntimeError}
        className={className}
      />
    );
  }
  if (kind === "image") {
    return <SvgImageViewer title={title} content={content} className={className} />;
  }
  if (kind === "diagram") {
    return <MermaidArtifactViewer title={title} source={content} className={className} />;
  }
  if (kind === "sheet") {
    return <SheetViewer title={title} content={content} className={className} />;
  }
  if (kind === "slides") {
    return (
      <SlidesViewer
        title={title}
        content={content}
        language={language}
        onRuntimeError={onRuntimeError}
        className={className}
      />
    );
  }
  if (kind === "page") {
    return (
      <PageArtifactViewer
        title={title}
        content={content}
        editable={editable && !streaming}
        onSaveContent={onSaveContent}
        className={className}
      />
    );
  }
  return (
    <CodeArtifactViewer title={title} content={content} language={language} className={className} />
  );
}

function HtmlSandboxViewer({
  title,
  html,
  streaming,
  onRuntimeError,
  className,
}: {
  readonly title: string;
  readonly html: string;
  readonly streaming: boolean;
  readonly onRuntimeError?: ((errorMessage: string) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const channel = useId();
  const handleError = useEffectEvent((message: string) => {
    onRuntimeError?.(message);
  });

  const srcDoc = buildSandboxSrcDoc(html, channel);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens to postMessage runtime errors from the sandboxed iframe.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = event.data as
        | { source?: unknown; channel?: unknown; type?: unknown; message?: unknown }
        | null
        | undefined;
      if (
        data &&
        data.source === "lc-sandbox" &&
        data.channel === channel &&
        data.type === "error" &&
        typeof data.message === "string"
      ) {
        handleError(data.message);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [channel]);

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col bg-background", className)}>
      <iframe
        title={title}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        className="h-full min-h-[280px] w-full flex-1 border-0 bg-white dark:bg-background"
      />
      {streaming ? (
        <div className="pointer-events-none absolute right-3 bottom-3 rounded-full border border-border bg-background/90 px-2.5 py-1 text-xs text-muted-foreground shadow-xs backdrop-blur-xs">
          {gt`Streaming preview…`}
        </div>
      ) : null}
    </div>
  );
}

let svgPurifier: ReturnType<typeof DOMPurify> | null = null;

function sanitizeArtifactSvg(svg: string): Node {
  svgPurifier ??= DOMPurify(window);
  return svgPurifier.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "a", "foreignObject", "iframe", "object", "embed"],
    FORBID_ATTR: ["href", "xlink:href", "onload", "onerror", "onclick"],
    RETURN_DOM_FRAGMENT: true,
  });
}

function SvgImageViewer({
  title,
  content,
  className,
}: {
  readonly title: string;
  readonly content: string;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [zoom, setZoom] = useState(1);
  const isSvg = /<svg[\s>]/i.test(content);

  const mountSvg = (node: HTMLDivElement | null) => {
    if (!node || !isSvg) return;
    node.replaceChildren(sanitizeArtifactSvg(content));
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col bg-muted/20", className)}>
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-3 py-1.5">
        <div className="flex items-center gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Zoom out`}
            onClick={() => setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))}
          >
            <ZoomOutIcon />
          </Button>
          <button
            type="button"
            className="min-w-12 rounded px-1.5 py-0.5 text-center text-xs text-muted-foreground hover:bg-accent"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Zoom in`}
            onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))}
          >
            <ZoomInIcon />
          </Button>
        </div>
        {isSvg ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              downloadBlobFile(
                safeDownloadFilename(title, "image", "svg"),
                content,
                "image/svg+xml;charset=utf-8",
              )
            }
          >
            <DownloadIcon />
            {gt`Download .svg`}
          </Button>
        ) : null}
      </div>
      <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        <div
          className="origin-center transition-transform duration-150"
          style={{ transform: `scale(${zoom})` }}
        >
          {isSvg ? (
            <div ref={mountSvg} className="max-w-full [&_svg]:max-h-[70vh] [&_svg]:max-w-full" />
          ) : (
            <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
              {gt`No previewable SVG content.`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MermaidArtifactViewer({
  title,
  source,
  className,
}: {
  readonly title: string;
  readonly source: string;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [expandedUrl, setExpandedUrl] = useState<string | null>(null);

  return (
    <div
      className={cn(
        "scrollbar-gutter-both relative flex min-h-0 flex-1 flex-col overflow-auto p-6",
        className,
      )}
    >
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" />
            {gt`Rendering diagram…`}
          </div>
        }
      >
        <div className="mx-auto flex w-full max-w-4xl flex-1 items-center justify-center">
          <MermaidDiagram source={source} onExpand={(url) => setExpandedUrl(url)} />
        </div>
      </Suspense>

      {expandedUrl ? (
        <div className="fixed inset-0 z-50 flex flex-col bg-background/95 p-6 backdrop-blur-xs">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-medium">{title}</span>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  const anchor = document.createElement("a");
                  anchor.href = expandedUrl;
                  anchor.download = safeDownloadFilename(title, "image", "svg");
                  document.body.append(anchor);
                  anchor.click();
                  anchor.remove();
                }}
              >
                <DownloadIcon />
                {gt`Download .svg`}
              </Button>
              <Button size="icon-xs" variant="ghost" onClick={() => setExpandedUrl(null)}>
                <XIcon />
              </Button>
            </div>
          </div>
          <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-xl border border-border bg-card p-6">
            <img src={expandedUrl} alt={title} className="max-h-full max-w-full object-contain" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ParsedSheet {
  readonly headers: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}

function parseDelimitedText(text: string, delimiter: "," | "\t"): ParsedSheet {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim() !== "")) rows.push(row);

  if (rows.length === 0) return { headers: [], rows: [] };
  const headers = rows[0]!;
  return { headers, rows: rows.slice(1) };
}

function parseSheetContent(content: string): ParsedSheet {
  const trimmed = content.trim();
  if (!trimmed) return { headers: [], rows: [] };

  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0) {
        if (Array.isArray(parsed[0])) {
          const matrix = parsed.map((entry) =>
            Array.isArray(entry) ? entry.map((v) => String(v ?? "")) : [String(entry ?? "")],
          );
          return { headers: matrix[0] ?? [], rows: matrix.slice(1) };
        }
        if (typeof parsed[0] === "object" && parsed[0] !== null) {
          const keySet = new Set<string>();
          for (const item of parsed) {
            if (typeof item === "object" && item !== null) {
              for (const key of Object.keys(item)) keySet.add(key);
            }
          }
          const headers = [...keySet];
          const rows = parsed.map((item) => {
            const record =
              typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
            return headers.map((header) => {
              const value = record[header];
              return value === null || value === undefined ? "" : String(value);
            });
          });
          return { headers, rows };
        }
      }
    } catch {
      // fall through to CSV parser
    }
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? "";
  const delimiter: "," | "\t" = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  return parseDelimitedText(trimmed, delimiter);
}

function sheetToCsv(sheet: ParsedSheet): string {
  const escape = (cell: string) =>
    /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  return [sheet.headers, ...sheet.rows].map((r) => r.map(escape).join(",")).join("\n");
}

function SheetViewer({
  title,
  content,
  className,
}: {
  readonly title: string;
  readonly content: string;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const sheet = parseSheetContent(content);
  const columns = sheet.headers.map((header, idx) => ({
    id: `col-${idx}`,
    index: idx,
    label: header,
  }));
  const indexedRows = sheet.rows.map((cells, idx) => ({ id: `row-${idx}`, cells }));

  const q = filter.trim().toLowerCase();
  const filteredRows = q
    ? indexedRows.filter((row) => row.cells.some((cell) => cell.toLowerCase().includes(q)))
    : indexedRows;
  const displayedRows =
    sortCol !== null
      ? [...filteredRows].sort((a, b) => {
          const av = a.cells[sortCol] ?? "";
          const bv = b.cells[sortCol] ?? "";
          const an = Number(av.replace(/[$,%\s]/g, ""));
          const bn = Number(bv.replace(/[$,%\s]/g, ""));
          const cmp =
            av.trim() !== "" && bv.trim() !== "" && Number.isFinite(an) && Number.isFinite(bn)
              ? an - bn
              : av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
          return sortDir === "asc" ? cmp : -cmp;
        })
      : filteredRows;

  const toggleSort = (colIndex: number) => {
    if (sortCol === colIndex) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(colIndex);
      setSortDir("asc");
    }
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col bg-background", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <InputGroup className="min-w-44 max-w-xs flex-1">
          <InputGroupAddon>
            <SearchIcon className="size-3.5 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            size="compact"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={gt`Filter rows…`}
          />
        </InputGroup>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {displayedRows.length} / {sheet.rows.length} {gt`rows`}
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              downloadBlobFile(
                safeDownloadFilename(title, "sheet", "csv"),
                sheetToCsv(sheet),
                "text/csv;charset=utf-8",
              )
            }
          >
            <DownloadIcon />
            {gt`Download .csv`}
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {columns.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground">{gt`No rows to display.`}</div>
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-muted/85 backdrop-blur-xs">
              <tr>
                {columns.map((column) => (
                  <th
                    key={column.id}
                    className="border-b border-border/70 px-3 py-2 font-medium text-foreground select-none"
                  >
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 hover:text-primary"
                      onClick={() => toggleSort(column.index)}
                    >
                      <span>{column.label || `#${column.index + 1}`}</span>
                      {sortCol === column.index ? (
                        sortDir === "asc" ? (
                          <ArrowUpIcon className="size-3" />
                        ) : (
                          <ArrowDownIcon className="size-3" />
                        )
                      ) : null}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayedRows.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-border/40 odd:bg-background even:bg-muted/20 hover:bg-accent/40"
                >
                  {columns.map((column) => (
                    <td key={column.id} className="px-3 py-2 text-foreground/90">
                      {row.cells[column.index] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function renderInlineMarkdown(text: string): ReactNode {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let key = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) parts.push(text.slice(lastIndex, start));
    const token = match[0]!;
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = start + token.length;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts.length === 0 ? text : parts;
}

function SimpleMarkdownProse({
  markdown,
  presentation = false,
}: {
  readonly markdown: string;
  readonly presentation?: boolean;
}) {
  const lines = markdown.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      i++;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="overflow-x-auto rounded-lg border border-border/60 bg-muted/60 p-3 font-mono text-xs leading-relaxed"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (/^###\s+/.test(trimmed)) {
      blocks.push(
        <h3
          key={`h3-${i}`}
          className={cn(
            "font-semibold tracking-tight text-foreground",
            presentation ? "text-xl text-muted-foreground" : "mt-4 text-base",
          )}
        >
          {renderInlineMarkdown(trimmed.replace(/^###\s+/, ""))}
        </h3>,
      );
      i++;
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      blocks.push(
        <h2
          key={`h2-${i}`}
          className={cn(
            "font-semibold tracking-tight text-foreground",
            presentation ? "text-3xl" : "mt-5 text-lg",
          )}
        >
          {renderInlineMarkdown(trimmed.replace(/^##\s+/, ""))}
        </h2>,
      );
      i++;
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      blocks.push(
        <h1
          key={`h1-${i}`}
          className={cn(
            "font-bold tracking-tight text-foreground",
            presentation ? "text-4xl" : "text-2xl",
          )}
        >
          {renderInlineMarkdown(trimmed.replace(/^#\s+/, ""))}
        </h1>,
      );
      i++;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? "").trim())) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={`q-${i}`}
          className="border-l-2 border-primary/50 pl-3 text-muted-foreground italic"
        >
          {renderInlineMarkdown(quoteLines.join(" "))}
        </blockquote>,
      );
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        const itemText = (lines[i] ?? "").trim().replace(/^[-*]\s+/, "");
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(itemText);
        if (taskMatch) {
          const checked = taskMatch[1]!.toLowerCase() === "x";
          items.push(
            <li key={`li-${i}`} className="flex items-start gap-2 list-none -ml-4">
              <span
                className={cn(
                  "mt-1 inline-flex size-3.5 shrink-0 items-center justify-center rounded border text-3xs",
                  checked
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background",
                )}
              >
                {checked ? "✓" : ""}
              </span>
              <span className={checked ? "line-through text-muted-foreground" : undefined}>
                {renderInlineMarkdown(taskMatch[2] ?? "")}
              </span>
            </li>,
          );
        } else {
          items.push(<li key={`li-${i}`}>{renderInlineMarkdown(itemText)}</li>);
        }
        i++;
      }
      blocks.push(
        <ul
          key={`ul-${i}`}
          className={cn("list-disc space-y-1.5 pl-5", presentation ? "text-lg" : "text-sm")}
        >
          {items}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        const itemText = (lines[i] ?? "").trim().replace(/^\d+\.\s+/, "");
        items.push(<li key={`oli-${i}`}>{renderInlineMarkdown(itemText)}</li>);
        i++;
      }
      blocks.push(
        <ol
          key={`ol-${i}`}
          className={cn("list-decimal space-y-1.5 pl-5", presentation ? "text-lg" : "text-sm")}
        >
          {items}
        </ol>,
      );
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-4 border-border/60" />);
      i++;
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() !== "" &&
      !/^(#{1,3}\s+|[-*]\s+|\d+\.\s+|>\s?|```|---+$)/.test((lines[i] ?? "").trim())
    ) {
      paragraphLines.push((lines[i] ?? "").trim());
      i++;
    }
    blocks.push(
      <p
        key={`p-${i}`}
        className={cn("leading-relaxed text-foreground/90", presentation ? "text-lg" : "text-sm")}
      >
        {renderInlineMarkdown(paragraphLines.join(" "))}
      </p>,
    );
  }

  const keyedBlocks = blocks.map((block, n) => ({ id: `blk-${n}`, node: block }));

  return (
    <div className={cn("space-y-3", presentation && "space-y-5")}>
      {keyedBlocks.map((block) => (
        <Fragment key={block.id}>{block.node}</Fragment>
      ))}
    </div>
  );
}

function SlidesViewer({
  title,
  content,
  language,
  onRuntimeError,
  className,
}: {
  readonly title: string;
  readonly content: string;
  readonly language?: string | null | undefined;
  readonly onRuntimeError?: ((errorMessage: string) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const isHtmlDeck =
    language?.toLowerCase() === "html" ||
    (/<html[\s>]/i.test(content) && !/^\s*---\s*$/m.test(content));

  const rawSlides = isHtmlDeck
    ? []
    : (() => {
        const parts = content
          .split(/^\s*---\s*$/m)
          .map((s) => s.trim())
          .filter(Boolean);
        return parts.length > 0 ? parts : [content.trim() || `# ${title}`];
      })();
  const slides = rawSlides.map((body, n) => ({ id: `slide-${n}`, index: n, body }));

  const [index, setIndex] = useState(0);
  const [presenter, setPresenter] = useState(false);

  const clampedIndex = Math.min(index, Math.max(0, slides.length - 1));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keyboard slide navigation for presenter mode.
  useEffect(() => {
    if (isHtmlDeck) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        setIndex((current) => Math.min(slides.length - 1, current + 1));
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        setIndex((current) => Math.max(0, current - 1));
      } else if (event.key === "Escape" && presenter) {
        setPresenter(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isHtmlDeck, slides.length, presenter]);

  if (isHtmlDeck) {
    return (
      <HtmlSandboxViewer
        title={title}
        html={content}
        streaming={false}
        onRuntimeError={onRuntimeError}
        className={className}
      />
    );
  }

  const stage = (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-muted/25",
        presenter && "fixed inset-0 z-50 bg-background",
        className,
      )}
    >
      <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        <div
          className={cn(
            "flex w-full flex-col justify-center rounded-2xl border border-border/80 bg-card shadow-sm",
            presenter ? "aspect-video max-h-[82vh] max-w-5xl p-12" : "aspect-video max-w-3xl p-8",
          )}
        >
          <SimpleMarkdownProse markdown={slides[clampedIndex]?.body ?? ""} presentation />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border/70 bg-background/90 px-4 py-2">
        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={clampedIndex <= 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            <ChevronLeftIcon />
            {gt`Previous`}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={clampedIndex >= slides.length - 1}
            onClick={() => setIndex((i) => Math.min(slides.length - 1, i + 1))}
          >
            {gt`Next`}
            <ChevronRightIcon />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            {clampedIndex + 1} / {slides.length}
          </span>
          <div className="hidden items-center gap-1 sm:flex">
            {slides.map((slide) => (
              <button
                key={slide.id}
                type="button"
                aria-label={gt`Slide ${{ number: slide.index + 1 }}`}
                onClick={() => setIndex(slide.index)}
                className={cn(
                  "h-1.5 rounded-full transition-all",
                  slide.index === clampedIndex ? "w-5 bg-primary" : "w-1.5 bg-muted-foreground/30",
                )}
              />
            ))}
          </div>
        </div>

        <Button size="xs" variant="outline" onClick={() => setPresenter((open) => !open)}>
          {presenter ? <Minimize2Icon /> : <Maximize2Icon />}
          {presenter ? gt`Exit presenter` : gt`Present`}
        </Button>
      </div>
    </div>
  );

  return stage;
}

function PageArtifactViewer({
  title,
  content,
  editable,
  onSaveContent,
  className,
}: {
  readonly title: string;
  readonly content: string;
  readonly editable: boolean;
  readonly onSaveContent?: ((nextContent: string) => void | Promise<void>) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [mode, setMode] = useState<"preview" | "edit" | "split">("preview");
  const [draftState, setDraftState] = useState<{
    readonly base: string;
    readonly value: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const draft = draftState?.base === content ? draftState.value : content;
  const dirty = draft !== content;

  const handleSave = async () => {
    if (!onSaveContent || !dirty) return;
    setSaving(true);
    try {
      await onSaveContent(draft);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col bg-background", className)}>
      {editable ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
          <div className="inline-flex rounded-md border border-border/70 bg-muted/40 p-0.5">
            {(["preview", "edit", "split"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setMode(tab)}
                className={cn(
                  "rounded px-2 py-0.5 text-xs font-medium transition-colors",
                  mode === tab
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab === "preview" ? gt`Read` : tab === "edit" ? gt`Edit` : gt`Split`}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {dirty && onSaveContent ? (
              <Button size="xs" disabled={saving} onClick={() => void handleSave()}>
                <SaveIcon />
                {saving ? gt`Saving…` : gt`Save version`}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {mode === "edit" || mode === "split" ? (
          <textarea
            aria-label={gt`Edit ${{ title }}`}
            value={draft}
            onChange={(event) => setDraftState({ base: content, value: event.target.value })}
            className={cn(
              "min-h-0 flex-1 resize-none bg-background p-4 font-mono text-xs leading-relaxed text-foreground outline-none",
              mode === "split" && "border-r border-border/60",
            )}
          />
        ) : null}
        {mode === "preview" || mode === "split" ? (
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto p-6">
            <div className="mx-auto max-w-2xl">
              <SimpleMarkdownProse markdown={draft} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function CodeArtifactViewer({
  title,
  content,
  language,
  className,
}: {
  readonly title: string;
  readonly content: string;
  readonly language?: string | null | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const lines = content
    .split(/\r?\n/)
    .map((text, n) => ({ id: `ln-${n + 1}`, number: n + 1, text }));

  const handleCopy = () => {
    void navigator.clipboard?.writeText(content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col bg-background", className)}>
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5">
        <span className="font-mono text-xs text-muted-foreground">
          {gt`${{ lang: language || "text" }} · ${{ count: lines.length }} lines`}
        </span>
        <div className="flex items-center gap-1">
          <Button size="xs" variant="ghost" onClick={handleCopy}>
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? gt`Copied` : gt`Copy`}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              downloadBlobFile(
                safeDownloadFilename(title, "code", language),
                content,
                mimeTypeForArtifact("code", language),
              )
            }
          >
            <DownloadIcon />
            {gt`Download`}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed">
        <table className="w-full border-collapse">
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <td className="w-10 pr-3 text-right text-muted-foreground/50 select-none align-top">
                  {line.number}
                </td>
                <td className="whitespace-pre text-foreground">{line.text || " "}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
