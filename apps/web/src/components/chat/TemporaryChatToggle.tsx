import { useGT } from "gt-react";
import { MessageCircleDashedIcon } from "lucide-react";

import type { DraftId } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTemporaryChat } from "./useTemporaryChat";

export function TemporaryChatToggle({ draftId }: { readonly draftId: DraftId | null }) {
  const gt = useGT();
  const { available, isTemporary, toggle } = useTemporaryChat(draftId);
  if (!draftId || !available) return null;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={gt`Temporary chat`}
          aria-pressed={isTemporary}
          onClick={() => void toggle()}
          className={cn(
            "ml-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]",
            isTemporary &&
              "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground",
          )}
        />
      }
      label={gt`Temporary chat`}
    >
      <MessageCircleDashedIcon className="size-[18px]" />
    </SharedTooltipTrigger>
  );
}
