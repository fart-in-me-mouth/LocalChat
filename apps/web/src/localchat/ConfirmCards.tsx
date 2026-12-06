import { useGT } from "gt-react";
import { ShieldQuestionIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { lcFetch, lcPost } from "./api";
import { useLocalChatEvents } from "./events";

interface PendingConfirm {
  readonly id: string;
  readonly thread: string;
  readonly plugin: string;
  readonly tool: string;
  readonly title: string;
  readonly summary: string;
  readonly expiresAt: number;
}

const isPendingConfirm = (value: unknown): value is PendingConfirm =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "thread" in value &&
  typeof value.thread === "string" &&
  "title" in value &&
  typeof value.title === "string" &&
  "summary" in value &&
  typeof value.summary === "string";

/**
 * Cards asking the user to allow a tool before it acts, as notices above the composer of the
 * chat whose turn is waiting. The server holds the requests; this only mirrors them, so a card
 * answered in another window or left to expire disappears here too.
 */
export function useConfirmCards(threadId: string | null): readonly ComposerBannerStackItem[] {
  const gt = useGT();
  const [pending, setPending] = useState<readonly PendingConfirm[]>([]);
  const drop = (id: string) => setPending((current) => current.filter((item) => item.id !== id));

  useLocalChatEvents("confirm", (event) => {
    if (event.topic === "ready") {
      void lcFetch("/api/localchat/confirm/pending")
        .then((response) => (response.ok ? response.json() : null))
        .then((body: { pending?: unknown } | null) => {
          if (Array.isArray(body?.pending)) setPending(body.pending.filter(isPendingConfirm));
        })
        .catch(() => {});
      return;
    }
    const data = event.data;
    if (isPendingConfirm(data) && "state" in data && data.state === "pending") {
      setPending((current) => [...current.filter((item) => item.id !== data.id), data]);
    } else if (event.id !== undefined) {
      drop(event.id);
    }
  });

  const decide = (id: string, decision: "accepted" | "declined", always = false) => {
    drop(id);
    void lcPost("/api/localchat/confirm", { id, decision, always }).catch(() => {});
  };

  return pending
    .filter((item) => item.thread === threadId)
    .map((item) => ({
      id: `localchat-confirm:${item.id}`,
      variant: "warning" as const,
      icon: <ShieldQuestionIcon />,
      title: item.title,
      description: item.summary,
      actions: (
        <div className="flex items-center gap-1" data-localchat-confirm={item.id}>
          <Button size="xs" variant="ghost" onClick={() => decide(item.id, "declined")}>
            {gt`Deny`}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => decide(item.id, "accepted", true)}>
            {gt`Always allow`}
          </Button>
          <Button size="xs" onClick={() => decide(item.id, "accepted")}>
            {gt`Allow`}
          </Button>
        </div>
      ),
    }));
}
