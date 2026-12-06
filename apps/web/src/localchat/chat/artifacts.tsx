import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, EyeIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";

import {
  ARTIFACT_KIND_BADGE_CLASS,
  ARTIFACT_KIND_ICON,
  type ArtifactKind,
  ArtifactRightPanel,
  formatBytes,
  inferArtifactKind,
  materializeArtifacts,
  parseArtifactFences,
} from "../space";
import { liveArtifactKey, useLiveArtifacts } from "./stores";

interface FenceArtifact {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string;
  readonly code: string;
  readonly streaming: boolean;
}

/** Keeps the panel's copy of a fenced artifact in step with the reply as it streams. */
function useLiveArtifact(threadRef: ScopedThreadRef | undefined, fence: FenceArtifact) {
  const key =
    threadRef === undefined ? null : liveArtifactKey(threadRef.threadId, fence.kind, fence.title);
  const put = useLiveArtifacts((state) => state.put);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes the streamed fence to the store the artifact panel reads.
  useEffect(() => {
    if (key === null) return;
    put(key, {
      kind: fence.kind,
      title: fence.title,
      language: fence.language,
      content: fence.code,
      streaming: fence.streaming,
    });
  }, [key, put, fence.kind, fence.title, fence.language, fence.code, fence.streaming]);
  return key;
}

const openPanel = (threadRef: ScopedThreadRef, key: string, title: string) =>
  useRightPanelStore.getState().openArtifact(threadRef, { artifactId: key, title });

/** A fenced `artifact` block in a reply: a card that opens the live artifact beside the chat. */
export function ArtifactFenceCard(
  props: FenceArtifact & { readonly threadRef?: ScopedThreadRef | undefined },
) {
  const gt = useGT();
  const key = useLiveArtifact(props.threadRef, props);
  const Icon = ARTIFACT_KIND_ICON[props.kind];
  const { threadRef } = props;
  return (
    <button
      type="button"
      disabled={threadRef === undefined || key === null}
      onClick={() => threadRef && key && openPanel(threadRef, key, props.title)}
      data-localchat-artifact-card={props.kind}
      className="my-[0.65rem] flex w-full max-w-md cursor-pointer items-center gap-3 rounded-2xl border border-border/70 bg-card/70 px-3 py-2.5 text-start transition-colors hover:border-foreground/25 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
    >
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-xl border",
          ARTIFACT_KIND_BADGE_CLASS[props.kind],
        )}
      >
        <Icon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground text-sm">{props.title}</span>
        <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
          {props.streaming ? (
            <>
              <Spinner className="size-3" />
              {gt`Writing…`}
            </>
          ) : (
            gt`Click to open`
          )}
          <span aria-hidden>·</span>
          {formatBytes(props.code.length)}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** "Preview" on a plain `html` or `svg` code block: the same panel, without saving anything. */
export function FencePreviewButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly language: string;
  readonly title: string | null;
  readonly code: string;
  readonly streaming: boolean;
}) {
  const gt = useGT();
  const kind = inferArtifactKind(props.language);
  const title = props.title ?? (kind === "image" ? gt`SVG preview` : gt`HTML preview`);
  const key = useLiveArtifact(props.threadRef, {
    kind,
    title,
    language: props.language,
    code: props.code,
    streaming: props.streaming,
  });
  return (
    <SharedTooltipTrigger
      label={gt`Preview`}
      render={
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Preview`}
          onClick={() => key && openPanel(props.threadRef, key, title)}
        />
      }
    >
      <EyeIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

/** The right panel tab for an artifact: a saved one by id, or a fenced one still tied to its reply. */
export function ArtifactSurface(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactKey: string;
  readonly onClose: () => void;
}) {
  const live = useLiveArtifacts((state) => state.byKey[props.artifactKey]);
  const fenced = props.artifactKey.startsWith("live:");
  const resolve = useLiveArtifacts((state) => state.resolve);
  return (
    <ArtifactRightPanel
      artifactId={fenced ? (live?.artifactId ?? null) : props.artifactKey}
      liveDraft={live ?? null}
      threadId={props.threadRef.threadId}
      onSaved={(artifact) => fenced && resolve(props.artifactKey, artifact.id)}
      onClose={props.onClose}
    />
  );
}

const materialized = new Set<string>();

/**
 * Saves a finished reply's fenced artifacts to the Space, once per message. The server skips
 * temporary chats and files the artifact in the chat's own scope.
 */
export async function materializeReply(input: {
  readonly threadId: string;
  readonly messageId: string;
  readonly text: string;
  readonly instance?: string | null;
  readonly model?: string | null;
}) {
  if (materialized.has(input.messageId)) return;
  if (!parseArtifactFences(input.text, { includePlainPreviewable: false }).length) return;
  materialized.add(input.messageId);
  try {
    const saved = await materializeArtifacts(input);
    const { resolve } = useLiveArtifacts.getState();
    for (const artifact of saved)
      resolve(liveArtifactKey(input.threadId, artifact.kind, artifact.title), artifact.id);
  } catch {
    // Another window, or a later visit to this chat, may try again.
    materialized.delete(input.messageId);
  }
}
