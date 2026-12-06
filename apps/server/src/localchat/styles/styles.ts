// @effect-diagnostics nodeBuiltinImport:off -- synchronous randomUUID for custom style IDs and atomic temp filenames.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpServerResponse } from "effect/http";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";

import * as ServerConfig from "../../config.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { localChatRoute, readBody } from "../http/guard.ts";

const DEFAULT_RESPONSE_STYLE_ID = "normal";
export const STYLES_FILENAME = "localchat-styles.json";
export const MAX_CUSTOM_RESPONSE_STYLES = 20;
const MAX_STYLE_NAME_CHARS = 80;
const MAX_STYLE_DESCRIPTION_CHARS = 200;
export const MAX_STYLE_INSTRUCTION_CHARS = 2000;

export interface ResponseStyle {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instruction: string;
}

export interface ResponseStylesState {
  readonly activeId: string;
  readonly custom: ReadonlyArray<ResponseStyle>;
}

export interface UpsertCustomStyleInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  readonly instruction: string;
}

export class ResponseStyleError extends Schema.TaggedError<ResponseStyleError>()(
  "ResponseStyleError",
  {
    code: Schema.Literals(["invalid_input", "not_found", "limit_exceeded", "storage_unavailable"]),
    message: Schema.String,
  },
) {}

export const BUILTIN_RESPONSE_STYLES: ReadonlyArray<ResponseStyle> = [
  {
    id: "normal",
    name: "Normal",
    description: "Balanced, natural replies",
    instruction: "",
  },
  {
    id: "concise",
    name: "Concise",
    description: "Short, direct answers with minimal filler",
    instruction:
      "Respond concisely and directly. Skip filler, throat-clearing, and repetition; prefer tight sentences or brief bullet points.",
  },
  {
    id: "explanatory",
    name: "Explanatory",
    description: "Clear step-by-step explanations with examples",
    instruction:
      "Explain concepts clearly step by step. Break down the reasoning, define key terms when helpful, and include concrete examples.",
  },
  {
    id: "formal",
    name: "Formal",
    description: "Polished, structured professional tone",
    instruction:
      "Use a polished, structured professional tone. Organize replies clearly, avoid slang and casual contractions, and keep phrasing precise.",
  },
  {
    id: "socratic",
    name: "Socratic / Tutor",
    description: "Guide understanding with questions and structured hints",
    instruction:
      "Act as a thoughtful tutor. Guide the user's understanding with focused questions and structured hints step by step, rather than giving everything away at once unless they explicitly ask for the full answer.",
  },
];

const BUILTIN_STYLE_MAP: ReadonlyMap<string, ResponseStyle> = new Map(
  BUILTIN_RESPONSE_STYLES.map((style) => [style.id, style]),
);

// Matches the credential guard in LocalChatLibrary.ts so secrets never persist into style presets.
const SENSITIVE_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{18,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[a-z\d._-]{15,})/i;

const isSensitiveText = (value: string): boolean => SENSITIVE_PATTERN.test(value);

const isResponseStyleError = Schema.is(ResponseStyleError);

const failStyle = (
  code: "invalid_input" | "not_found" | "limit_exceeded" | "storage_unavailable",
  message: string,
) => Effect.fail(new ResponseStyleError({ code, message }));

const DEFAULT_STATE: ResponseStylesState = {
  activeId: DEFAULT_RESPONSE_STYLE_ID,
  custom: [],
};

const PersistedStyleSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  instruction: Schema.String,
});

const PersistedStylesStateSchema = Schema.Struct({
  activeId: Schema.String,
  custom: Schema.Array(PersistedStyleSchema),
});

const encodeStylesJson = Schema.encodeEffect(fromJsonStringPretty(PersistedStylesStateSchema));
const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const resolveStateDir = Effect.fn("LocalChatStyles.resolveStateDir")(function* (
  explicitStateDir?: string,
) {
  if (explicitStateDir !== undefined && explicitStateDir.trim().length > 0) {
    return explicitStateDir;
  }
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  return Option.isSome(config) ? config.value.stateDir : undefined;
});

