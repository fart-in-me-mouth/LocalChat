import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { use, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import type { EnvironmentId } from "@t3tools/contracts";
import { brandProviderInstanceEntries, deriveProviderInstanceEntries } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { getDisplayModelName } from "./providerIconUtils";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { linkCitations, ThreadWebSources, useHasWebSources } from "~/localchat/chat/citations";
import { ReplyTimingLabel } from "~/localchat/chat/turnActions";
import { ContextInspectorBadge } from "~/localchat/polish";
import { ReadAloudButton } from "~/localchat/voice";
import { RegenerateControls, VariantSwitcher } from "~/localchat/chat/variants";
import { GitForkIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { useAssistantMessageText } from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  type RegenerateTarget,
  type TimelineRow,
} from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type AssistantProjectedItem = NonNullable<
  Extract<TimelineRow, { kind: "message" }>["projectedItem"]
>;

// Keyed per answer so provider status pushes don't re-render every message.
const assistantAttributionAtom = Atom.family((key: string) =>
  Atom.make((get): string => {
    const [environmentId = "", instanceId = "", ...modelParts] = key.split("|");
    const model = modelParts.join("|");
    if (!instanceId) return "";
    const config = get(serverEnvironment.configValueAtom(environmentId as EnvironmentId));
    const provider = config?.providers.find((candidate) => candidate.instanceId === instanceId);
    const [entry] = provider
      ? brandProviderInstanceEntries(deriveProviderInstanceEntries([provider]), config!.settings)
      : [];
    const option = provider?.models.find((candidate) => candidate.slug === model);
    return (
      (entry?.displayName ?? instanceId) + " · " + (option ? getDisplayModelName(option) : model)
    );
  }).pipe(Atom.withLabel("assistant-attribution")),
);

/** Which provider and model answered, or null when the item does not record one. */
function useAssistantAttributionLabel(item: AssistantProjectedItem): string | null {
  const ctx = use(TimelineRowCtx);
  const { run } = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: item.sourceThreadId,
    sourceItemId: item.sourceItemId,
  });
  const runLabel = useAtomValue(
    assistantAttributionAtom(
      run
        ? [ctx.activeThreadEnvironmentId, run.providerInstanceId, run.modelSelection.model].join(
            "|",
          )
        : "||",
    ),
  );
  if (run) return runLabel;
  if (item.item.runId === null && item.item.id.startsWith("thread-import:v1:") && item.item.title) {
    return item.item.title;
  }
  return null;
}

// The visible label sits in the action row under the message; this keeps the heading for screen readers.
function ReplyAttribution({ item }: { item: AssistantProjectedItem }) {
  const gt = useGT();
  const label = useAssistantAttributionLabel(item);
  return <MessageAuthorHeading>{label ?? gt`Assistant`}</MessageAuthorHeading>;
}

function AssistantModelLabel({ item }: { item: AssistantProjectedItem }) {
  const label = useAssistantAttributionLabel(item);
  if (label === null) return null;
  return <span className="select-none truncate text-muted-foreground/80">{label}</span>;
}

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const hasWebSources = useHasWebSources(ctx.threadRef?.threadId);
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? gt`(empty response)`
      : text;

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5 text-reply">
        {row.projectedItem ? (
          <ReplyAttribution item={row.projectedItem} />
        ) : (
          <MessageAuthorHeading>{gt`Assistant`}</MessageAuthorHeading>
        )}
        <div data-thread-find-text="true">
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <ChatMarkdown
              text={linkCitations(messageText, hasWebSources)}
              renderInsights
              previewMarkdownFences
              cwd={ctx.markdownCwd}
              agentDirectories={() =>
                ctx.threadRef && row.projectedItem
                  ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                  : []
              }
              threadRef={ctx.threadRef ?? undefined}
              isStreaming={Boolean(row.message.streaming)}
              streamingId={row.message.id}
              lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
            />
          </AssistantCitationSource>
        </div>
        {ctx.threadRef && ctx.regenerate?.assistantMessageId === row.message.id ? (
          <ThreadWebSources threadId={ctx.threadRef.threadId} />
        ) : null}
        {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>{gt`Assistant`}</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Branch in new chat`}
        />
      }
      label={
        <>
          <T>Branch in new chat</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();
  const activity = use(TimelineRowActivityCtx);
  const isLastAnswer = !message.streaming && ctx.regenerate?.assistantMessageId === message.id;

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        alwaysVisible || isLastAnswer
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {!message.streaming && message.text.trim().length > 0 ? (
        <ReadAloudButton messageId={message.id} text={message.text} />
      ) : null}
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && ctx.regenerate?.assistantMessageId === message.id ? (
        ctx.threadRef ? (
          <>
            <RegenerateControls
              threadRef={ctx.threadRef}
              messageId={ctx.regenerate.userMessageId}
              disabled={activity.isRevertingCheckpoint || activity.isWorking}
              fallback={() => runRegenerate(ctx.regenerate)}
            />
            <VariantSwitcher
              threadRef={ctx.threadRef}
              userMessageId={ctx.regenerate.userMessageId}
            />
          </>
        ) : (
          <AssistantRegenerateButton target={ctx.regenerate} />
        )
      ) : null}
      <ReplyTimingLabel
        threadRef={ctx.threadRef ?? null}
        messageId={message.id}
        chars={message.text.length}
        streaming={Boolean(message.streaming)}
      />
      {!message.streaming && projectedItem ? <AssistantModelLabel item={projectedItem} /> : null}
      {!message.streaming && ctx.threadRef && projectedItem?.item.runId ? (
        <ContextInspectorBadge threadId={ctx.threadRef.threadId} runId={projectedItem.item.runId} />
      ) : null}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

const runRegenerate = (target: RegenerateTarget | null | undefined) =>
  target?.run({
    turnCount: target.turnCount,
    messageId: target.userMessageId,
    text: target.text,
    hasAttachments: target.hasAttachments,
  });

function AssistantRegenerateButton({ target }: { target: RegenerateTarget }) {
  const activity = use(TimelineRowActivityCtx);
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={activity.isRevertingCheckpoint || activity.isWorking}
          onClick={() => runRegenerate(target)}
          aria-label={gt`Regenerate response`}
        />
      }
      label={
        <>
          <T>Regenerate response</T>
        </>
      }
    >
      <RefreshCwIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
