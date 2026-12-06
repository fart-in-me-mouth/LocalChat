import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpServerResponse } from "effect/http";

import { eventStreamResponse } from "../../eventStreamResponse.ts";
import * as LocalChatConfirm from "../LocalChatConfirm.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { localChatRoute, readBody } from "./guard.ts";

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const events = localChatRoute(
  "GET",
  "/api/localchat/events",
  Effect.map(LocalChatEvents.LocalChatEvents, (service) =>
    // The response's own no-transform must survive, or compression buffers the stream.
    eventStreamResponse(service.stream, encodeEvent),
  ),
);

const pending = localChatRoute(
  "GET",
  "/api/localchat/confirm/pending",
  Effect.gen(function* () {
    const confirm = yield* LocalChatConfirm.LocalChatConfirm;
    return HttpServerResponse.jsonUnsafe({ pending: yield* confirm.pending });
  }),
);

const Decision = Schema.Struct({
  id: Schema.String,
  decision: Schema.Literals(["accepted", "declined"]),
  always: Schema.optional(Schema.Boolean),
});

const decide = localChatRoute(
  "POST",
  "/api/localchat/confirm",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(Decision));
    if (body._tag === "Failure") return body.failure;
    const confirm = yield* LocalChatConfirm.LocalChatConfirm;
    const found = yield* Effect.result(confirm.decide(body.success));
    if (found._tag === "Failure") return HttpServerResponse.empty({ status: 500 });
    // Gone means it expired or another window answered; the client just drops the card.
    return HttpServerResponse.jsonUnsafe(
      { ok: found.success },
      { status: found.success ? 200 : 410 },
    );
  }),
);

export const layer = Layer.mergeAll(events, pending, decide);