const normalizePersistedState = (raw: unknown): ResponseStylesState => {
  if (typeof raw !== "object" || raw === null) return DEFAULT_STATE;
  const record = raw as Record<string, unknown>;
  const rawCustom = Array.isArray(record.custom) ? record.custom : [];
  const custom: ResponseStyle[] = [];
  const seenIds = new Set<string>(BUILTIN_STYLE_MAP.keys());

  for (const item of rawCustom) {
    if (custom.length >= MAX_CUSTOM_RESPONSE_STYLES) break;
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const description = typeof entry.description === "string" ? entry.description.trim() : "";
    const instruction = typeof entry.instruction === "string" ? entry.instruction.trim() : "";
    if (!id || id.length > 100 || seenIds.has(id)) continue;
    if (!name || name.length > MAX_STYLE_NAME_CHARS) continue;
    if (description.length > MAX_STYLE_DESCRIPTION_CHARS) continue;
    if (!instruction || instruction.length > MAX_STYLE_INSTRUCTION_CHARS) continue;
    if (isSensitiveText(name) || isSensitiveText(description) || isSensitiveText(instruction)) {
      continue;
    }
    seenIds.add(id);
    custom.push({ id, name, description, instruction });
  }

  const rawActiveId = typeof record.activeId === "string" ? record.activeId.trim() : "";
  const activeId =
    rawActiveId.length > 0 && seenIds.has(rawActiveId) ? rawActiveId : DEFAULT_RESPONSE_STYLE_ID;

  return { activeId, custom };
};

const writeResponseStylesAtomically = Effect.fn("LocalChatStyles.writeResponseStylesAtomically")(
  function* (state: ResponseStylesState, explicitStateDir?: string) {
    const stateDir = yield* resolveStateDir(explicitStateDir);
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    const pathOpt = yield* Effect.serviceOption(Path.Path);
    if (stateDir === undefined || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
      return yield* failStyle("storage_unavailable", "Response styles storage is unavailable.");
    }
    const fs = fsOpt.value;
    const path = pathOpt.value;
    const targetPath = path.join(stateDir, STYLES_FILENAME);
    const tempPath = path.join(stateDir, `.${STYLES_FILENAME}.${NodeCrypto.randomUUID()}.tmp`);
    const encoded = yield* encodeStylesJson({
      activeId: state.activeId,
      custom: state.custom,
    }).pipe(
      Effect.mapError(
        () =>
          new ResponseStyleError({
            code: "storage_unavailable",
            message: "Could not encode response styles.",
          }),
      ),
    );
    const payload = `${encoded}\n`;

    yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(tempPath, payload)),
      Effect.andThen(fs.rename(tempPath, targetPath)),
      Effect.tapError(() => fs.remove(tempPath, { force: true }).pipe(Effect.ignore)),
      Effect.mapError(
        () =>
          new ResponseStyleError({
            code: "storage_unavailable",
            message: "Could not save response styles.",
          }),
      ),
    );
  },
);

const publishStylesChanged = Effect.fn("LocalChatStyles.publishStylesChanged")(function* (
  id?: string,
) {
  const eventsOpt = yield* Effect.serviceOption(LocalChatEvents.LocalChatEvents);
  if (Option.isSome(eventsOpt)) {
    yield* eventsOpt.value.publish(
      id !== undefined ? { topic: "styles", id } : { topic: "styles" },
    );
  }
});

/** Reads `<stateDir>/localchat-styles.json` safely, falling back to `{ activeId: "normal", custom: [] }`. */
export const loadResponseStyles = Effect.fn("LocalChatStyles.loadResponseStyles")(function* (
  explicitStateDir?: string,
) {
  const stateDir = yield* resolveStateDir(explicitStateDir);
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  if (stateDir === undefined || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
    return DEFAULT_STATE;
  }
  const filePath = pathOpt.value.join(stateDir, STYLES_FILENAME);
  const rawText = yield* fsOpt.value
    .readFileString(filePath)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (rawText === undefined) return DEFAULT_STATE;
  const parsed = yield* decodeUnknownJson(rawText).pipe(Effect.orElseSucceed(() => undefined));
  return normalizePersistedState(parsed);
});

