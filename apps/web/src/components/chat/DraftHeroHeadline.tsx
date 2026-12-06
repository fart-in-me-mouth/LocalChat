import type { DraftId } from "~/composerDraftStore";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { T } from "gt-react";

import { useTemporaryChat } from "./useTemporaryChat";

interface DraftHeroHeadlineProps {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

export function DraftHeroHeadline({ draftId }: DraftHeroHeadlineProps) {
  const { isTemporary } = useTemporaryChat(draftId);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center">
      <h1 className="w-full text-center font-normal text-hero text-foreground tracking-tight">
        <T>What’s on your mind today?</T>
      </h1>
      {isTemporary ? (
        <p className="mt-2 text-center text-muted-foreground text-sm">
          <T>This chat won’t appear in history or be used for memory.</T>
        </p>
      ) : null}
    </div>
  );
}
