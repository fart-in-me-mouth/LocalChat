import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { localChatDesktop, localChatVault } from "@t3tools/provider-core/server/localChatMode";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { authenticateRawRouteWithScope } from "../../http.ts";

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const refused = HttpServerResponse.empty({ status: 403, headers: { "cache-control": "no-store" } });

export interface LocalChatRouteOptions {
  /** Request body cap; defaults to 1 MiB. */
  readonly maxBodyBytes?: number;
  /** Refuse in an encrypted workspace, as anything that reaches the network must. */
  readonly vault?: "refuse";
  /**
   * For a page the system browser opens, which carries no session, header or Origin. The handler
   * must authorize the request itself, by a single-use secret it issued.
   */
  readonly unauthenticated?: true;
}

/**
 * Every LocalChat API route goes through this. It answers only in LocalChat mode, only on the
 * loopback listener, only to this app's own page (`X-Local-Chat` forces a CORS preflight a
 * foreign page cannot pass, and `Origin` must match when the browser sends it), and only to the
 * signed-in owner. Responses are never cached.
 */
export const localChatRoute = <E, R>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  options: LocalChatRouteOptions = {},
) =>
  HttpRouter.add(
    method,
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const host = request.headers.host;
      if (
        !localChatDesktop ||
        (options.vault === "refuse" && localChatVault) ||
        host === undefined ||
        !/^127\.0\.0\.1:\d+$/.test(host)
      )
        return refused;
      if (options.unauthenticated !== true) {
        const origin = request.headers.origin;
        // Browsers omit Origin on a same-origin GET, and send it on everything else.
        if (
          request.headers["x-local-chat"] === undefined ||
          (origin === undefined ? method !== "GET" : origin !== `http://${host}`)
        )
          return refused;
        yield* authenticateRawRouteWithScope(AuthSettingsWriteScope);
      }
      return HttpServerResponse.setHeader(
        yield* handler.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
          ),
        ),
        "cache-control",
        "no-store",
      );
    }),
  );

/** The JSON body, or a 400 response when it is missing or does not match. */
export const readBody = <A, I>(schema: Schema.Codec<A, I>) =>
  HttpServerRequest.HttpServerRequest.pipe(
    Effect.flatMap((request) => request.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() => HttpServerResponse.empty({ status: 400 })),
  );
