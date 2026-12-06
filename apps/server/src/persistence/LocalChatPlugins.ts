// @effect-diagnostics nodeBuiltinImport:off -- randomUUID is synchronous and needs no service.
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as LocalChatSecrets from "../localchat/LocalChatSecrets.ts";

export type PluginKind = "builtin" | "mcp";
export type PluginStatus = "setup" | "ready" | "error";
export type WebSearchProvider = "builtin" | "tavily" | "brave" | "exa" | "searxng";
export type CustomMcpTransport = "http" | "stdio";

export class PluginInputError extends Schema.TaggedError<PluginInputError>()("PluginInputError", {
  message: Schema.String,
}) {}

const isPluginInputError = Schema.is(PluginInputError);
const encodeJson = (value: unknown) => JSON.stringify(value);

export interface BuiltinPluginSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly defaultEnabled: boolean;
  readonly defaultStatus: PluginStatus;
  readonly secretName: string | null;
  readonly defaultConfig: Readonly<Record<string, unknown>>;
}

export const BUILTIN_PLUGINS: ReadonlyArray<BuiltinPluginSpec> = [
  {
    id: "gmail",
    name: "Gmail",
    description: "Read and manage Gmail",
    defaultEnabled: false,
    defaultStatus: "setup",
    secretName: "plugin-gmail",
    defaultConfig: {},
  },
  {
    id: "google-drive",
    name: "Google Drive",
    description: "Drive, Docs, Sheets or Slides",
    defaultEnabled: false,
    defaultStatus: "setup",
    secretName: "plugin-google-drive",
    defaultConfig: {},
  },
  {
    id: "google-calendar",
    name: "Google Calendar",
    description: "Manage Google Calendar events",
    defaultEnabled: false,
    defaultStatus: "setup",
    secretName: "plugin-google-calendar",
    defaultConfig: {},
  },
  {
    id: "github",
    name: "GitHub",
    description: "Triage PRs, issues, CI, and publish flows",
    defaultEnabled: false,
    defaultStatus: "setup",
    secretName: "plugin-github",
    defaultConfig: {},
  },
  {
    id: "web-search",
    name: "Web Search",
    description: "Find real-time news, docs, and web pages",
    defaultEnabled: true,
    defaultStatus: "ready",
    secretName: "plugin-web-search",
    defaultConfig: { provider: "builtin" },
  },
  {
    id: "data-analysis",
    name: "Data Analysis",
    description: "Analyze CSV, JSON, and tabular datasets with read-only SQL",
    defaultEnabled: true,
    defaultStatus: "ready",
    secretName: null,
    defaultConfig: {},
  },
  {
    id: "image-gen",
    name: "Image Generation",
    description: "Generate images using OpenAI, Gemini, or ChatGPT",
    defaultEnabled: false,
    defaultStatus: "setup",
    secretName: "plugin-image-gen",
    defaultConfig: { provider: "openai" },
  },
];

const BUILTIN_MAP = new Map<string, BuiltinPluginSpec>(
  BUILTIN_PLUGINS.map((spec) => [spec.id, spec]),
);

export interface PluginRecord {
  readonly id: string;
  readonly kind: PluginKind;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly status: PluginStatus;
  readonly config: Readonly<Record<string, unknown>>;
  readonly secretName: string | null;
  readonly secretStatus: LocalChatSecrets.LocalChatSecretStatus;
  readonly hasSecret: boolean;
  readonly account: string | null;
  readonly error: string | null;
  readonly updatedAt: string | null;
}

export interface PluginGrantRecord {
  readonly plugin: string;
  readonly tool: string;
}

export interface UpdatePluginConfigInput {
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly secretValue?: string | undefined;
  readonly clearSecret?: boolean | undefined;
  readonly account?: string | null | undefined;
  readonly status?: PluginStatus | undefined;
  readonly error?: string | null | undefined;
  readonly enabled?: boolean | undefined;
}

