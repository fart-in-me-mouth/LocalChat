import {
  Code2Icon,
  FileSpreadsheetIcon,
  FileTextIcon,
  Gamepad2Icon,
  GlobeIcon,
  ImageIcon,
  NetworkIcon,
  PresentationIcon,
  type LucideIcon,
} from "lucide-react";

import type { ArtifactKind } from "./artifactFence";

export const ARTIFACT_KIND_ICON: Readonly<Record<ArtifactKind, LucideIcon>> = {
  page: FileTextIcon,
  slides: PresentationIcon,
  sheet: FileSpreadsheetIcon,
  image: ImageIcon,
  site: GlobeIcon,
  game: Gamepad2Icon,
  code: Code2Icon,
  diagram: NetworkIcon,
};

export const ARTIFACT_KIND_BADGE_CLASS: Readonly<Record<ArtifactKind, string>> = {
  page: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  slides: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
  sheet: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  image: "bg-pink-500/12 text-pink-700 dark:text-pink-300",
  site: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  game: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
  code: "bg-slate-500/12 text-slate-700 dark:text-slate-300",
  diagram: "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300",
};

function extensionForArtifact(kind: ArtifactKind, language?: string | null): string {
  const lang = language?.trim().toLowerCase() ?? "";
  switch (kind) {
    case "page":
      return "md";
    case "slides":
      return lang === "html" ? "html" : "md";
    case "sheet":
      return lang === "json" ? "json" : "csv";
    case "image":
      return lang === "png" ? "png" : "svg";
    case "site":
    case "game":
      return "html";
    case "diagram":
      return "mmd";
    case "code":
      if (lang === "typescript" || lang === "ts") return "ts";
      if (lang === "tsx") return "tsx";
      if (lang === "javascript" || lang === "js") return "js";
      if (lang === "jsx") return "jsx";
      if (lang === "python" || lang === "py") return "py";
      if (lang === "json") return "json";
      if (lang === "css") return "css";
      if (lang === "sql") return "sql";
      if (lang === "rust" || lang === "rs") return "rs";
      if (lang === "go") return "go";
      return "txt";
  }
}

export function mimeTypeForArtifact(kind: ArtifactKind, language?: string | null): string {
  const ext = extensionForArtifact(kind, language);
  switch (ext) {
    case "html":
      return "text/html;charset=utf-8";
    case "svg":
      return "image/svg+xml;charset=utf-8";
    case "csv":
      return "text/csv;charset=utf-8";
    case "json":
      return "application/json;charset=utf-8";
    case "md":
      return "text/markdown;charset=utf-8";
    case "png":
      return "image/png";
    default:
      return "text/plain;charset=utf-8";
  }
}

export function safeDownloadFilename(
  title: string,
  kind: ArtifactKind,
  language?: string | null,
): string {
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || kind;
  return `${slug}.${extensionForArtifact(kind, language)}`;
}

/**
 * Triggers a browser download strictly via a Blob URL so desktop CSP (which blocks `data:` URLs)
 * always permits exports.
 */
export function downloadBlobFile(
  filename: string,
  content: string | Blob,
  mimeType = "text/plain;charset=utf-8",
): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
