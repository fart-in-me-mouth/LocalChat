import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

/**
 * Deliberately loose so a feature never edits a shared schema. Topics are invalidation signals
 * (`sources`, `artifacts`, `plugins`, `library`, ...) the client answers by refetching, plus
 * `confirm` and `ping`. `data` must be JSON and small: it is not the source of truth.
 */
export interface LocalChatEvent {
  readonly seq: number;
  readonly topic: string;
  readonly id?: string | undefined;
  readonly thread?: string | undefined;
  readonly data?: unknown;
}

/** In memory only: a client that reconnects refetches instead of replaying. */
export class LocalChatEvents extends Context.Service<
  LocalChatEvents,
  {
    readonly publish: (event: Omit<LocalChatEvent, "seq">) => Effect.Effect<void>;
    /** A `ready` event once subscribed, then everything published after it. */
    readonly stream: Stream.Stream<LocalChatEvent>;
  }
>()("t3/localchat/LocalChatEvents") {}

export const layer = Layer.effect(
  LocalChatEvents,
  Effect.gen(function* () {
    // Sliding: a stalled reader loses old signals rather than holding memory or other readers.
    const pubsub = yield* PubSub.sliding<LocalChatEvent>(1024);
    let seq = 0;
    return LocalChatEvents.of({
      publish: Effect.fn("LocalChatEvents.publish")(function* (event) {
        yield* PubSub.publish(pubsub, { ...event, seq: ++seq });
      }),
      // Subscribed before `ready` is sent, so nothing published after a reader sees it is missed.
      stream: Stream.unwrap(
        Effect.map(PubSub.subscribe(pubsub), (subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.prepend([{ seq, topic: "ready" } satisfies LocalChatEvent]),
          ),
        ),
      ),
    });
  }),
);
