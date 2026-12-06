// @effect-diagnostics nodeBuiltinImport:off -- the smoke route answers with a digest, never the secret.
import * as NodeCrypto from "node:crypto";

import { localChatSmoke } from "@t3tools/provider-core/server/localChatMode";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";

import {
  PluginInputError,
  addCustomPlugin,
  deleteCustomPlugin,
  getPlugin,
  listGrants,
  listPlugins,
  revokeGrant,
  setPluginEnabled,
  updatePluginConfig,
} from "../../persistence/LocalChatPlugins.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import * as LocalChatSecrets from "../LocalChatSecrets.ts";
import { performWebSearch, verifyDataAnalysisEngine } from "../mcp/toolkits/plugins/handlers.ts";
import { SafeFetchError, safeFetchRaw, safeFetchText } from "../net/safeFetch.ts";
import { customMcpHttpLayer } from "../plugins/customMcp/http.ts";
import { githubHttpLayer } from "../plugins/github/http.ts";
import { googleHttpLayer } from "../plugins/google/http.ts";
import { imageGenHttpLayer } from "../plugins/imageGen/http.ts";
import { localChatRoute, readBody } from "./guard.ts";

// Plugin routes live under /api/localchat/plugins/* and /api/localchat/oauth/google/*. Each one
// that can reach the network passes `{ vault: "refuse" }`, as this one does.
const status = localChatRoute(
  "GET",
  "/api/localchat/plugins/status",
  Effect.map(LocalChatSecrets.LocalChatSecrets, (secrets) =>
    HttpServerResponse.jsonUnsafe({ protection: secrets.protection }),
  ),
  { vault: "refuse" },
);

const SMOKE_SECRET = "smoke";

// LOCALCHAT_SMOKE only: lets the packaged smoke prove a secret survives a relaunch.
const smokeSecretRead = localChatRoute(
  "GET",
  "/api/localchat/plugins/smoke-secret",
  Effect.gen(function* () {
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const value = yield* secrets.get(SMOKE_SECRET);
    return HttpServerResponse.jsonUnsafe({
      status: yield* secrets.status(SMOKE_SECRET),
      digest: Option.match(value, {
        onNone: () => null,
        onSome: (secret) =>
          NodeCrypto.createHash("sha256").update(Redacted.value(secret)).digest("hex"),
      }),
    });
  }),
  { vault: "refuse" },
);

const smokeSecretWrite = localChatRoute(
  "POST",
  "/api/localchat/plugins/smoke-secret",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(Schema.Struct({ value: Schema.String })));
    if (body._tag === "Failure") return body.failure;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const saved = yield* Effect.result(
      secrets.set(SMOKE_SECRET, Redacted.make(body.success.value)),
    );
    return HttpServerResponse.empty({ status: saved._tag === "Failure" ? 500 : 204 });
  }),
  { vault: "refuse" },
);

const isPluginInputError = Schema.is(PluginInputError);

const errorResponse = (error: unknown, fallbackStatus = 500) => {
  if (isPluginInputError(error)) {
    return HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 400 });
  }
  const message = error instanceof Error ? error.message : "Request failed.";
  return HttpServerResponse.jsonUnsafe({ error: message }, { status: fallbackStatus });
};

const list = localChatRoute(
  "GET",
  "/api/localchat/plugins",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const result = yield* Effect.result(
      Effect.all({
        plugins: listPlugins(sql, secrets),
        grants: listGrants(sql),
      }),
    );
    if (result._tag === "Failure") return errorResponse(result.failure);
    return HttpServerResponse.jsonUnsafe({
      plugins: result.success.plugins,
      grants: result.success.grants,
      secretsProtection: secrets.protection,
    });
  }),
);

const ToggleBody = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  enabled: Schema.Boolean,
});

