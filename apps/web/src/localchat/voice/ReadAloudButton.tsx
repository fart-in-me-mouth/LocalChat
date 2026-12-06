import { useGT } from "gt-react";
import { SquareIcon, Volume2Icon } from "lucide-react";
import { memo } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useReadAloud } from "./tts";

export interface ReadAloudButtonProps {
  readonly messageId: string;
  readonly text: string;
  readonly disabled?: boolean | undefined;
  readonly size?: "xs" | "icon-xs" | undefined;
  readonly variant?: "outline" | "ghost" | undefined;
  readonly className?: string | undefined;
}

export const ReadAloudButton = memo(function ReadAloudButton({
  messageId,
  text,
  disabled = false,
  size = "xs",
  variant = "ghost",
  className,
}: ReadAloudButtonProps) {
  const gt = useGT();
  const { supported, speakingId, speak, stop } = useReadAloud();

  if (!supported) return null;

  const isThisSpeaking = speakingId === messageId;
  const label = isThisSpeaking ? gt`Stop reading` : gt`Read aloud`;
  const isDisabled = disabled || (!isThisSpeaking && text.trim().length === 0);

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size={size}
          variant={variant === "ghost" ? "ghost-muted" : variant}
          disabled={isDisabled}
          aria-label={label}
          aria-pressed={isThisSpeaking}
          onClick={() => {
            if (isThisSpeaking) {
              stop();
            } else {
              speak(messageId, text);
            }
          }}
          className={className}
        />
      }
      label={
        <>
          <p>{label}</p>
        </>
      }
    >
      {isThisSpeaking ? (
        <SquareIcon className="size-3 fill-current text-primary" />
      ) : (
        <Volume2Icon className="size-3" />
      )}
    </SharedTooltipTrigger>
  );
});