export interface AddCustomPluginInput {
  readonly name: string;
  readonly description?: string | undefined;
  readonly transport: CustomMcpTransport;
  readonly url?: string | undefined;
  readonly command?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly headersMeta?: ReadonlyArray<string> | undefined;
  readonly secretValue?: string | undefined;
  readonly enabled?: boolean | undefined;
}

interface PluginRow {
  readonly id: string;
  readonly kind: PluginKind;
  readonly enabled: number;
  readonly status: PluginStatus;
  readonly config: string;
  readonly secret: string | null;
  readonly account: string | null;
  readonly error: string | null;
  readonly updated_at: string;
}

type Db = SqlClient.SqlClient;
type Secrets = LocalChatSecrets.LocalChatSecrets["Service"];

const VALID_WEB_SEARCH_PROVIDERS = new Set<WebSearchProvider>([
  "builtin",
  "tavily",
  "brave",
  "exa",
  "searxng",
]);

function parseConfigJson(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) };
    }
  } catch {
    // Corrupt JSON falls back to empty config object.
  }
  return {};
}

function validateHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PluginInputError({ message: "Enter a valid http:// or https:// URL." });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PluginInputError({ message: "Only http:// and https:// URLs are supported." });
  }
  return parsed.toString();
}

function validatePluginConfig(
  id: string,
  kind: PluginKind,
  merged: Record<string, unknown>,
): Effect.Effect<Record<string, unknown>, PluginInputError> {
  return Effect.try({
    try: () => {
      if (id === "web-search") {
        const providerRaw = typeof merged.provider === "string" ? merged.provider : "builtin";
        if (!VALID_WEB_SEARCH_PROVIDERS.has(providerRaw as WebSearchProvider)) {
          throw new PluginInputError({ message: `Unknown Web Search provider "${providerRaw}".` });
        }
        const next: Record<string, unknown> = { provider: providerRaw };
        if (typeof merged.searxngUrl === "string" && merged.searxngUrl.trim().length > 0) {
          next.searxngUrl = validateHttpUrl(merged.searxngUrl);
        }
        return next;
      }

      if (kind === "mcp") {
        const name = typeof merged.name === "string" ? merged.name.trim() : "";
        if (!name || name.length > 100) {
          throw new PluginInputError({ message: "Plugin name must be 1–100 characters." });
        }
        const description =
          typeof merged.description === "string" ? merged.description.trim().slice(0, 240) : "";
        const transport = merged.transport === "stdio" ? "stdio" : "http";
        const next: Record<string, unknown> = { name, description, transport };
        if (transport === "http") {
          const url = typeof merged.url === "string" ? merged.url.trim() : "";
          if (!url) {
            throw new PluginInputError({ message: "HTTP MCP plugins require a server URL." });
          }
          next.url = validateHttpUrl(url);
          if (Array.isArray(merged.headersMeta)) {
            next.headersMeta = merged.headersMeta
              .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
              .map((x) => x.trim().slice(0, 80))
              .slice(0, 20);
          }
        } else {
          const command = typeof merged.command === "string" ? merged.command.trim() : "";
          if (!command || command.length > 300) {
            throw new PluginInputError({ message: "stdio MCP plugins require a command." });
          }
          next.command = command;
          if (Array.isArray(merged.args)) {
            next.args = merged.args
              .filter((x): x is string => typeof x === "string")
              .map((x) => x.slice(0, 300))
              .slice(0, 40);
          }
        }
        return next;
      }

      const serialized = encodeJson(merged);
      if (serialized.length > 16_000) {
        throw new PluginInputError({ message: "Plugin configuration is too large." });
      }
      return merged;
    },
    catch: (error) =>
      isPluginInputError(error)
        ? error
        : new PluginInputError({
            message: error instanceof Error ? error.message : "Invalid plugin configuration.",
          }),
  });
}

