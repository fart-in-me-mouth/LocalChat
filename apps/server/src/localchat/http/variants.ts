// @effect-diagnostics nodeBuiltinImport:off -- randomUUID names the sibling chats a request creates.
import * as NodeCrypto from "node:crypto";

import { ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import {
  branchAnswer,
  chooseWinner,
  compareModels,
  hiddenVariantThreads,
  listVariants,
  variantFamilyRoots,
  VariantError,
} from "../../persistence/LocalChatVariants.ts";
import { ISOLATED_DRIVERS } from "../../persistence/LocalChatLibrary.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as LocalChatEvents from "../LocalChatEvents.ts";
import { localChatRoute, readBody } from "./guard.ts";

const isVariantError = Schema.is(VariantError);
const Kind = Schema.Literals(["regenerate", "compare"]);

const BranchBody = Schema.Struct({
  sourceThreadId: Schema.String,
  messageId: Schema.String,
  text: Schema.optional(Schema.String),
  modelSelection: Schema.optional(ModelSelection),
  kind: Schema.optional(Kind),
});

const CompareBody = Schema.Struct({
  sourceThreadId: Schema.String,
  messageId: Schema.optional(Schema.String),
  prompt: Schema.String,
  models: Schema.Array(ModelSelection),
  projectId: Schema.optional(Schema.String),
});

const WinnerBody = Schema.Struct({ groupId: Schema.String, threadId: Schema.String });

/** A refusal the owner can act on is a 409 with its reason; anything else says nothing was sent. */
const answer = Effect.fn("LocalChatVariants.answer")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const result = yield* Effect.result(effect);
  if (result._tag === "Success") {
    const events = yield* LocalChatEvents.LocalChatEvents;
    yield* events.publish({ topic: "variants" });
    return HttpServerResponse.jsonUnsafe(result.success);
  }
  return HttpServerResponse.jsonUnsafe(
    {
      error: isVariantError(result.failure)
        ? result.failure.message
        : "Could not start this alternative. No fallback provider was used.",
    },
    { status: 409 },
  );
});

const list = localChatRoute(
  "GET",
  "/api/localchat/variants",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = Option.getOrUndefined(requestUrl(request))?.searchParams;
    const threadId = params?.get("threadId") ?? "";
    // An unsent draft has no scope row yet; its project says whether it will be project-only.
    const projectId = params?.get("projectId") ?? "";
    const sql = yield* SqlClient.SqlClient;
    const result = yield* Effect.result(
      Effect.all({
        groups: threadId ? listVariants(sql, threadId) : Effect.succeed([]),
        hidden: hiddenVariantThreads(sql),
        familyRoots: variantFamilyRoots(sql),
        // Null means any model; a project-only chat lists the runtimes it may branch onto.
        allowedDrivers: sql<{
          isolated: number;
        }>`SELECT coalesce(p.isolated,0) AS isolated FROM lc_thread_scope ts LEFT JOIN lc_projects p ON p.id=ts.scope WHERE ts.thread_id=${threadId}
          UNION ALL SELECT isolated FROM lc_projects WHERE id=${projectId} AND NOT EXISTS(SELECT 1 FROM lc_thread_scope WHERE thread_id=${threadId})`.pipe(
          Effect.map((rows) => (rows[0]?.isolated === 1 ? [...ISOLATED_DRIVERS] : null)),
        ),
      }),
    );
    if (result._tag === "Failure") return HttpServerResponse.empty({ status: 500 });
    return HttpServerResponse.jsonUnsafe(result.success);
  }),
);

const branch = localChatRoute(
  "POST",
  "/api/localchat/variants/branch",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(BranchBody));
    if (body._tag === "Failure") return body.failure;
    return yield* answer(
      branchAnswer({
        source: body.success.sourceThreadId,
        message: body.success.messageId,
        target: NodeCrypto.randomUUID(),
        text: body.success.text,
        modelSelection: body.success.modelSelection,
        kind: body.success.kind,
      }),
    );
  }),
);

const compare = localChatRoute(
  "POST",
  "/api/localchat/variants/compare",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(CompareBody));
    if (body._tag === "Failure") return body.failure;
    return yield* answer(
      compareModels({
        source: body.success.sourceThreadId,
        message: body.success.messageId,
        prompt: body.success.prompt,
        models: body.success.models,
        targets: body.success.models.map(() => NodeCrypto.randomUUID()),
        projectId: body.success.projectId,
      }),
    );
  }),
);

const winner = localChatRoute(
  "POST",
  "/api/localchat/variants/winner",
  Effect.gen(function* () {
    const body = yield* Effect.result(readBody(WinnerBody));
    if (body._tag === "Failure") return body.failure;
    const sql = yield* SqlClient.SqlClient;
    return yield* answer(chooseWinner(sql, body.success));
  }),
);

export const layer = Layer.mergeAll(list, branch, compare, winner);
