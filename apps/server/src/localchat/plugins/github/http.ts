import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";

import { getPlugin } from "../../../persistence/LocalChatPlugins.ts";
import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatRoute, readBody } from "../../http/guard.ts";
import {
  GITHUB_PAT_SECRET_NAME,
  GITHUB_PLUGIN_ID,
  GitHubClientError,
  type GitHubRuntimeDeps,
  readGhCliToken,
  saveGitHubPluginRow,
  verifyGitHubToken,
} from "./client.ts";

const isGitHubClientError = Schema.is(GitHubClientError);

const errorResponse = (error: unknown) => {
  if (isGitHubClientError(error)) {
    const status =
      error.code === "auth_failed"
        ? 401
        : error.code === "gh_unavailable" || error.code === "not_configured"
          ? 400
          : error.code === "timeout"
            ? 504
            : 502;
    return HttpServerResponse.jsonUnsafe({ error: error.message, code: error.code }, { status });
  }
  const message = error instanceof Error ? error.message : "GitHub request failed.";
  return HttpServerResponse.jsonUnsafe({ error: message }, { status: 500 });
};

const ConnectPatBody = Schema.Struct({
  token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
});

export const makeGitHubHttpLayer = (deps: GitHubRuntimeDeps = {}) => {
  const connectGh = localChatRoute(
    "POST",
    "/api/localchat/plugins/github/connect-gh",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          const reader = deps.readGhToken ?? readGhCliToken;
          const token = yield* reader();
          const profile = yield* verifyGitHubToken(token, deps);
          yield* saveGitHubPluginRow(sql, {
            enabled: true,
            status: "ready",
            config: { authMode: "gh-cli" },
            secretName: GITHUB_PAT_SECRET_NAME,
            account: profile.login,
            error: null,
          });
          const plugin = yield* getPlugin(sql, secrets, GITHUB_PLUGIN_ID);
          return { profile, plugin };
        }),
      );
      if (outcome._tag === "Failure") return errorResponse(outcome.failure);
      yield* events.publish({ topic: "plugins", id: GITHUB_PLUGIN_ID });
      return HttpServerResponse.jsonUnsafe({
        ok: true,
        authMode: "gh-cli",
        account: outcome.success.profile.login,
        plugin: outcome.success.plugin,
      });
    }),
    { vault: "refuse" },
  );

  const connectPat = localChatRoute(
    "POST",
    "/api/localchat/plugins/github/connect-pat",
    Effect.gen(function* () {
      const body = yield* Effect.result(readBody(ConnectPatBody));
      if (body._tag === "Failure") return body.failure;
      const rawToken = body.success.token.trim();
      if (!rawToken) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Personal Access Token must not be empty." },
          { status: 400 },
        );
      }

      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          const profile = yield* verifyGitHubToken(rawToken, deps);
          yield* secrets.set(GITHUB_PAT_SECRET_NAME, Redacted.make(rawToken));
          yield* saveGitHubPluginRow(sql, {
            enabled: true,
            status: "ready",
            config: { authMode: "pat" },
            secretName: GITHUB_PAT_SECRET_NAME,
            account: profile.login,
            error: null,
          });
          const plugin = yield* getPlugin(sql, secrets, GITHUB_PLUGIN_ID);
          return { profile, plugin };
        }),
      );
      if (outcome._tag === "Failure") return errorResponse(outcome.failure);
      yield* events.publish({ topic: "plugins", id: GITHUB_PLUGIN_ID });
      return HttpServerResponse.jsonUnsafe({
        ok: true,
        authMode: "pat",
        account: outcome.success.profile.login,
        plugin: outcome.success.plugin,
      });
    }),
    { vault: "refuse" },
  );

  const disconnect = localChatRoute(
    "POST",
    "/api/localchat/plugins/github/disconnect",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          yield* secrets.remove(GITHUB_PAT_SECRET_NAME).pipe(Effect.ignore);
          yield* saveGitHubPluginRow(sql, {
            enabled: false,
            status: "setup",
            config: {},
            secretName: GITHUB_PAT_SECRET_NAME,
            account: null,
            error: null,
          });
          return yield* getPlugin(sql, secrets, GITHUB_PLUGIN_ID);
        }),
      );
      if (outcome._tag === "Failure") return errorResponse(outcome.failure);
      yield* events.publish({ topic: "plugins", id: GITHUB_PLUGIN_ID });
      return HttpServerResponse.jsonUnsafe({ ok: true, plugin: outcome.success });
    }),
  );

  return Layer.mergeAll(connectGh, connectPat, disconnect);
};

export const githubHttpLayer = makeGitHubHttpLayer();
