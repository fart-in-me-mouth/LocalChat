// @effect-diagnostics nodeBuiltinImport:off -- randomUUID is synchronous and needs no service.
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as LocalChatEvents from "./LocalChatEvents.ts";

export type LocalChatConfirmOutcome = "accepted" | "declined" | "expired";

export interface LocalChatConfirmRequest {
  readonly threadId: string;
  /** `lc_plugins.id`, or a built-in feature name. */
  readonly plugin: string;
  readonly tool: string;
  /** Shown to the user: what is about to happen, then one line of specifics. */
  readonly title: string;
  readonly summary: string;
  /** Small JSON the card may show in full, such as a recipient or a file name. */
  readonly details?: unknown;
  /** Defaults to two minutes, which provider tool timeouts are set to outlast. */
  readonly ttl?: Duration.Duration | undefined;
}

export interface LocalChatPendingConfirm {
  readonly id: string;
  readonly thread: string;
  readonly plugin: string;
  readonly tool: string;
  readonly title: string;
  readonly summary: string;
  readonly details?: unknown;
  readonly expiresAt: number;
}

const DEFAULT_TTL = Duration.seconds(120);

/**
 * Asks the user before a tool acts. It is the same for every provider because it never goes
 * through the provider: the tool call simply waits here. `declined` and `expired` are ordinary
 * results the tool reports to the model, never failures.
 */
export class LocalChatConfirm extends Context.Service<
  LocalChatConfirm,
  {
    readonly request: (input: LocalChatConfirmRequest) => Effect.Effect<LocalChatConfirmOutcome>;
    /** What a client shows after it reconnects; pending requests live in memory only. */
    readonly pending: Effect.Effect<ReadonlyArray<LocalChatPendingConfirm>>;
    /** False when the request is gone. `always` remembers an acceptance for this plugin and tool. */
    readonly decide: (input: {
      readonly id: string;
      readonly decision: "accepted" | "declined";
      readonly always?: boolean | undefined;
    }) => Effect.Effect<boolean, SqlError.SqlError>;
  }
>()("t3/localchat/LocalChatConfirm") {}

export const layer = Layer.effect(
  LocalChatConfirm,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* LocalChatEvents.LocalChatEvents;
    const waiting = new Map<
      string,
      {
        readonly confirm: LocalChatPendingConfirm;
        readonly decided: Deferred.Deferred<"accepted" | "declined">;
      }
    >();

    const request = Effect.fn("LocalChatConfirm.request")(function* (
      input: LocalChatConfirmRequest,
    ) {
      // An unreadable grant table asks again rather than acting unasked.
      const granted =
        yield* sql`SELECT 1 FROM lc_plugin_grants WHERE plugin=${input.plugin} AND tool=${input.tool}`.pipe(
          Effect.orElseSucceed(() => []),
        );
      if (granted.length > 0) return "accepted" as const;
      const ttl = input.ttl ?? DEFAULT_TTL;
      const confirm: LocalChatPendingConfirm = {
        id: NodeCrypto.randomUUID(),
        thread: input.threadId,
        plugin: input.plugin,
        tool: input.tool,
        title: input.title,
        summary: input.summary,
        ...(input.details === undefined ? {} : { details: input.details }),
        expiresAt: (yield* Clock.currentTimeMillis) + Duration.toMillis(ttl),
      };
      const decided = yield* Deferred.make<"accepted" | "declined">();
      const announce = (state: "pending" | LocalChatConfirmOutcome) =>
        events.publish({
          topic: "confirm",
          id: confirm.id,
          thread: confirm.thread,
          data: state === "pending" ? { state, ...confirm } : { state },
        });
      waiting.set(confirm.id, { confirm, decided });
      return yield* announce("pending").pipe(
        Effect.andThen(Deferred.await(decided)),
        Effect.timeoutOption(ttl),
        Effect.map(Option.getOrElse(() => "expired" as const)),
        // An interrupted turn clears its card too.
        Effect.onExit((exit) => {
          waiting.delete(confirm.id);
          return announce(Exit.isSuccess(exit) ? exit.value : "expired");
        }),
      );
    });

    return LocalChatConfirm.of({
      request,
      pending: Effect.sync(() => Array.from(waiting.values(), (entry) => entry.confirm)),
      decide: Effect.fn("LocalChatConfirm.decide")(function* ({ id, decision, always }) {
        const entry = waiting.get(id);
        if (entry === undefined) return false;
        if (always === true && decision === "accepted")
          yield* sql`INSERT OR IGNORE INTO lc_plugin_grants(plugin,tool) VALUES(${entry.confirm.plugin},${entry.confirm.tool})`;
        return yield* Deferred.succeed(entry.decided, decision);
      }),
    });
  }),
);
