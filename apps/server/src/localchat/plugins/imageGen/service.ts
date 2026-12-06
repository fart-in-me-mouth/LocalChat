// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- sha256/UUID, AbortController timeout, and optional ephemeral codex CLI invocation.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { localChatVault } from "@t3tools/provider-core/server/localChatMode";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as ServerConfig from "../../../config.ts";
import { createArtifact } from "../../../persistence/LocalChatArtifacts.ts";
import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import type * as LocalChatEvents from "../../LocalChatEvents.ts";
import type * as LocalChatSecrets from "../../LocalChatSecrets.ts";

export const IMAGE_GEN_PLUGIN_ID = "image-gen";
export const IMAGE_GEN_SECRET_NAME = "plugin-image-gen";
export const IMAGE_ARTIFACTS_DIR_NAME = "localchat-artifacts";
export const IMAGE_BLOB_ROUTE_PATH = "/api/localchat/plugins/image-blob";
export const IMAGE_GEN_BACKENDS = ["openai", "gemini", "codex-subscription"] as const;
export const IMAGE_GEN_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;

const IMAGE_GEN_TIMEOUT_MS = 90_000;
const MAX_GENERATED_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_GEMINI_IMAGEN_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict";
const SAFE_ARTIFACT_ID = /^[A-Za-z0-9._-]+$/;
const encodeJson = (value: unknown) => JSON.stringify(value);

export type ImageGenBackend = (typeof IMAGE_GEN_BACKENDS)[number];
export type ImageGenSize = (typeof IMAGE_GEN_SIZES)[number];

export class ImageGenError extends Schema.TaggedError<ImageGenError>()("ImageGenError", {
  code: Schema.Literals([
    "not_configured",
    "opt_in_required",
    "vault_denied",
    "isolated_denied",
    "api_error",
    "invalid_response",
    "storage_error",
  ]),
  message: Schema.String,
}) {}

const isImageGenError = Schema.is(ImageGenError);

export type CodexImageGenerator = (input: {
  readonly prompt: string;
  readonly size: ImageGenSize;
}) => Promise<Uint8Array>;

export interface ImageGenRuntimeDeps {
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly codexGenerate?: CodexImageGenerator | undefined;
  readonly openaiEndpoint?: string | undefined;
  readonly geminiEndpoint?: string | undefined;
}

export interface GenerateImageInput {
  readonly prompt: string;
  readonly size?: ImageGenSize | undefined;
  readonly title?: string | undefined;
  readonly threadId: string;
  readonly scope: string;
  readonly isolated: boolean;
}

export interface GeneratedImageResult {
  readonly artifactId: string;
  readonly title: string;
  readonly backend: ImageGenBackend;
  readonly bytes: number;
  readonly sha256: string;
  readonly imageUrl: string;
  readonly markdown: string;
}

export function normalizeImageGenBackend(raw: unknown): ImageGenBackend {
  if (raw === "gemini") return "gemini";
  if (raw === "codex-subscription" || raw === "chatgpt") return "codex-subscription";
  return "openai";
}

function sizeToGeminiAspectRatio(size: ImageGenSize): string {
  if (size === "1536x1024") return "4:3";
  if (size === "1024x1536") return "3:4";
  return "1:1";
}

function defaultTitleForPrompt(prompt: string): string {
  const compact = prompt.replace(/\s+/g, " ").trim();
  if (!compact) return "Generated Image";
  return compact.length > 72 ? `${compact.slice(0, 71).trimEnd()}…` : compact;
}

function escapeMarkdownAlt(text: string): string {
  return (
    text
      .replace(/[\r\n]+/g, " ")
      .replace(/([[\]])/g, "\\$1")
      .trim() || "Generated Image"
  );
}

/**
 * Validates an artifact ID and resolves its PNG path strictly inside `<stateDir>/localchat-artifacts`.
 * Returns `null` if the ID or blob path attempts path traversal or escapes the artifact directory.
 */
