import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useThreadVisibleTurnItems } from "~/state/entities";

import { VoiceConversationOverlay } from "./VoiceConversationOverlay";

/** Opens the hands-free voice conversation for the chat its composer belongs to. */
export function VoiceConversationButton(props: {
  /** Null until the draft's first message makes a chat. */
  readonly threadRef: ScopedThreadRef | null;
  readonly isWorking: boolean;
  readonly disabled: boolean;
  readonly onSend: (text: string) => void;
  readonly onInterrupt: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const items = useThreadVisibleTurnItems(open ? props.threadRef : null);
  const last = items.findLast((entry) => entry.item.type === "assistant_message")?.item;
  const latest =
    last?.type === "assistant_message"
      ? { id: last.messageId, text: last.text, streaming: Boolean(last.streaming) }
      : null;
  const label = gt`Voice conversation`;
  return (
    <>
      <SharedTooltipTrigger
        label={label}
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            disabled={props.disabled}
            onClick={() => setOpen(true)}
            className="shrink-0"
          />
        }
      >
        <AudioLinesIcon />
      </SharedTooltipTrigger>
      {open ? (
        <VoiceConversationOverlay
          open
          onOpenChange={setOpen}
          isAssistantWorking={props.isWorking}
          latestAssistantMessage={latest}
          onSendTranscript={props.onSend}
          onInterruptAssistant={props.onInterrupt}
        />
      ) : null}
    </>
  );
}
