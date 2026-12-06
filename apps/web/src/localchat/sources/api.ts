import { msg } from "gt-react";
import { useEffect, useState } from "react";

import { m } from "~/i18n/messages";
import { lcFetch, lcPost } from "../api";
import { useLocalChatEvents } from "../events";
import { extractPdfPages, isPdfFile } from "./pdfExtract";

export type SourceOrigin = "upload" | "attachment" | "url" | "drive" | "artifact";
export type SourceStatus = "pending" | "ready" | "failed" | "unsupported";
export type ProjectSpaceAccess = "own" | "all";

export interface SourceFile {
  readonly id: string;
  readonly scope: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly origin: SourceOrigin;
  readonly originRef: string | null;
  readonly path: string | null;
  readonly status: SourceStatus;
  readonly error: string | null;
  readonly chars: number;
  readonly pages: number | null;
  readonly createdAt: string;
}

export interface SourceChunk {
  readonly seq: number;
  readonly page: number | null;
  readonly heading: string | null;
  readonly body: string;
}

export interface SourceSearchHit {
  readonly fileId: string;
  readonly fileName: string;
  readonly mime: string;
  readonly seq: number;
  readonly page: number | null;
  readonly heading: string | null;
  readonly body: string;
  readonly excerpt: string;
  readonly score: number;
}

export interface SourcePreviewResponse {
  readonly file: SourceFile;
  readonly chunks: ReadonlyArray<SourceChunk>;
  readonly nextSeq: number | null;
  readonly totalChunks: number;
}

export interface ProjectMeta {
  readonly id: string;
  readonly isolated: boolean;
  readonly instructions: string;
  readonly icon: string;
  readonly color: string;
  readonly spaceAccess: ProjectSpaceAccess;
}

export interface ProjectFolderSummary {
  readonly id: string;
  readonly parent: string | null;
  readonly title: string;
}

export interface ProjectMetaResponse {
  readonly folder: ProjectFolderSummary | null;
  readonly meta: ProjectMeta;
}

export interface UploadSourcePayload {
  readonly scope: string;
  readonly name: string;
  readonly mime?: string;
  readonly origin?: SourceOrigin;
  readonly originRef?: string | null;
  readonly text?: string;
  readonly dataBase64?: string;
  readonly extractedPages?: ReadonlyArray<{ readonly page: number | null; readonly text: string }>;
}

export interface UpdateProjectMetaPayload {
  readonly scope: string;
  readonly title?: string;
  readonly icon?: string;
  readonly color?: string;
  readonly instructions?: string;
  readonly isolated?: boolean;
  readonly spaceAccess?: ProjectSpaceAccess;
}

export interface UploadProgress {
  readonly stage: "reading" | "extracting" | "uploading";
  readonly percent: number;
  readonly detail?: string;
}

export interface FetchedWebPage {
  readonly url: string;
  readonly title: string;
  readonly mime: string;
  readonly text: string;
  readonly bytes: number;
}

const MAX_INLINE_PDF_BINARY_BYTES = 14 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "mdx",
  "json",
  "jsonl",
  "csv",
  "tsv",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "tsx",
  "py",
  "rb",
  "rs",
  "go",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "sql",
  "yaml",
  "yml",
  "toml",
  "ini",
  "log",
  "svg",
  "tex",
  "rst",
  "graphql",
  "proto",
]);

function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function isPlainTextFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime === "application/yaml" ||
    mime === "application/x-yaml" ||
    mime === "image/svg+xml"
  ) {
    return true;
  }
  return TEXT_EXTENSIONS.has(fileExtension(file.name));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const json = (await response.json()) as { readonly error?: unknown };
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error;
  } catch {
    // Response may not be JSON.
  }
  return fallback;
}

