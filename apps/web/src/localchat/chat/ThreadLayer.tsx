import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { useThreadVisibleTurnItems } from "~/state/entities";

import { useThreadWebSources } from "../plugins";
import {
  EDIT_ARTIFACT_SELECTION_EVENT,
  type EditArtifactSelectionDetail,
  FIX_ARTIFACT_ERROR_EVENT,
  type FixArtifactErrorDetail,
} from "../space";
import { materializeReply } from "./artifacts";
import { useSourceRefSync } from "./citations";
import { CompareBoard } from "./CompareBoard";
import { useWebSources } from "./stores";
import { useVariantSync } from "./variants";

/**
 * What an open chat needs from LocalChat besides its timeline: variant groups, source numbering,
 * web results, saved artifacts, and the side-by-side comparison when one is running.
 */
export function LocalChatThreadLayer(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bottomInset: number;
  readonly onSendPrompt: (text: string) => void;
}) {
  const gt = useGT();
  const { threadId } = props.threadRef;
  useVariantSync(threadId);
  useSourceRefSync(threadId);

  const webSources = useThreadWebSources(threadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Shares the search results event stream delivered to this chat with its citation pills.
  useEffect(() => {
    if (webSources) useWebSources.getState().put(threadId, webSources);
  }, [threadId, webSources]);

  const sendFix = useEffectEvent((detail: FixArtifactErrorDetail) =>
    props.onSendPrompt(
      gt`The artifact "${detail.title}" fails when it runs with this error:\n\n${detail.error}\n\nFix it and reply with the complete corrected artifact.`,
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens for the artifact panel's "Fix error" request on window.
  useEffect(() => {
    const onFix = (event: Event) => {
      const detail = (event as CustomEvent<FixArtifactErrorDetail>).detail;
      if (detail.threadId === threadId) sendFix(detail);
    };
    window.addEventListener(FIX_ARTIFACT_ERROR_EVENT, onFix);
    return () => window.removeEventListener(FIX_ARTIFACT_ERROR_EVENT, onFix);
  }, [threadId]);

  // The quote names the artifact by its `@Artifact:` tag, which tells the model to patch it by id.
  const sendEdit = useEffectEvent((detail: EditArtifactSelectionDetail) => {
    const quoted = detail.selection
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    props.onSendPrompt(
      `@Artifact:${detail.title} ${gt`Edit only this selection:`}\n${quoted}\n\n${detail.instruction}`,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens for the artifact panel's "Ask AI to edit selection" request on window.
  useEffect(() => {
    const onEdit = (event: Event) => {
      const detail = (event as CustomEvent<EditArtifactSelectionDetail>).detail;
      if (detail.threadId === threadId) sendEdit(detail);
    };
    window.addEventListener(EDIT_ARTIFACT_SELECTION_EVENT, onEdit);
    return () => window.removeEventListener(EDIT_ARTIFACT_SELECTION_EVENT, onEdit);
  }, [threadId]);

  const items = useThreadVisibleTurnItems(props.threadRef);
  const last = items.findLast((entry) => entry.item.type === "assistant_message")?.item;
  const settled = last?.type === "assistant_message" && !last.streaming ? last : null;
  const replyId = settled?.messageId ?? null;
  const replyText = settled?.text ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Saves a finished reply's artifacts to the local server.
  useEffect(() => {
    if (replyId !== null) void materializeReply({ threadId, messageId: replyId, text: replyText });
  }, [threadId, replyId, replyText]);

  return <CompareBoard threadRef={props.threadRef} bottomInset={props.bottomInset} />;
}