const buildRecord = Effect.fn("LocalChatPlugins.buildRecord")(function* (
  secrets: Secrets,
  spec: BuiltinPluginSpec | undefined,
  row: PluginRow | undefined,
) {
  if (spec !== undefined) {
    const config = { ...spec.defaultConfig, ...parseConfigJson(row?.config) };
    const secretName = row?.secret ?? spec.secretName;
    const secretStatus: LocalChatSecrets.LocalChatSecretStatus =
      secretName === null ? "missing" : yield* secrets.status(secretName);
    return {
      id: spec.id,
      kind: "builtin" as const,
      name: spec.name,
      description: spec.description,
      enabled: row === undefined ? spec.defaultEnabled : row.enabled === 1,
      status: row === undefined ? spec.defaultStatus : row.status,
      config,
      secretName,
      secretStatus,
      hasSecret: secretStatus === "ok",
      account: row?.account ?? null,
      error: row?.error ?? null,
      updatedAt: row?.updated_at ?? null,
    } satisfies PluginRecord;
  }

  if (row === undefined) {
    return yield* new PluginInputError({ message: "Plugin not found." });
  }

  const config = parseConfigJson(row.config);
  const name = typeof config.name === "string" && config.name.trim() ? config.name.trim() : row.id;
  const description = typeof config.description === "string" ? config.description : "";
  const secretName = row.secret;
  const secretStatus: LocalChatSecrets.LocalChatSecretStatus =
    secretName === null ? "missing" : yield* secrets.status(secretName);

  return {
    id: row.id,
    kind: "mcp" as const,
    name,
    description,
    enabled: row.enabled === 1,
    status: row.status,
    config,
    secretName,
    secretStatus,
    hasSecret: secretStatus === "ok",
    account: row.account,
    error: row.error,
    updatedAt: row.updated_at,
  } satisfies PluginRecord;
});

/** Lists every built-in plugin (with defaults merged) plus all custom Personal MCP plugins. */
export const listPlugins = Effect.fn("LocalChatPlugins.listPlugins")(function* (
  sql: Db,
  secrets: Secrets,
) {
  const rows =
    yield* sql<PluginRow>`SELECT id, kind, enabled, status, config, secret, account, error, updated_at FROM lc_plugins ORDER BY updated_at DESC`;
  const rowById = new Map<string, PluginRow>(rows.map((row) => [row.id, row]));

  const builtins: PluginRecord[] = [];
  for (const spec of BUILTIN_PLUGINS) {
    builtins.push(yield* buildRecord(secrets, spec, rowById.get(spec.id)));
  }

  const custom: PluginRecord[] = [];
  for (const row of rows) {
    if (row.kind === "mcp" && !BUILTIN_MAP.has(row.id)) {
      custom.push(yield* buildRecord(secrets, undefined, row));
    }
  }

  return [...builtins, ...custom];
});

/** Reads a single plugin record by id (built-in or custom MCP). */
export const getPlugin = Effect.fn("LocalChatPlugins.getPlugin")(function* (
  sql: Db,
  secrets: Secrets,
  id: string,
) {
  const spec = BUILTIN_MAP.get(id);
  const row =
    (yield* sql<PluginRow>`SELECT id, kind, enabled, status, config, secret, account, error, updated_at FROM lc_plugins WHERE id=${id}`)[0];
  if (spec === undefined && row === undefined) {
    return yield* new PluginInputError({ message: `Unknown plugin "${id}".` });
  }
  return yield* buildRecord(secrets, spec, row);
});

/** Returns whether a plugin is enabled, respecting built-in defaults if not yet persisted. */
export const isPluginEnabled = Effect.fn("LocalChatPlugins.isPluginEnabled")(function* (
  sql: Db,
  id: string,
) {
  const row = (yield* sql<{ enabled: number }>`SELECT enabled FROM lc_plugins WHERE id=${id}`)[0];
  if (row !== undefined) return row.enabled === 1;
  return BUILTIN_MAP.get(id)?.defaultEnabled ?? false;
});