export function resolveSafeImageBlobPath(
  pathSvc: Path.Path,
  stateDir: string,
  artifactId: string,
  blob: string | null | undefined,
): string | null {
  const trimmedId = artifactId.trim();
  if (
    !trimmedId ||
    trimmedId === "." ||
    trimmedId === ".." ||
    trimmedId.includes("..") ||
    trimmedId.includes("/") ||
    trimmedId.includes("\\") ||
    !SAFE_ARTIFACT_ID.test(trimmedId)
  ) {
    return null;
  }

  const artifactsRoot = pathSvc.resolve(stateDir, IMAGE_ARTIFACTS_DIR_NAME);
  let candidate: string;

  if (typeof blob === "string" && blob.trim().length > 0) {
    const rawBlob = blob.trim();
    if (rawBlob.includes("\0")) return null;
    if (pathSvc.isAbsolute(rawBlob)) {
      candidate = pathSvc.resolve(rawBlob);
    } else if (
      rawBlob.startsWith(`${IMAGE_ARTIFACTS_DIR_NAME}/`) ||
      rawBlob.startsWith(`${IMAGE_ARTIFACTS_DIR_NAME}\\`)
    ) {
      candidate = pathSvc.resolve(stateDir, rawBlob);
    } else {
      candidate = pathSvc.resolve(artifactsRoot, rawBlob);
    }
  } else {
    candidate = pathSvc.resolve(artifactsRoot, `${trimmedId}.png`);
  }

  const rel = pathSvc.relative(artifactsRoot, candidate);
  if (
    !rel ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith(`..${pathSvc.sep}`) ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    pathSvc.isAbsolute(rel)
  ) {
    return null;
  }

  return candidate;
}

function extractApiError(payload: unknown, fallback: string): string {
  if (typeof payload === "object" && payload !== null) {
    const obj = payload as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error.trim();
    if (
      typeof obj.error === "object" &&
      obj.error !== null &&
      typeof obj.error.message === "string" &&
      obj.error.message.trim()
    ) {
      return obj.error.message.trim();
    }
    if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
  }
  return fallback;
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; ok: boolean; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let data: unknown = null;
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: response.status, ok: response.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

async function generateWithOpenAi(
  apiKey: string,
  prompt: string,
  size: ImageGenSize,
  deps: ImageGenRuntimeDeps,
): Promise<Uint8Array> {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const endpoint = deps.openaiEndpoint ?? "https://api.openai.com/v1/images/generations";

  const res = await fetchJsonWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt,
        size,
        n: 1,
      }),
    },
    IMAGE_GEN_TIMEOUT_MS,
  );

  if (!res.ok) {
    throw new ImageGenError({
      code: "api_error",
      message: `OpenAI image generation failed (${res.status}): ${extractApiError(res.data, "Request failed.")}`,
    });
  }

  const parsed = res.data as { data?: ReadonlyArray<{ b64_json?: unknown }> } | null;
  const b64 = parsed?.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || !b64.trim()) {
    throw new ImageGenError({
      code: "invalid_response",
      message: "OpenAI image response did not contain base64 image data.",
    });
  }

  const bytes = Buffer.from(b64, "base64");
  if (bytes.byteLength === 0) {
    throw new ImageGenError({
      code: "invalid_response",
      message: "OpenAI returned an empty image payload.",
    });
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function generateWithGemini(
  apiKey: string,
  prompt: string,
  size: ImageGenSize,
  configuredEndpoint: string | undefined,
  deps: ImageGenRuntimeDeps,
): Promise<Uint8Array> {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const endpoint = deps.geminiEndpoint ?? configuredEndpoint ?? DEFAULT_GEMINI_IMAGEN_ENDPOINT;

  const res = await fetchJsonWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: {
          sampleCount: 1,
          aspectRatio: sizeToGeminiAspectRatio(size),
          outputOptions: { mimeType: "image/png" },
        },
      }),
    },
    IMAGE_GEN_TIMEOUT_MS,
  );

  if (!res.ok) {
    throw new ImageGenError({
      code: "api_error",
      message: `Gemini Imagen failed (${res.status}): ${extractApiError(res.data, "Request failed.")}`,
    });
  }

  const parsed = res.data as {
    predictions?: ReadonlyArray<{ bytesBase64Encoded?: unknown }>;
  } | null;
  const b64 = parsed?.predictions?.[0]?.bytesBase64Encoded;
  if (typeof b64 !== "string" || !b64.trim()) {
    throw new ImageGenError({
      code: "invalid_response",
      message: "Gemini Imagen response did not contain base64 PNG data.",
    });
  }

  const bytes = Buffer.from(b64, "base64");
  if (bytes.byteLength === 0) {
    throw new ImageGenError({
      code: "invalid_response",
      message: "Gemini Imagen returned an empty image payload.",
    });
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Isolated ephemeral `codex exec` fallback when no server-injected `codexGenerate` callback is
 * provided. Fails with an actionable message if the Codex CLI is not installed or signed in.
 */
async function defaultCodexSubscriptionGenerate(input: {
  readonly prompt: string;
  readonly size: ImageGenSize;
}): Promise<Uint8Array> {
  const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lc-codex-img-"));
  const outPath = NodePath.join(tmpDir, "output.png");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        "codex",
        [
          "exec",
          "--skip-git-repo-check",
          // The prompt is model-written. Whatever the user's own Codex config allows, this run
          // may write only its scratch folder and gets no web search, memory, apps or sub-agents.
          "--sandbox",
          "workspace-write",
          "-c",
          'web_search="disabled"',
          "-c",
          "features.memories=false",
          "-c",
          "features.apps=false",
          "-c",
          "features.multi_agent=false",
          `Generate a ${input.size} PNG image for the following prompt and save it to ${outPath}: ${input.prompt}`,
        ],
        {
          cwd: tmpDir,
          timeout: IMAGE_GEN_TIMEOUT_MS,
          maxBuffer: 256 * 1024,
          windowsHide: true,
        },
        (error) => {
          if (error !== null) {
            const errno = error as NodeJS.ErrnoException;
            if (errno.code === "ENOENT") {
              reject(
                new ImageGenError({
                  code: "not_configured",
                  message:
                    "Codex CLI is not installed or not in PATH. Sign in to ChatGPT / Codex CLI or switch to an OpenAI or Gemini API key in Plugins -> Image Generation.",
                }),
              );
              return;
            }
            // Codex's own output can quote local files; it is logged nowhere and never returned.
            reject(
              new ImageGenError({
                code: "api_error",
                message:
                  "ChatGPT Subscription image generation failed. Make sure Codex CLI is signed in (`codex login`).",
              }),
            );
            return;
          }
          resolve();
        },
      );
      child.on("error", (err) => {
        reject(
          new ImageGenError({
            code: "not_configured",
            message: `Could not launch Codex CLI: ${err.message}`,
          }),
        );
      });
    });

    const data = await NodeFSP.readFile(outPath).catch(() => null);
    if (data === null || data.byteLength === 0) {
      throw new ImageGenError({
        code: "invalid_response",
        message:
          "ChatGPT Subscription backend did not produce a PNG file. Verify Codex CLI sign-in or use an OpenAI/Gemini API key.",
      });
    }
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } finally {
    await NodeFSP.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Upserts the `image-gen` row in `lc_plugins` cleanly. */
export const saveImageGenPluginRow = Effect.fn("ImageGen.saveImageGenPluginRow")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly enabled: boolean;
    readonly status: "setup" | "ready" | "error";
    readonly config: Readonly<Record<string, unknown>>;
    readonly error: string | null;
  },
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const enabledFlag = input.enabled ? 1 : 0;
  const configJson = encodeJson(input.config);
  yield* sql`INSERT INTO lc_plugins(id, kind, enabled, status, config, secret, account, error, updated_at)
    VALUES(${IMAGE_GEN_PLUGIN_ID}, 'builtin', ${enabledFlag}, ${input.status}, ${configJson}, ${IMAGE_GEN_SECRET_NAME}, NULL, ${input.error}, ${now})
    ON CONFLICT(id) DO UPDATE SET
      enabled=excluded.enabled,
      status=excluded.status,
      config=excluded.config,
      secret=excluded.secret,
      error=excluded.error,
      updated_at=excluded.updated_at`;
});

