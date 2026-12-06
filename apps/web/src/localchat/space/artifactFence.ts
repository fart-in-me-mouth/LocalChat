import { msg } from "gt-react";

import { m } from "../../i18n/messages";

const ARTIFACT_KINDS = [
  "page",
  "slides",
  "sheet",
  "image",
  "site",
  "game",
  "code",
  "diagram",
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

const ARTIFACT_KIND_SET = new Set<string>(ARTIFACT_KINDS);

const PREVIEWABLE_PLAIN_LANGUAGES = new Set(["html", "htm", "svg", "mermaid", "mmd"]);

export interface ParsedFenceHeader {
  readonly language: string;
  readonly isArtifact: boolean;
  readonly previewable: boolean;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly id?: string | undefined;
  readonly attrs: Readonly<Record<string, string>>;
}

export interface ParsedArtifactFence {
  readonly id?: string | undefined;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string;
  readonly content: string;
  /** True when the fence carried the explicit `artifact` tag in its info string. */
  readonly explicitArtifact: boolean;
  /** True when the opening fence has not yet received a matching closing fence. */
  readonly streaming: boolean;
  /** True when this block supports live preview in the Artifact split-pane. */
  readonly previewable: boolean;
  readonly startLine: number;
  readonly endLine: number;
}

function isArtifactKind(value: string): value is ArtifactKind {
  return ARTIFACT_KIND_SET.has(value);
}

export function isPreviewableLanguage(language: string): boolean {
  return PREVIEWABLE_PLAIN_LANGUAGES.has(language.trim().toLowerCase());
}

export function inferArtifactKind(language: string, explicitKind?: string | null): ArtifactKind {
  if (explicitKind) {
    const normalized = explicitKind.trim().toLowerCase();
    if (isArtifactKind(normalized)) return normalized;
  }
  const normalizedLang = language.trim().toLowerCase();
  switch (normalizedLang) {
    case "html":
    case "htm":
      return "site";
    case "svg":
      return "image";
    case "mermaid":
    case "mmd":
      return "diagram";
    case "csv":
    case "tsv":
      return "sheet";
    case "md":
    case "markdown":
      return "page";
    case "slides":
    case "deck":
    case "marp":
      return "slides";
    default:
      return "code";
  }
}

function defaultTitleFor(kind: ArtifactKind, language: string): string {
  switch (kind) {
    case "page":
      return m(msg("Untitled Page"));
    case "slides":
      return m(msg("Untitled Slides"));
    case "sheet":
      return m(msg("Untitled Sheet"));
    case "image":
      return language === "svg" ? m(msg("SVG Graphic")) : m(msg("Untitled Image"));
    case "site":
      return m(msg("HTML Preview"));
    case "game":
      return m(msg("Interactive Game"));
    case "diagram":
      return m(msg("Mermaid Diagram"));
    case "code":
      return language ? `${language.toUpperCase()} ${m(msg("Snippet"))}` : m(msg("Code Artifact"));
  }
}

export function parseFenceHeader(info: string): ParsedFenceHeader {
  const trimmed = info.trim();
  const attrs: Record<string, string> = {};
  const bareTokens: string[] = [];

  const tokenRegex = /([A-Za-z0-9_-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))|(\S+)/g;
  for (const match of trimmed.matchAll(tokenRegex)) {
    const key = match[1];
    if (key !== undefined) {
      attrs[key.toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
    } else if (match[5] !== undefined) {
      bareTokens.push(match[5]);
    }
  }

  let language = "";
  let isArtifact = false;
  for (const token of bareTokens) {
    const lower = token.toLowerCase();
    if (lower === "artifact") {
      isArtifact = true;
    } else if (!language) {
      language = lower;
    }
  }

  const kind = inferArtifactKind(language, attrs.kind);
  const id = attrs.id?.trim() || undefined;
  const title = attrs.title?.trim() || id || defaultTitleFor(kind, language);
  const previewable = isArtifact || isPreviewableLanguage(language);

  return {
    language,
    isArtifact,
    previewable,
    kind,
    title,
    ...(id === undefined ? {} : { id }),
    attrs,
  };
}

const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/;

export interface ParseArtifactFencesOptions {
  /** Include plain previewable code fences (`html`, `svg`, `mermaid`) even without `artifact`. Default: true. */
  readonly includePlainPreviewable?: boolean | undefined;
}

/**
 * Parses both streaming (unclosed) and closed fenced artifact blocks from markdown,
 * as well as plain previewable code fences (`html`, `svg`, `mermaid`).
 */
export function parseArtifactFences(
  markdown: string,
  options: ParseArtifactFencesOptions = {},
): ReadonlyArray<ParsedArtifactFence> {
  const includePlainPreviewable = options.includePlainPreviewable ?? true;
  const lines = markdown.split(/\r?\n/);
  const results: ParsedArtifactFence[] = [];

  let openFenceChar: string | null = null;
  let openFenceLen = 0;
  let openStartLine = 0;
  let currentHeader: ParsedFenceHeader | null = null;
  let buffer: string[] = [];

  const emit = (streaming: boolean, endLine: number) => {
    if (!currentHeader) return;
    const include =
      currentHeader.isArtifact || (includePlainPreviewable && currentHeader.previewable);
    if (!include) return;
    results.push({
      ...(currentHeader.id === undefined ? {} : { id: currentHeader.id }),
      kind: currentHeader.kind,
      title: currentHeader.title,
      language: currentHeader.language || (currentHeader.kind === "page" ? "markdown" : "text"),
      content: buffer.join("\n"),
      explicitArtifact: currentHeader.isArtifact,
      streaming,
      previewable: currentHeader.previewable,
      startLine: openStartLine,
      endLine,
    });
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (openFenceChar === null) {
      const match = FENCE_OPEN_RE.exec(line);
      if (!match) continue;
      const marker = match[1]!;
      const info = match[2] ?? "";
      if (marker[0] === "`" && info.includes("`")) continue;
      openFenceChar = marker[0]!;
      openFenceLen = marker.length;
      openStartLine = index;
      currentHeader = parseFenceHeader(info);
      buffer = [];
    } else {
      const closeRe = new RegExp(`^[ ]{0,3}${openFenceChar}{${openFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        emit(false, index);
        openFenceChar = null;
        openFenceLen = 0;
        currentHeader = null;
        buffer = [];
      } else {
        buffer.push(line);
      }
    }
  }

  // Unclosed fence at end of markdown -> streaming draft!
  if (openFenceChar !== null && currentHeader !== null) {
    emit(true, Math.max(openStartLine, lines.length - 1));
  }

  return results;
}

export function findLatestArtifactFence(
  markdown: string,
  options: ParseArtifactFencesOptions = {},
): ParsedArtifactFence | null {
  const fences = parseArtifactFences(markdown, options);
  return fences.length > 0 ? fences[fences.length - 1]! : null;
}