/** Enables or disables a built-in or custom MCP plugin. */
export const setPluginEnabled = Effect.fn("LocalChatPlugins.setPluginEnabled")(function* (
  sql: Db,
  id: string,
  enabled: boolean,
) {
  const spec = BUILTIN_MAP.get(id);
  const existing =
    (yield* sql<PluginRow>`SELECT id, kind, enabled, status, config, secret, account, error, updated_at FROM lc_plugins WHERE id=${id}`)[0];
  if (spec === undefined && existing === undefined) {
    return yield* new PluginInputError({ message: `Unknown plugin "${id}".` });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const flag = enabled ? 1 : 0;

  if (existing !== undefined) {
    yield* sql`UPDATE lc_plugins SET enabled=${flag}, updated_at=${now} WHERE id=${id}`;
  } else {
    yield* sql`INSERT INTO lc_plugins(id, kind, enabled, status, config, secret, account, error, updated_at)
      VALUES(${spec!.id}, 'builtin', ${flag}, ${spec!.defaultStatus}, ${encodeJson(spec!.defaultConfig)}, ${spec!.secretName}, NULL, NULL, ${now})`;
  }
});

/** Updates non-secret config, encrypted secret, account, status, error, or enabled flag for a plugin. */
export const updatePluginConfig = Effect.fn("LocalChatPlugins.updatePluginConfig")(function* (
  sql: Db,
  secrets: Secrets,
  id: string,
  input: UpdatePluginConfigInput,
) {
  const spec = BUILTIN_MAP.get(id);
  const existing =
    (yield* sql<PluginRow>`SELECT id, kind, enabled, status, config, secret, account, error, updated_at FROM lc_plugins WHERE id=${id}`)[0];
  if (spec === undefined && existing === undefined) {
    return yield* new PluginInputError({ message: `Unknown plugin "${id}".` });
  }

  const kind: PluginKind = spec !== undefined ? "builtin" : existing!.kind;
  const baseConfig: Record<string, unknown> = {
    ...spec?.defaultConfig,
    ...parseConfigJson(existing?.config),
    ...input.config,
  };
  const validatedConfig = yield* validatePluginConfig(id, kind, baseConfig);

  const secretName =
    existing?.secret ?? spec?.secretName ?? (kind === "mcp" ? `plugin-${id}` : null);
  let persistedSecretName: string | null = existing?.secret ?? spec?.secretName ?? null;

  if (input.clearSecret === true) {
    if (secretName !== null) {
      yield* secrets.remove(secretName);
    }
    if (kind === "mcp") {
      persistedSecretName = null;
    }
  } else if (input.secretValue !== undefined && input.secretValue.trim().length > 0) {
    if (secretName === null) {
      return yield* new PluginInputError({ message: `Plugin "${id}" does not accept a secret.` });
    }
    yield* secrets.set(secretName, Redacted.make(input.secretValue.trim()));
    persistedSecretName = secretName;
  }

  const secretPresent =
    persistedSecretName !== null && (yield* secrets.status(persistedSecretName)) === "ok";

  let nextStatus: PluginStatus = input.status ?? existing?.status ?? spec?.defaultStatus ?? "setup";
  if (input.status === undefined) {
    if (id === "web-search") {
      const provider = validatedConfig.provider;
      if (provider === "builtin") {
        nextStatus = "ready";
      } else if (provider === "searxng") {
        nextStatus = typeof validatedConfig.searxngUrl === "string" ? "ready" : "setup";
      } else {
        nextStatus = secretPresent ? "ready" : "setup";
      }
    } else if (id === "image-gen") {
      nextStatus = secretPresent ? "ready" : "setup";
    }
  }

  const nextEnabled =
    input.enabled !== undefined
      ? input.enabled
        ? 1
        : 0
      : existing !== undefined
        ? existing.enabled
        : spec!.defaultEnabled
          ? 1
          : 0;
  const nextAccount = input.account !== undefined ? input.account : (existing?.account ?? null);
  const nextError = input.error !== undefined ? input.error : (existing?.error ?? null);
  const now = DateTime.formatIso(yield* DateTime.now);

  yield* sql`INSERT INTO lc_plugins(id, kind, enabled, status, config, secret, account, error, updated_at)
    VALUES(${id}, ${kind}, ${nextEnabled}, ${nextStatus}, ${encodeJson(validatedConfig)}, ${persistedSecretName}, ${nextAccount}, ${nextError}, ${now})
    ON CONFLICT(id) DO UPDATE SET
      enabled=excluded.enabled,
      status=excluded.status,
      config=excluded.config,
      secret=excluded.secret,
      account=excluded.account,
      error=excluded.error,
      updated_at=excluded.updated_at`;

  return yield* getPlugin(sql, secrets, id);
});

/** Registers a custom Personal MCP plugin (`kind: 'mcp'`, `id: 'mcp-<uuid>'`). */
export const addCustomPlugin = Effect.fn("LocalChatPlugins.addCustomPlugin")(function* (
  sql: Db,
  secrets: Secrets,
  input: AddCustomPluginInput,
) {
  const id = `mcp-${NodeCrypto.randomUUID()}`;
  const validatedConfig = yield* validatePluginConfig(id, "mcp", {
    name: input.name,
    description: input.description ?? "",
    transport: input.transport,
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.args !== undefined ? { args: input.args } : {}),
    ...(input.headersMeta !== undefined ? { headersMeta: input.headersMeta } : {}),
  });

  let secretName: string | null = null;
  if (input.secretValue !== undefined && input.secretValue.trim().length > 0) {
    secretName = `plugin-${id}`;
    yield* secrets.set(secretName, Redacted.make(input.secretValue.trim()));
  }

  const now = DateTime.formatIso(yield* DateTime.now);
  const enabled = input.enabled === false ? 0 : 1;

  yield* sql`INSERT INTO lc_plugins(id, kind, enabled, status, config, secret, account, error, updated_at)
    VALUES(${id}, 'mcp', ${enabled}, 'ready', ${encodeJson(validatedConfig)}, ${secretName}, NULL, NULL, ${now})`;

  return yield* getPlugin(sql, secrets, id);
});

