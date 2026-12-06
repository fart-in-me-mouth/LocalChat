import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import type { ArtifactKind } from "./artifactFence";
import { downloadBlobFile } from "./artifactMeta";

function safeSlug(title: string, fallback: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || fallback;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderInlineMarkdownToHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function markdownToSimpleHtml(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith("```")) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        code.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^###\s+/.test(trimmed)) {
      out.push(`<h3>${renderInlineMarkdownToHtml(trimmed.replace(/^###\s+/, ""))}</h3>`);
      i += 1;
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      out.push(`<h2>${renderInlineMarkdownToHtml(trimmed.replace(/^##\s+/, ""))}</h2>`);
      i += 1;
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      out.push(`<h1>${renderInlineMarkdownToHtml(trimmed.replace(/^#\s+/, ""))}</h1>`);
      i += 1;
      continue;
    }
    if (/^-{3,}$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quotes: string[] = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? "").trim())) {
        quotes.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderInlineMarkdownToHtml(quotes.join(" "))}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        items.push(
          `<li>${renderInlineMarkdownToHtml((lines[i] ?? "").trim().replace(/^[-*]\s+/, ""))}</li>`,
        );
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push(
          `<li>${renderInlineMarkdownToHtml((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""))}</li>`,
        );
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() !== "" &&
      !/^(#{1,3}\s+|[-*]\s+|\d+\.\s+|>\s?|```|---+$)/.test((lines[i] ?? "").trim())
    ) {
      para.push((lines[i] ?? "").trim());
      i += 1;
    }
    out.push(`<p>${renderInlineMarkdownToHtml(para.join(" "))}</p>`);
  }

  return out.join("\n");
}

function normalizeCsvContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return "";

  const escapeCsvCell = (value: string): string =>
    /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0) {
        if (Array.isArray(parsed[0])) {
          return parsed
            .map((row) =>
              Array.isArray(row)
                ? row.map((cell) => escapeCsvCell(String(cell ?? ""))).join(",")
                : escapeCsvCell(String(row ?? "")),
            )
            .join("\n");
        }
        if (typeof parsed[0] === "object" && parsed[0] !== null) {
          const headerSet = new Set<string>();
          for (const item of parsed) {
            if (typeof item === "object" && item !== null) {
              for (const key of Object.keys(item)) headerSet.add(key);
            }
          }
          const headers = [...headerSet];
          const rows = parsed.map((item) => {
            const record =
              typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
            return headers
              .map((h) => {
                const value = record[h];
                return escapeCsvCell(value === null || value === undefined ? "" : String(value));
              })
              .join(",");
          });
          return [headers.map(escapeCsvCell).join(","), ...rows].join("\n");
        }
      }
    } catch {
      // Fall through to raw CSV/TSV handling.
    }
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? "";
  if (firstLine.includes("\t") && !firstLine.includes(",")) {
    return trimmed
      .split(/\r?\n/)
      .map((line) => line.split("\t").map(escapeCsvCell).join(","))
      .join("\n");
  }
  return trimmed;
}

function csvToHtmlTable(csv: string): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && csv[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== "")) rows.push(row);

  if (rows.length === 0) return "<p>No data.</p>";
  const headers = rows[0]!;
  const bodyRows = rows.slice(1);
  return `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${bodyRows
    .map(
      (r) => `<tr>${headers.map((_, idx) => `<td>${escapeHtml(r[idx] ?? "")}</td>`).join("")}</tr>`,
    )
    .join("")}</tbody></table>`;
}