async function listSources(scope: string): Promise<ReadonlyArray<SourceFile>> {
  const response = await lcFetch(`/api/localchat/sources?scope=${encodeURIComponent(scope)}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not load project sources."));
  }
  const data = (await response.json()) as { readonly files: ReadonlyArray<SourceFile> };
  return data.files;
}

export async function uploadSource(payload: UploadSourcePayload): Promise<SourceFile> {
  const response = await lcPost("/api/localchat/sources/upload", payload);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not upload source."));
  }
  const data = (await response.json()) as { readonly file: SourceFile };
  return data.file;
}

export async function uploadFileToSources(
  scope: string,
  file: File,
  onProgress?: (progress: UploadProgress) => void,
): Promise<SourceFile> {
  const mime = file.type || (isPdfFile(file) ? "application/pdf" : "application/octet-stream");

  if (isPdfFile(file)) {
    onProgress?.({ stage: "extracting", percent: 5 });
    const extractedPages = await extractPdfPages(file, ({ currentPage, totalPages, percent }) => {
      onProgress?.({
        stage: "extracting",
        percent: Math.min(85, Math.max(5, Math.round(percent * 0.85))),
        detail: `${currentPage}/${totalPages}`,
      });
    });

    let dataBase64: string | undefined;
    if (file.size <= MAX_INLINE_PDF_BINARY_BYTES) {
      dataBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
    }

    onProgress?.({ stage: "uploading", percent: 92 });
    const uploaded = await uploadSource({
      scope,
      name: file.name,
      mime: "application/pdf",
      origin: "upload",
      extractedPages,
      ...(dataBase64 !== undefined ? { dataBase64 } : {}),
    });
    onProgress?.({ stage: "uploading", percent: 100 });
    return uploaded;
  }

  onProgress?.({ stage: "reading", percent: 25 });
  if (isPlainTextFile(file)) {
    const text = await file.text();
    onProgress?.({ stage: "uploading", percent: 75 });
    const uploaded = await uploadSource({
      scope,
      name: file.name,
      mime,
      origin: "upload",
      text,
    });
    onProgress?.({ stage: "uploading", percent: 100 });
    return uploaded;
  }

  const buffer = await file.arrayBuffer();
  const dataBase64 = bytesToBase64(new Uint8Array(buffer));
  onProgress?.({ stage: "uploading", percent: 75 });
  const uploaded = await uploadSource({
    scope,
    name: file.name,
    mime,
    origin: "upload",
    dataBase64,
  });
  onProgress?.({ stage: "uploading", percent: 100 });
  return uploaded;
}

export async function deleteSources(
  ids: ReadonlyArray<string>,
): Promise<{ readonly removed: number }> {
  const response = await lcPost("/api/localchat/sources/delete", { ids });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not delete sources."));
  }
  return (await response.json()) as { readonly removed: number };
}

export async function readSourcePreview(params: {
  readonly fileId: string;
  readonly page?: number;
  readonly seq?: number;
  readonly count?: number;
}): Promise<SourcePreviewResponse> {
  const search = new URLSearchParams({ fileId: params.fileId });
  if (params.page !== undefined) search.set("page", String(params.page));
  if (params.seq !== undefined) search.set("seq", String(params.seq));
  if (params.count !== undefined) search.set("count", String(params.count));
  const response = await lcFetch(`/api/localchat/sources/read?${search.toString()}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not read source preview."));
  }
  return (await response.json()) as SourcePreviewResponse;
}

async function getProjectMeta(scope: string): Promise<ProjectMetaResponse> {
  const response = await lcFetch(
    `/api/localchat/sources/project-meta?scope=${encodeURIComponent(scope)}`,
  );
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not load project settings."));
  }
  return (await response.json()) as ProjectMetaResponse;
}

export async function updateProjectMeta(payload: UpdateProjectMetaPayload): Promise<ProjectMeta> {
  const response = await lcPost("/api/localchat/sources/project-meta", payload);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not save project settings."));
  }
  const data = (await response.json()) as { readonly meta: ProjectMeta };
  return data.meta;
}

export async function fetchWebPage(url: string): Promise<FetchedWebPage> {
  const response = await lcPost("/api/localchat/plugins/fetch-url", { url });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "Could not fetch web page."));
  }
  return (await response.json()) as FetchedWebPage;
}

export function useProjectSources(scope: string) {
  const [files, setFiles] = useState<ReadonlyArray<SourceFile>>([]);
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const next = await listSources(scope);
      setFiles(next);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : m(msg("Could not load project sources.")));
    } finally {
      setLoadedScope(scope);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads initial project sources whenever the active scope changes.
  useEffect(() => {
    let active = true;
    void listSources(scope)
      .then((next) => {
        if (!active) return;
        setFiles(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(
          cause instanceof Error ? cause.message : m(msg("Could not load project sources.")),
        );
      })
      .finally(() => {
        if (active) setLoadedScope(scope);
      });
    return () => {
      active = false;
    };
  }, [scope]);

  useLocalChatEvents("sources", () => {
    void refresh();
  });

  return { files, loading: loadedScope !== scope, error, refresh };
}

export function useProjectMeta(scope: string) {
  const [folder, setFolder] = useState<ProjectFolderSummary | null>(null);
  const [meta, setMeta] = useState<ProjectMeta>({
    id: scope,
    isolated: false,
    instructions: "",
    icon: "",
    color: "",
    spaceAccess: "all",
  });
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    if (!scope) return;
    try {
      const next = await getProjectMeta(scope);
      setFolder(next.folder);
      setMeta(next.meta);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : m(msg("Could not load project settings.")));
    } finally {
      setLoadedScope(scope);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads project metadata whenever the active project scope changes.
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const load = () => {
      void getProjectMeta(scope)
        .then((next) => {
          if (!active) return;
          setFolder(next.folder);
          setMeta(next.meta);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (!active) return;
          setError(
            cause instanceof Error ? cause.message : m(msg("Could not load project settings.")),
          );
        })
        .finally(() => {
          if (active) setLoadedScope(scope);
        });
    };
    load();
    window.addEventListener("localchat:folders-changed", load);
    return () => {
      active = false;
      window.removeEventListener("localchat:folders-changed", load);
    };
  }, [scope]);

  useLocalChatEvents("library", () => {
    void refresh();
  });

  return { folder, meta, loading: loadedScope !== scope, error, refresh, setMeta };
}