/** Deletes a custom Personal MCP plugin and removes its stored secret. Built-ins cannot be deleted. */
export const deleteCustomPlugin = Effect.fn("LocalChatPlugins.deleteCustomPlugin")(function* (
  sql: Db,
  secrets: Secrets,
  id: string,
) {
  if (BUILTIN_MAP.has(id)) {
    return yield* new PluginInputError({ message: "Built-in plugins cannot be deleted." });
  }
  const existing =
    (yield* sql<PluginRow>`SELECT id, kind, enabled, status, config, secret, account, error, updated_at FROM lc_plugins WHERE id=${id} AND kind='mcp'`)[0];
  if (existing === undefined) return false;
  if (existing.secret !== null) {
    yield* secrets.remove(existing.secret).pipe(Effect.ignore);
  }
  yield* sql`DELETE FROM lc_plugins WHERE id=${id} AND kind='mcp'`;
  return true;
});

/** Lists all saved "Always allow" tool confirmation grants. */
export const listGrants = Effect.fn("LocalChatPlugins.listGrants")(function* (sql: Db) {
  return yield* sql<PluginGrantRecord>`SELECT plugin, tool FROM lc_plugin_grants ORDER BY plugin, tool`;
});

/** Revokes a saved "Always allow" confirmation grant for a plugin tool. */
export const revokeGrant = Effect.fn("LocalChatPlugins.revokeGrant")(function* (
  sql: Db,
  plugin: string,
  tool: string,
) {
  yield* sql`DELETE FROM lc_plugin_grants WHERE plugin=${plugin} AND tool=${tool}`;
});