/**
 * Generates a PNG image via the configured backend (`openai`, `gemini`, or `codex-subscription`),
 * writes it to `<stateDir>/localchat-artifacts/<artifactId>.png`, creates a real `'image'`
 * artifact with exact PNG `bytes` and `sha256`, and publishes `{ topic: "artifacts", id }`.
 */
export const generateImage = Effect.fn("ImageGen.generateImage")(function* (
  services: {
    readonly sql: SqlClient.SqlClient;
    readonly secrets: LocalChatSecrets.LocalChatSecrets["Service"];
    readonly events: LocalChatEvents.LocalChatEvents["Service"];
    readonly config: ServerConfig.ServerConfig["Service"];
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
  },
  input: GenerateImageInput,
  deps: ImageGenRuntimeDeps = {},
) {
  const { sql, secrets, events, config, fs, path } = services;

  if (localChatVault) {
    return yield* new ImageGenError({
      code: "vault_denied",
      message: "Image generation is disabled in Vault mode because it requires network access.",
    });
  }
  if (input.isolated) {
    return yield* new ImageGenError({
      code: "isolated_denied",
      message: "Image generation is disabled in project-only spaces.",
    });
  }

  const plugin = yield* getPlugin(sql, secrets, IMAGE_GEN_PLUGIN_ID).pipe(
    Effect.mapError(
      (err) =>
        new ImageGenError({
          code: "not_configured",
          message: err.message,
        }),
    ),
  );

  const backend = normalizeImageGenBackend(plugin.config.backend ?? plugin.config.provider);
  const size: ImageGenSize = input.size ?? "1024x1024";
  const title = (input.title?.trim() || defaultTitleForPrompt(input.prompt)).slice(0, 120);

  let pngBytes: Uint8Array;
  if (backend === "codex-subscription") {
    if (plugin.config.optInConfirmed !== true) {
      return yield* new ImageGenError({
        code: "opt_in_required",
        message:
          "ChatGPT Subscription image generation requires explicit opt-in in Plugins -> Image Generation.",
      });
    }
    const runner = deps.codexGenerate ?? defaultCodexSubscriptionGenerate;
    pngBytes = yield* Effect.tryPromise({
      try: () => runner({ prompt: input.prompt, size }),
      catch: (err) =>
        isImageGenError(err)
          ? err
          : new ImageGenError({
              code: "api_error",
              message:
                err instanceof Error ? err.message : "ChatGPT Subscription generation failed.",
            }),
    });
  } else {
    const secretOpt = yield* secrets.get(IMAGE_GEN_SECRET_NAME);
    const apiKey = Option.getOrUndefined(Option.map(secretOpt, (s) => Redacted.value(s).trim()));
    if (!apiKey) {
      return yield* new ImageGenError({
        code: "not_configured",
        message: `Image Generation (${backend === "gemini" ? "Google Gemini" : "OpenAI"}) is not configured yet. Add an API key in Plugins -> Image Generation.`,
      });
    }
    const customGeminiUrl =
      typeof plugin.config.geminiEndpoint === "string" &&
      plugin.config.geminiEndpoint.startsWith("https://")
        ? plugin.config.geminiEndpoint
        : undefined;

    pngBytes = yield* Effect.tryPromise({
      try: () =>
        backend === "gemini"
          ? generateWithGemini(apiKey, input.prompt, size, customGeminiUrl, deps)
          : generateWithOpenAi(apiKey, input.prompt, size, deps),
      catch: (err) => {
        if (isImageGenError(err)) return err;
        if (err instanceof Error && err.name === "AbortError") {
          return new ImageGenError({
            code: "api_error",
            message: "Image generation request timed out. Please try again.",
          });
        }
        return new ImageGenError({
          code: "api_error",
          message: err instanceof Error ? err.message : "Image generation request failed.",
        });
      },
    });
  }

  if (pngBytes.byteLength === 0 || pngBytes.byteLength > MAX_GENERATED_IMAGE_BYTES) {
    return yield* new ImageGenError({
      code: "invalid_response",
      message: `Generated image size (${pngBytes.byteLength} bytes) is invalid.`,
    });
  }

  const artifactId = NodeCrypto.randomUUID();
  const artifactsDir = path.join(config.stateDir, IMAGE_ARTIFACTS_DIR_NAME);
  const blobRelPath = `${IMAGE_ARTIFACTS_DIR_NAME}/${artifactId}.png`;
  const diskPath = path.join(artifactsDir, `${artifactId}.png`);
  const sha256 = NodeCrypto.createHash("sha256").update(pngBytes).digest("hex");
  const bytes = pngBytes.byteLength;

  yield* fs.makeDirectory(artifactsDir, { recursive: true }).pipe(
    Effect.andThen(fs.writeFile(diskPath, pngBytes)),
    Effect.mapError(
      (err) =>
        new ImageGenError({
          code: "storage_error",
          message: `Could not persist generated image to disk: ${err.message}`,
        }),
    ),
  );

  // Store in Space scope ("") for non-isolated chats so it appears in Space -> Images.
  const artifactScope = input.isolated ? input.scope : "";
  yield* createArtifact(sql, {
    id: artifactId,
    scope: artifactScope,
    kind: "image",
    title,
    language: "png",
    body: null,
    blob: blobRelPath,
    author: "model",
    thread: input.threadId,
  }).pipe(
    Effect.andThen(
      sql`UPDATE lc_artifact_versions SET bytes=${bytes}, sha256=${sha256} WHERE artifact=${artifactId} AND seq=1`,
    ),
    Effect.mapError(
      (err) =>
        new ImageGenError({
          code: "storage_error",
          message: `Could not save image artifact metadata: ${err.message}`,
        }),
    ),
  );

  yield* events.publish({ topic: "artifacts", id: artifactId });

  const imageUrl = `${IMAGE_BLOB_ROUTE_PATH}?id=${encodeURIComponent(artifactId)}`;
  const markdown = `![${escapeMarkdownAlt(title)}](${imageUrl})`;

  return {
    artifactId,
    title,
    backend,
    bytes,
    sha256,
    imageUrl,
    markdown,
  } satisfies GeneratedImageResult;
});
