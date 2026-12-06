import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";

export interface LocalChatToolContext {
  readonly threadId: string;
  /** The chat's library folder or project id, as `lc_thread_scope` resolves it. */
  readonly scope: string;
  /** Project-only memory: nothing outside `scope` may be read, and nothing may leave the machine. */
  readonly isolated: boolean;
  readonly temporary: boolean;
}

const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "LocalChat could not read this chat. Try again.",
  });

/** Read on every call, never cached: a chat can move between folders mid-conversation. */
export const forThread = Effect.fn("LocalChatToolContext.forThread")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const row = (yield* sql<{
    scope: string;
    isolated: number;
    temporary: number;
  }>`SELECT ts.scope AS scope, coalesce(p.isolated,0) AS isolated,
      EXISTS(SELECT 1 FROM lc_temporary tmp WHERE tmp.thread_id=ts.thread_id) AS temporary
    FROM lc_thread_scope ts LEFT JOIN lc_projects p ON p.id=ts.scope
    WHERE ts.thread_id=${threadId}`.pipe(Effect.mapError(unavailable)))[0];
  if (row === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The calling chat was not found.",
    });
  return {
    threadId,
    scope: row.scope,
    isolated: row.isolated === 1,
    temporary: row.temporary === 1,
  } satisfies LocalChatToolContext;
});

/** The calling chat, for a tool handler. */
export const current = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "This tool")),
  Effect.flatMap((scope) => forThread(scope.thread.threadId)),
);

const threadWebSearchAllowed = new Map<string, boolean>();
const MAX_TRACKED_THREADS = 2048;

/** Records whether the active turn on `threadId` permits `lc_web_search` and `lc_web_fetch`. */
export function setThreadWebSearchAllowed(threadId: string, allowed: boolean): void {
  if (threadWebSearchAllowed.size >= MAX_TRACKED_THREADS && !threadWebSearchAllowed.has(threadId)) {
    const oldest = threadWebSearchAllowed.keys().next().value;
    if (oldest !== undefined) threadWebSearchAllowed.delete(oldest);
  }
  threadWebSearchAllowed.set(threadId, allowed);
}

export function isThreadWebSearchAllowed(threadId: string): boolean {
  return threadWebSearchAllowed.get(threadId) !== false;
}

/** Rejects web tool calls when the user left Web search turned off for the calling chat. */
export const requireThreadWebSearch = (context: LocalChatToolContext) =>
  isThreadWebSearchAllowed(context.threadId)
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Web search is turned off for this chat. Do not search the web; answer from what you know or let the user know they can turn on Web search from the + menu.",
        }),
      );

/** For any tool that sends chat-derived text off this machine. Fails with a message for the model. */
export const requireNetwork = current.pipe(
  Effect.filterOrFail(
    (context) => !context.isolated,
    () =>
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "This chat is in a project-only space, so tools that reach the internet are off. Tell the user; do not retry.",
      }),
  ),
);

/** `lc_source_files.scope` values this chat may read: its space, its own attachments, and personal sources unless isolated. */
export const readableSourceScopes = (context: LocalChatToolContext): ReadonlyArray<string> => [
  context.scope,
  `thread:${context.threadId}`,
  ...(context.isolated ? [] : [""]),
];

/** `lc_artifacts.scope` values this chat may read: the Space, or only its own project when isolated. */
export const readableArtifactScopes = (context: LocalChatToolContext): ReadonlyArray<string> =>
  context.isolated ? [context.scope] : [""];
