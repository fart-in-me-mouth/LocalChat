import type { ScopedThreadRef } from "@t3tools/contracts";
import { DateTime } from "effect";
import { useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { readThreadTurnItems } from "~/state/entities";

import { describeReplyTiming, useReplyTimings } from "./stores";
import { branchVariant, useOpenVariantThread, useVariantsAvailable } from "./variants";

/**
 * Edit a sent message. The edit answers in a sibling chat, so the original turn and everything
 * after it stay reachable from the `< 1 / 2 >` switcher.
 */
export function EditMessageButton(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: string;
  readonly text: string;
  readonly disabled: boolean;
  /** The rewind that edits in place, for a host without LocalChat's API. */
  readonly fallback: () => void;
}) {
  const gt = useGT();
  const available = useVariantsAvailable();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const { threadRef } = props;
  const save = async (openThread: (threadId: string) => Promise<boolean>) => {
    if (threadRef === null) return;
    setBusy(true);
    const outcome = await branchVariant({
      sourceThreadId: threadRef.threadId,
      messageId: props.messageId,
      text: draft.trim(),
    });
    setBusy(false);
    setOpen(false);
    if (outcome.status === "started") await openThread(outcome.threadId);
    else if (outcome.status === "unavailable") props.fallback();
    else toastManager.add({ type: "error", title: outcome.message });
  };
  return (
    <>
      <SharedTooltipTrigger
        label={gt`Edit message`}
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            aria-label={gt`Edit message`}
            onClick={() => {
              if (!available || threadRef === null) return props.fallback();
              setDraft(props.text);
              setOpen(true);
            }}
          />
        }
      >
        <PencilIcon className="size-3" />
      </SharedTooltipTrigger>
      {open && threadRef !== null ? (
        <EditDialog
          threadRef={threadRef}
          draft={draft}
          busy={busy}
          onDraft={setDraft}
          onClose={() => setOpen(false)}
          onSave={save}
        />
      ) : null}
    </>
  );
}

function EditDialog(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: string;
  readonly busy: boolean;
  readonly onDraft: (text: string) => void;
  readonly onClose: () => void;
  readonly onSave: (openThread: (threadId: string) => Promise<boolean>) => Promise<void>;
}) {
  const gt = useGT();
  const openThread = useOpenVariantThread(props.threadRef.environmentId);
  return (
    <Dialog open onOpenChange={(next) => !next && props.onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Edit message`}</DialogTitle>
          <DialogDescription>
            {gt`The edit gets its own answer. The original stays one click away.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            value={props.draft}
            rows={5}
            disabled={props.busy}
            aria-label={gt`Message`}
            onChange={(event) => props.onDraft(event.target.value)}
          />
        </DialogPanel>
        <DialogFooter>
          <DialogClose
            render={<Button type="button" variant="outline" size="sm" disabled={props.busy} />}
          >
            {gt`Cancel`}
          </DialogClose>
          <Button
            type="button"
            size="sm"
            disabled={props.busy || props.draft.trim().length === 0}
            onClick={() => void props.onSave(openThread)}
          >
            {props.busy ? <Spinner className="size-3.5" /> : null}
            {gt`Send`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function askedAt(threadRef: ScopedThreadRef): number {
  const question = readThreadTurnItems(threadRef).findLast(
    (entry) => entry.item.type === "user_message",
  )?.item;
  return question?.type === "user_message"
    ? DateTime.toEpochMillis(question.startedAt ?? question.updatedAt)
    : Date.now();
}

/** Time to first token and speed, as this window measured them while the reply streamed. */
export function ReplyTimingLabel(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: string;
  readonly chars: number;
  readonly streaming: boolean;
}) {
  const gt = useGT();
  const timing = useReplyTimings((state) => state.byMessage[props.messageId]);
  const { threadRef, messageId, chars, streaming } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Samples the wall clock as streamed text arrives; render cannot read time.
  useEffect(() => {
    if (threadRef === null) return;
    const state = useReplyTimings.getState();
    if (state.byMessage[messageId] === undefined && !streaming) return;
    state.observe(messageId, askedAt(threadRef), chars, streaming);
  }, [threadRef, messageId, chars, streaming]);
  if (timing === undefined || !timing.done) return null;
  const { firstTokenSeconds, tokensPerSecond } = describeReplyTiming(timing);
  return (
    <span className="select-none text-muted-foreground/80" data-localchat-reply-timing="">
      {tokensPerSecond === null
        ? gt`${firstTokenSeconds}s to first token`
        : gt`${firstTokenSeconds}s to first token · ~${tokensPerSecond} tok/s`}
    </span>
  );
}