const toggle = localChatRoute(
  "POST",
  "/api/localchat/plugins/toggle",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(ToggleBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const updated = yield* Effect.result(
      Effect.gen(function* () {
        yield* setPluginEnabled(sql, body.success.id, body.success.enabled);
        return yield* getPlugin(sql, secrets, body.success.id);
      }),
    );
    if (updated._tag === "Failure") return errorResponse(updated.failure);
    yield* events.publish({ topic: "plugins", id: body.success.id });
    return HttpServerResponse.jsonUnsafe({ plugin: updated.success });
  }),
);

const ConfigBody = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  config: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  secretValue: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))),
  clearSecret: Schema.optionalKey(Schema.Boolean),
  account: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(300)))),
  status: Schema.optionalKey(Schema.Literals(["setup", "ready", "error"])),
  error: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000)))),
  enabled: Schema.optionalKey(Schema.Boolean),
});

const config = localChatRoute(
  "POST",
  "/api/localchat/plugins/config",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(ConfigBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const updated = yield* Effect.result(
      updatePluginConfig(sql, secrets, body.success.id, {
        ...(body.success.config !== undefined ? { config: body.success.config } : {}),
        ...(body.success.secretValue !== undefined
          ? { secretValue: body.success.secretValue }
          : {}),
        ...(body.success.clearSecret !== undefined
          ? { clearSecret: body.success.clearSecret }
          : {}),
        ...(body.success.account !== undefined ? { account: body.success.account } : {}),
        ...(body.success.status !== undefined ? { status: body.success.status } : {}),
        ...(body.success.error !== undefined ? { error: body.success.error } : {}),
        ...(body.success.enabled !== undefined ? { enabled: body.success.enabled } : {}),
      }),
    );
    if (updated._tag === "Failure") return errorResponse(updated.failure);
    yield* events.publish({ topic: "plugins", id: body.success.id });
    return HttpServerResponse.jsonUnsafe({ plugin: updated.success });
  }),
);

const TestBody = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});

const test = localChatRoute(
  "POST",
  "/api/localchat/plugins/test",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(TestBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;

    const pluginResult = yield* Effect.result(getPlugin(sql, secrets, body.success.id));
    if (pluginResult._tag === "Failure") return errorResponse(pluginResult.failure);
    const plugin = pluginResult.success;

    if (plugin.id === "web-search") {
      const searchResult = yield* Effect.result(
        performWebSearch(sql, secrets, "Model Context Protocol", 3),
      );
      if (searchResult._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe({
          ok: false,
          message: searchResult.failure.message,
        });
      }
      const outcome = searchResult.success;
      const count = outcome.results.length;
      const summary =
        outcome.warning !== undefined
          ? `${outcome.warning} (${count} fallback result${count === 1 ? "" : "s"}).`
          : `Search succeeded via ${outcome.provider} (${count} result${count === 1 ? "" : "s"}).`;
      return HttpServerResponse.jsonUnsafe({
        ok: true,
        provider: outcome.provider,
        resultCount: count,
        ...(outcome.warning !== undefined ? { warning: outcome.warning } : {}),
        message: summary,
      });
    }

    if (plugin.id === "data-analysis") {
      return HttpServerResponse.jsonUnsafe(verifyDataAnalysisEngine());
    }

    if (plugin.id === "image-gen") {
      return HttpServerResponse.jsonUnsafe(
        plugin.hasSecret
          ? { ok: true, message: "API key is saved and ready for image generation." }
          : { ok: false, message: "Add an OpenAI or Gemini API key to finish setup." },
      );
    }

    if (plugin.kind === "mcp") {
      if (plugin.config.transport === "http" && typeof plugin.config.url === "string") {
        const probe = yield* Effect.result(
          Effect.tryPromise({
            try: () =>
              safeFetchRaw(plugin.config.url as string, { method: "HEAD", timeoutMs: 8_000 }),
            catch: (err) => (err instanceof Error ? err.message : "Could not reach MCP endpoint."),
          }),
        );
        if (probe._tag === "Failure") {
          return HttpServerResponse.jsonUnsafe({
            ok: false,
            message: probe.failure,
          });
        }
        return HttpServerResponse.jsonUnsafe({
          ok: true,
          message: `Endpoint reachable (HTTP ${probe.success.status}).`,
        });
      }
      return HttpServerResponse.jsonUnsafe({
        ok: true,
        message: `stdio command "${String(plugin.config.command ?? "")}" is configured.`,
      });
    }

    return HttpServerResponse.jsonUnsafe(
      plugin.status === "ready"
        ? { ok: true, message: `${plugin.name} is ready.` }
        : { ok: false, message: `${plugin.name} requires account connection to complete setup.` },
    );
  }),
  { vault: "refuse" },
);

