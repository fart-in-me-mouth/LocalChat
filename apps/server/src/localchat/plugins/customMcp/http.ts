import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";

import * as LocalChatEvents from "../../LocalChatEvents.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatRoute, readBody } from "../../http/guard.ts";
import { CustomMcpProxyError, discoverCustomMcpTools } from "./proxy.ts";

const isCustomMcpProxyError = Schema.is(CustomMcpProxyError);

const DiscoverBody = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});

export const makeCustomMcpHttpLayer = () => {
  const discoverRoute = localChatRoute(
    "POST",
    "/api/localchat/plugins/custom/discover",
    Effect.gen(function* () {
      const body = yield* Effect.result(readBody(DiscoverBody));
      if (body._tag === "Failure") return body.failure;

      const sql = yield* SqlClient.SqlClient;
      const secrets = yield* LocalChatSecrets.LocalChatSecrets;
      const events = yield* LocalChatEvents.LocalChatEvents;

      const outcome = yield* Effect.result(discoverCustomMcpTools(sql, secrets, body.success.id));
      // Always publish so UI reflects either newly discovered tools or updated error diagnostics.
      yield* events.publish({ topic: "plugins", id: body.success.id });

      if (outcome._tag === "Failure") {
        const err = outcome.failure;
        if (isCustomMcpProxyError(err)) {
          const status =
            err.code === "not_found"
              ? 404
              : err.code === "invalid_config" || err.code === "blocked_host"
                ? 400
                : err.code === "timeout"
                  ? 504
                  : 502;
          return HttpServerResponse.jsonUnsafe({ error: err.message, code: err.code }, { status });
        }
        return HttpServerResponse.jsonUnsafe(
          { error: "Could not discover custom MCP tools." },
          { status: 500 },
        );
      }

      return HttpServerResponse.jsonUnsafe({
        tools: outcome.success.tools,
        plugin: outcome.success.plugin,
      });
    }),
    { vault: "refuse" },
  );

  return Layer.mergeAll(discoverRoute);
};

export const customMcpHttpLayer = makeCustomMcpHttpLayer();
