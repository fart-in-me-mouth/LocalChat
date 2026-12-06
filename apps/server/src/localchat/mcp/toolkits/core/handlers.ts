// @effect-diagnostics nodeBuiltinImport:off -- a synchronous HMAC over a per-boot key.
import * as NodeCrypto from "node:crypto";

import { localChatSmoke } from "@t3tools/provider-core/server/localChatMode";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpHttpServer from "../../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../../mcp/McpToolAccess.ts";
import * as LocalChatConfirm from "../../../LocalChatConfirm.ts";
import * as LocalChatEvents from "../../../LocalChatEvents.ts";
import * as LocalChatToolContext from "../../LocalChatToolContext.ts";
import { CoreToolkit, SmokeToolkit } from "./tools.ts";

// Unknown outside this process, so a model cannot produce the result without calling the tool.
const pingKey = NodeCrypto.randomBytes(32);

const core = McpToolAccess.toLayer(CoreToolkit, {
  lc_ping: McpToolAccess.localChat(({ nonce }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.current;
      const events = yield* LocalChatEvents.LocalChatEvents;
      const result = `pong:${NodeCrypto.createHmac("sha256", pingKey).update(nonce).digest("hex").slice(0, 12)}`;
      yield* events.publish({ topic: "ping", thread: context.threadId, data: { nonce, result } });
      return { result };
    }),
  ),
});

const smoke = McpToolAccess.toLayer(SmokeToolkit, {
  lc_confirm_test: McpToolAccess.localChat(({ label, ttlSeconds }) =>
    Effect.gen(function* () {
      const context = yield* LocalChatToolContext.current;
      const confirm = yield* LocalChatConfirm.LocalChatConfirm;
      const decision = yield* confirm.request({
        threadId: context.threadId,
        plugin: "smoke",
        tool: "lc_confirm_test",
        title: "Allow the confirm test?",
        summary: label,
        ...(ttlSeconds === undefined ? {} : { ttl: Duration.seconds(ttlSeconds) }),
      });
      return { decision };
    }),
  ),
});

export const layer = Layer.mergeAll(
  McpHttpServer.toolkitRegistration(CoreToolkit, core),
  localChatSmoke ? McpHttpServer.toolkitRegistration(SmokeToolkit, smoke) : Layer.empty,
);