const CustomCreateBody = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
  transport: Schema.Literals(["http", "stdio"]),
  url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  command: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  args: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(300)))),
  headersMeta: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(80)))),
  secretValue: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))),
  enabled: Schema.optionalKey(Schema.Boolean),
});

const customCreate = localChatRoute(
  "POST",
  "/api/localchat/plugins/custom",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(CustomCreateBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const created = yield* Effect.result(addCustomPlugin(sql, secrets, body.success));
    if (created._tag === "Failure") return errorResponse(created.failure);
    yield* events.publish({ topic: "plugins", id: created.success.id });
    return HttpServerResponse.jsonUnsafe({ plugin: created.success }, { status: 201 });
  }),
);

const CustomDeleteBody = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});

const customDelete = localChatRoute(
  "POST",
  "/api/localchat/plugins/custom/delete",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(CustomDeleteBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* LocalChatSecrets.LocalChatSecrets;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const deleted = yield* Effect.result(deleteCustomPlugin(sql, secrets, body.success.id));
    if (deleted._tag === "Failure") return errorResponse(deleted.failure);
    yield* events.publish({ topic: "plugins", id: body.success.id });
    return HttpServerResponse.jsonUnsafe({ deleted: deleted.success });
  }),
);

const RevokeGrantBody = Schema.Struct({
  plugin: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  tool: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});

const revokeGrantRoute = localChatRoute(
  "POST",
  "/api/localchat/plugins/grants/revoke",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(RevokeGrantBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;

    const revoked = yield* Effect.result(revokeGrant(sql, body.success.plugin, body.success.tool));
    if (revoked._tag === "Failure") return errorResponse(revoked.failure);
    yield* events.publish({ topic: "plugins", id: body.success.plugin });
    return HttpServerResponse.jsonUnsafe({ ok: true });
  }),
);

const FetchUrlBody = Schema.Struct({
  url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
});

const fetchUrl = localChatRoute(
  "POST",
  "/api/localchat/plugins/fetch-url",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(FetchUrlBody));
    if (body._tag === "Failure") return body.failure;

    const fetched = yield* Effect.result(
      Effect.tryPromise({
        try: () => safeFetchText(body.success.url),
        catch: (error) =>
          error instanceof SafeFetchError
            ? error
            : new SafeFetchError(
                "network_error",
                error instanceof Error ? error.message : "Failed to fetch URL.",
              ),
      }),
    );
    if (fetched._tag === "Failure") {
      const err = fetched.failure;
      const httpStatus =
        err.code === "invalid_url" || err.code === "blocked_ip"
          ? 400
          : err.code === "too_large"
            ? 413
            : err.code === "timeout"
              ? 504
              : 502;
      return HttpServerResponse.jsonUnsafe(
        { error: err.message, code: err.code },
        { status: httpStatus },
      );
    }
    return HttpServerResponse.jsonUnsafe(fetched.success);
  }),
  { vault: "refuse" },
);

const routes = Layer.mergeAll(
  status,
  list,
  toggle,
  config,
  test,
  customCreate,
  customDelete,
  revokeGrantRoute,
  fetchUrl,
  googleHttpLayer,
  githubHttpLayer,
  imageGenHttpLayer,
  customMcpHttpLayer,
);

export const layer = localChatSmoke
  ? Layer.mergeAll(routes, smokeSecretRead, smokeSecretWrite)
  : routes;