/** Sets the active response style (built-in or custom) and publishes `{ topic: "styles" }`. */
export const setActiveResponseStyle = Effect.fn("LocalChatStyles.setActiveResponseStyle")(
  function* (id: string, explicitStateDir?: string) {
    const trimmedId = id.trim();
    if (!trimmedId || trimmedId.length > 100) {
      return yield* failStyle("invalid_input", "Choose a valid response style.");
    }
    const current = yield* loadResponseStyles(explicitStateDir);
    const exists =
      BUILTIN_STYLE_MAP.has(trimmedId) || current.custom.some((style) => style.id === trimmedId);
    if (!exists) {
      return yield* failStyle("not_found", "Response style not found.");
    }
    const next: ResponseStylesState = {
      activeId: trimmedId,
      custom: current.custom,
    };
    yield* writeResponseStylesAtomically(next, explicitStateDir);
    yield* publishStylesChanged(trimmedId);
    return next;
  },
);

/** Creates or updates a custom response style and publishes `{ topic: "styles" }`. */
export const upsertCustomResponseStyle = Effect.fn("LocalChatStyles.upsertCustomResponseStyle")(
  function* (input: UpsertCustomStyleInput, explicitStateDir?: string) {
    const name = input.name.trim();
    const description = input.description?.trim() ?? "";
    const instruction = input.instruction.trim();
    const requestedId = input.id?.trim();

    if (!name || name.length > MAX_STYLE_NAME_CHARS) {
      return yield* failStyle(
        "invalid_input",
        `Style name must be between 1 and ${MAX_STYLE_NAME_CHARS} characters.`,
      );
    }
    if (description.length > MAX_STYLE_DESCRIPTION_CHARS) {
      return yield* failStyle(
        "invalid_input",
        `Style description must be ${MAX_STYLE_DESCRIPTION_CHARS} characters or fewer.`,
      );
    }
    if (!instruction || instruction.length > MAX_STYLE_INSTRUCTION_CHARS) {
      return yield* failStyle(
        "invalid_input",
        `Style instruction must be between 1 and ${MAX_STYLE_INSTRUCTION_CHARS} characters.`,
      );
    }
    if (isSensitiveText(name) || isSensitiveText(description) || isSensitiveText(instruction)) {
      return yield* failStyle("invalid_input", "Do not save credentials in response styles.");
    }
    if (requestedId !== undefined && requestedId.length > 100) {
      return yield* failStyle("invalid_input", "Style identifier is too long.");
    }
    if (requestedId !== undefined && BUILTIN_STYLE_MAP.has(requestedId)) {
      return yield* failStyle("invalid_input", "Built-in response styles cannot be modified.");
    }

    const current = yield* loadResponseStyles(explicitStateDir);
    const id =
      requestedId && requestedId.length > 0 ? requestedId : `custom-${NodeCrypto.randomUUID()}`;
    const existingIndex = current.custom.findIndex((style) => style.id === id);

    if (existingIndex === -1 && current.custom.length >= MAX_CUSTOM_RESPONSE_STYLES) {
      return yield* failStyle(
        "limit_exceeded",
        `You can save up to ${MAX_CUSTOM_RESPONSE_STYLES} custom response styles.`,
      );
    }

    const style: ResponseStyle = {
      id,
      name,
      description,
      instruction,
    };

    const nextCustom =
      existingIndex === -1
        ? [...current.custom, style]
        : current.custom.map((entry, idx) => (idx === existingIndex ? style : entry));

    const next: ResponseStylesState = {
      activeId: current.activeId,
      custom: nextCustom,
    };

    yield* writeResponseStylesAtomically(next, explicitStateDir);
    yield* publishStylesChanged(id);
    return { state: next, style };
  },
);

/** Deletes a custom response style (built-in styles cannot be deleted) and publishes `{ topic: "styles" }`. */
export const deleteCustomResponseStyle = Effect.fn("LocalChatStyles.deleteCustomResponseStyle")(
  function* (id: string, explicitStateDir?: string) {
    const trimmedId = id.trim();
    if (!trimmedId) {
      return yield* failStyle("invalid_input", "Style identifier is required.");
    }
    if (BUILTIN_STYLE_MAP.has(trimmedId)) {
      return yield* failStyle("invalid_input", "Built-in response styles cannot be deleted.");
    }
    const current = yield* loadResponseStyles(explicitStateDir);
    if (!current.custom.some((style) => style.id === trimmedId)) {
      return yield* failStyle("not_found", "Custom response style not found.");
    }
    const nextCustom = current.custom.filter((style) => style.id !== trimmedId);
    const next: ResponseStylesState = {
      activeId: current.activeId === trimmedId ? DEFAULT_RESPONSE_STYLE_ID : current.activeId,
      custom: nextCustom,
    };
    yield* writeResponseStylesAtomically(next, explicitStateDir);
    yield* publishStylesChanged(trimmedId);
    return next;
  },
);

