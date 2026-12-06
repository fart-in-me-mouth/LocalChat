import { lcFetch, lcPost } from "../api";
import { downloadBlobFile } from "../space/artifactMeta";

export interface SpaceTargetResult {
  readonly artifactId: string;
  readonly title: string;
}

export interface LinkedSpaceTarget {
  readonly artifactId: string;
  readonly title: string;
}

const SPACE_TARGET_MARKER = "---\nLiving Space Page Target:";
const SPACE_TARGET_REGEX =
  /\n*---\nLiving Space Page Target:\s*"([^"]+)"\s*\(artifact_id:\s*([a-zA-Z0-9_-]+)\)[\s\S]*$/;

export async function createScheduledSpaceTarget(input: {
  readonly title: string;
  readonly initialBody?: string | undefined;
}): Promise<SpaceTargetResult> {
  const response = await lcPost("/api/localchat/scheduled/space-target", input);
  const payload = (await response.json().catch(() => null)) as
    | (SpaceTargetResult & { readonly error?: string })
    | null;
  if (!response.ok || !payload?.artifactId) {
    throw new Error(payload?.error || `Failed to create Space page (${response.status})`);
  }
  return {
    artifactId: payload.artifactId,
    title: payload.title,
  };
}

export function extractLinkedSpaceTarget(prompt: string): LinkedSpaceTarget | null {
  const match = SPACE_TARGET_REGEX.exec(prompt);
  if (!match?.[1] || !match[2]) return null;
  return {
    title: match[1].trim(),
    artifactId: match[2].trim(),
  };
}

export function stripLinkedSpaceTarget(prompt: string): string {
  const idx = prompt.indexOf(SPACE_TARGET_MARKER);
  if (idx === -1) return prompt.trim();
  return prompt.slice(0, idx).trim();
}

export function appendLinkedSpaceTarget(prompt: string, target: LinkedSpaceTarget): string {
  const base = stripLinkedSpaceTarget(prompt);
  const safeTitle = target.title.replaceAll('"', "'").trim() || "Scheduled Briefing";
  const directive = [
    `${SPACE_TARGET_MARKER} "${safeTitle}" (artifact_id: ${target.artifactId})`,
    `After completing the task, update this living Space page (artifact id \`${target.artifactId}\`) using \`lc_artifact_patch\` or by outputting a fenced block starting with \`\`\`markdown artifact id="${target.artifactId}" kind="page" title="${safeTitle}" so the page always reflects the latest update.`,
  ].join("\n");
  return base ? `${base}\n\n${directive}` : directive;
}

export async function downloadProjectExport(
  scope: string,
  format: "markdown" | "zip",
): Promise<void> {
  const params = new URLSearchParams({ scope, format });
  const response = await lcFetch(`/api/localchat/scheduled/export-project?${params.toString()}`);
  if (!response.ok) {
    const errPayload = (await response.json().catch(() => null)) as {
      readonly error?: string;
    } | null;
    throw new Error(errPayload?.error || `Export failed (${response.status})`);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const filenameMatch = /filename="([^"]+)"/i.exec(disposition);
  const fallbackName = format === "zip" ? "project-export.zip" : "project-export.md";
  const filename = filenameMatch?.[1] || fallbackName;
  downloadBlobFile(filename, blob, blob.type || undefined);
}
