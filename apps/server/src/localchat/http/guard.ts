import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { localChatDesktop, localChatVault } from "@t3tools/provider-core/server/localChatMode";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as ServerConfig from "../../config.ts";
import { authenticateRawRouteWithScope } from "../../http.ts";
import { isAllowedLocalChatHostAndOrigin, isRemoteAccessActive } from "../auth/passwordAuth.ts";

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
  /** Keep strictly on 127.0.0.1:<port> even when password-protected remote access is enabled. */
  readonly loopbackOnly?: true;
}

/**
 * Guards every LocalChat API route: enforces LocalChat mode, same-origin + `X-Local-Chat`,
 * session auth, and loopback-only access unless password-protected remote access is active.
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
      const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
      const allowRemote =
        options.loopbackOnly !== true &&
        isRemoteAccessActive(Option.getOrUndefined(serverConfig)?.stateDir);
      if (
        !localChatDesktop ||
        (options.vault === "refuse" && localChatVault) ||
        !isAllowedLocalChatHostAndOrigin(request, {
          method,
          allowRemote,
          ...(options.unauthenticated === true ? { unauthenticated: true } : {}),
          ...(options.loopbackOnly === true ? { loopbackOnly: true } : {}),
        })
      )
        return refused;
      if (options.unauthenticated !== true) {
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
