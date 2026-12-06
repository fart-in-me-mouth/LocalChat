import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { TrophyIcon, XIcon } from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { useThreadVisibleTurnItems } from "~/state/entities";

import {
  chooseVariant,
  useModelChoices,
  useOpenCompareGroup,
  useOpenVariantThread,
  type VariantSibling,
} from "./variants";

function CompareColumn(props: {
  readonly sibling: VariantSibling;
  readonly threadRef: ScopedThreadRef;
  readonly label: string;
  readonly onPick: () => void;
}) {
  const gt = useGT();
  const items = useThreadVisibleTurnItems(props.threadRef);
  // The answer to the compared turn is the last one after this sibling's copy of the question.
  const from = items.findLastIndex(
    (entry) =>
      entry.item.type === "user_message" && entry.item.messageId === props.sibling.messageId,
  );
  const answer = items
    .slice(Math.max(from, 0))
    .findLast((entry) => entry.item.type === "assistant_message")?.item;
  const text = answer?.type === "assistant_message" ? answer.text : "";
  const settled = answer?.type === "assistant_message" && !answer.streaming;
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-2xl border border-border/70 bg-card/60">
      <header className="flex items-center justify-between gap-2 border-border/60 border-b px-3 py-2">
        <span className="min-w-0 truncate rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 font-medium text-xs">
          {props.label}
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!settled}
          onClick={props.onPick}
        >
          <TrophyIcon className="size-3" />
          {gt`Pick winner`}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-reply">
        {text.trim().length > 0 ? (
          <ChatMarkdown
            text={text}
            cwd={undefined}
            threadRef={props.threadRef}
            isStreaming={!settled}
            streamingId={`compare:${props.sibling.threadId}`}
          />
        ) : (
          <p className="flex items-center gap-2 text-muted-foreground text-sm">
            <Spinner className="size-3.5" />
            {gt`Waiting for the first words…`}
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * The open comparison of a chat: one column per model, streaming, until a winner is picked. The
 * others stay reachable from the reply's `< 1 / 3 >` switcher.
 */
export function CompareBoard(props: {
  readonly threadRef: ScopedThreadRef;
  /** Room the composer takes at the bottom of the conversation area. */
  readonly bottomInset: number;
}) {
  const gt = useGT();
  const group = useOpenCompareGroup(props.threadRef.threadId);
  const choices = useModelChoices(props.threadRef.environmentId);
  const open = useOpenVariantThread(props.threadRef.environmentId);
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (group === undefined || dismissed === group.id) return null;
  const labelOf = (sibling: VariantSibling) =>
    choices.find((choice) => choice.key === `${sibling.instance}:${sibling.model}`)?.label ??
    sibling.model ??
    gt`Model`;
  const pick = (sibling: VariantSibling) =>
    void chooseVariant(group.id, sibling.threadId).then((ok) => {
      if (ok && sibling.threadId !== props.threadRef.threadId) void open(sibling.threadId);
    });
  return (
    <div
      className="absolute inset-0 z-10 flex flex-col gap-2 bg-background px-3 pt-3"
      style={{ paddingBottom: props.bottomInset + 12 }}
      data-localchat-compare=""
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="font-medium text-sm">{gt`Comparing ${group.siblings.length} models`}</p>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Close comparison`}
          onClick={() => setDismissed(group.id)}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 md:flex-row">
        {group.siblings.map((sibling) => (
          <CompareColumn
            key={sibling.threadId}
            sibling={sibling}
            label={labelOf(sibling)}
            threadRef={scopeThreadRef(
              props.threadRef.environmentId,
              ThreadId.make(sibling.threadId),
            )}
            onPick={() => pick(sibling)}
          />
        ))}
      </div>
    </div>
  );
}