function buildStandaloneHtmlDocument(
  title: string,
  content: string,
  kind: ArtifactKind,
  printable: boolean,
): string {
  const trimmed = content.trim();
  const safeTitle = escapeHtml(title.trim() || "Artifact");

  if (!printable && (kind === "site" || kind === "game")) {
    if (/<html[\s>]/i.test(trimmed) || /^<!doctype\s+html/i.test(trimmed)) {
      return trimmed;
    }
    return `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${safeTitle}</title>\n</head>\n<body>\n${trimmed}\n</body>\n</html>`;
  }

  let bodyHtml = "";
  if (kind === "page") {
    bodyHtml = markdownToSimpleHtml(trimmed);
  } else if (kind === "slides") {
    const slides = trimmed
      .split(/\r?\n-{3,}\r?\n/)
      .map((slide) => slide.trim())
      .filter(Boolean);
    bodyHtml = slides
      .map(
        (slide, idx) =>
          `<section class="slide"><div class="slide-num">${idx + 1} / ${slides.length}</div>${markdownToSimpleHtml(slide)}</section>`,
      )
      .join("\n");
  } else if (kind === "sheet") {
    bodyHtml = `<h1>${safeTitle}</h1>\n${csvToHtmlTable(normalizeCsvContent(trimmed))}`;
  } else if (kind === "image" && /<svg[\s>]/i.test(trimmed)) {
    bodyHtml = `<h1>${safeTitle}</h1>\n<div class="svg-wrap">${trimmed}</div>`;
  } else if (kind === "site" || kind === "game") {
    // Printable mode for interactive HTML embeds source cleanly if printed as document
    bodyHtml = `<h1>${safeTitle}</h1>\n<pre><code>${escapeHtml(trimmed)}</code></pre>`;
  } else {
    bodyHtml = `<h1>${safeTitle}</h1>\n<pre><code>${escapeHtml(trimmed)}</code></pre>`;
  }

  const printLabel = escapeHtml(m(msg("Print / Save as PDF")));
  const printToolbar = printable
    ? `<div class="print-bar no-print"><span>${safeTitle}</span><button type="button" onclick="window.print()">${printLabel}</button></div>`
    : "";

  // oxlint-disable-next-line t3code/no-untranslated-copy -- Standalone HTML document template for artifact export.
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 24px 56px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
      line-height: 1.65;
    }
    .doc { max-width: 820px; margin: 0 auto; }
    .print-bar {
      max-width: 820px;
      margin: 0 auto 24px;
      padding: 12px 16px;
      border-radius: 10px;
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 14px;
      font-weight: 600;
    }
    .print-bar button {
      border: none;
      border-radius: 8px;
      background: #0f172a;
      color: #ffffff;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    h1, h2, h3 { color: #0f172a; line-height: 1.3; margin-top: 1.4em; }
    h1:first-child { margin-top: 0; }
    pre {
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 14px;
      overflow-x: auto;
      font-size: 12.5px;
      line-height: 1.5;
    }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; }
    blockquote { border-left: 3px solid #94a3b8; margin: 16px 0; padding-left: 14px; color: #475569; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
    th { background: #f1f5f9; font-weight: 600; }
    .slide {
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 28px;
      margin-bottom: 24px;
      page-break-after: always;
    }
    .slide-num { font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 12px; }
    .svg-wrap { display: flex; justify-content: center; padding: 16px; }
    .svg-wrap svg { max-width: 100%; height: auto; }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
      .slide { border: none; padding: 0; }
    }
  </style>
</head>
<body>
  ${printToolbar}
  <main class="doc">
    ${bodyHtml}
  </main>
</body>
</html>`;
}

/** Downloads an artifact as a standalone `.html` file strictly via a Blob URL. */
export function exportArtifactHtml(title: string, content: string, kind: ArtifactKind): void {
  const html = buildStandaloneHtmlDocument(title, content, kind, false);
  downloadBlobFile(`${safeSlug(title, kind)}.html`, html, "text/html;charset=utf-8");
}

/** Downloads an artifact as a `.md` Markdown file strictly via a Blob URL. */
export function exportArtifactMarkdown(title: string, content: string): void {
  downloadBlobFile(`${safeSlug(title, "document")}.md`, content, "text/markdown;charset=utf-8");
}

/** Downloads a tabular artifact as a `.csv` file strictly via a Blob URL. */
export function exportArtifactCsv(title: string, content: string): void {
  const csv = normalizeCsvContent(content);
  downloadBlobFile(`${safeSlug(title, "sheet")}.csv`, csv, "text/csv;charset=utf-8");
}

/** Downloads an SVG graphic artifact as a `.svg` file strictly via a Blob URL. */
export function exportArtifactSvg(title: string, content: string): void {
  let svg = content.trim();
  if (/<svg[\s>]/i.test(svg) && !/\bxmlns=/.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  downloadBlobFile(`${safeSlug(title, "graphic")}.svg`, svg, "image/svg+xml;charset=utf-8");
}

/**
 * Downloads a print-ready page with its own Print button. It is a file rather than a window
 * opened on a Blob URL because a Blob URL runs with this app's origin, and an artifact's markup
 * must never run there.
 */
export function exportArtifactPrintableHtml(
  title: string,
  content: string,
  kind: ArtifactKind,
): void {
  const html = buildStandaloneHtmlDocument(title, content, kind, true);
  downloadBlobFile(`${safeSlug(title, kind)}-printable.html`, html, "text/html;charset=utf-8");
}