/** Pure formatter turning a styles state into a concise context instruction (`""` for Normal). */
function formatResponseStyleInstruction(state: ResponseStylesState): string {
  if (state.activeId === DEFAULT_RESPONSE_STYLE_ID) return "";
  const active =
    BUILTIN_STYLE_MAP.get(state.activeId) ??
    state.custom.find((style) => style.id === state.activeId);
  if (!active || !active.instruction.trim()) return "";
  return `Response style (${active.name}): ${active.instruction.trim()}`;
}

/**
 * Loads the persisted response styles and returns `""` for `"normal"`, or a concise context block
 * ready to append in `resolvePersonalContext`.
 */
export const buildActiveStyleInstruction = Effect.fn("LocalChatStyles.buildActiveStyleInstruction")(
  function* (explicitStateDir?: string) {
    const state = yield* loadResponseStyles(explicitStateDir);
    return formatResponseStyleInstruction(state);
  },
);

const ActiveStyleBody = Schema.Struct({
  id: Schema.String,
});

const UpsertCustomStyleBody = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  description: Schema.optional(Schema.String),
  instruction: Schema.String,
});

const DeleteCustomStyleBody = Schema.Struct({
  id: Schema.String,
});

const styleErrorResponse = (error: ResponseStyleError) => {
  const status =
    error.code === "invalid_input"
      ? 400
      : error.code === "not_found"
        ? 404
        : error.code === "limit_exceeded"
          ? 409
          : 500;
  return HttpServerResponse.jsonUnsafe({ error: error.message, code: error.code }, { status });
};

const toStylesPayload = (state: ResponseStylesState) => ({
  activeId: state.activeId,
  builtin: BUILTIN_RESPONSE_STYLES,
  custom: state.custom,
});

const getStylesRoute = localChatRoute(
  "GET",
  "/api/localchat/styles",
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const state = yield* loadResponseStyles(config.stateDir);
    return HttpServerResponse.jsonUnsafe(toStylesPayload(state));
  }),
);

const setActiveStyleRoute = localChatRoute(
  "POST",
  "/api/localchat/styles/active",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(ActiveStyleBody));
    if (body._tag === "Failure") return body.failure;
    const config = yield* ServerConfig.ServerConfig;
    const result = yield* Effect.result(setActiveResponseStyle(body.success.id, config.stateDir));
    if (result._tag === "Failure") {
      return isResponseStyleError(result.failure)
        ? styleErrorResponse(result.failure)
        : HttpServerResponse.empty({ status: 500 });
    }
    return HttpServerResponse.jsonUnsafe(toStylesPayload(result.success));
  }),
);

const upsertCustomStyleRoute = localChatRoute(
  "POST",
  "/api/localchat/styles/custom",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(UpsertCustomStyleBody));
    if (body._tag === "Failure") return body.failure;
    const config = yield* ServerConfig.ServerConfig;
    const result = yield* Effect.result(upsertCustomResponseStyle(body.success, config.stateDir));
    if (result._tag === "Failure") {
      return isResponseStyleError(result.failure)
        ? styleErrorResponse(result.failure)
        : HttpServerResponse.empty({ status: 500 });
    }
    return HttpServerResponse.jsonUnsafe({
      style: result.success.style,
      ...toStylesPayload(result.success.state),
    });
  }),
);

const deleteCustomStyleRoute = localChatRoute(
  "POST",
  "/api/localchat/styles/delete",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(DeleteCustomStyleBody));
    if (body._tag === "Failure") return body.failure;
    const config = yield* ServerConfig.ServerConfig;
    const result = yield* Effect.result(
      deleteCustomResponseStyle(body.success.id, config.stateDir),
    );
    if (result._tag === "Failure") {
      return isResponseStyleError(result.failure)
        ? styleErrorResponse(result.failure)
        : HttpServerResponse.empty({ status: 500 });
    }
    return HttpServerResponse.jsonUnsafe(toStylesPayload(result.success));
  }),
);

export const stylesHttpLayer = Layer.mergeAll(
  getStylesRoute,
  setActiveStyleRoute,
  upsertCustomStyleRoute,
  deleteCustomStyleRoute,
);
