import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { msg, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  StarIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { getDisplayModelName } from "~/components/chat/providerIconUtils";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { brandProviderInstanceEntries, deriveProviderInstanceEntries } from "~/providerInstances";
import { useEnvironmentModelPreferences } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { waitForThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { buildThreadRouteParams } from "~/threadRoutes";

import { lcFetch, lcPost } from "../api";
import { useLocalChatEvents } from "../events";

export interface VariantSibling {
  readonly threadId: string;
  readonly position: number;
  readonly messageId: string;
  readonly instance: string | null;
  readonly model: string | null;
}

export interface VariantGroup {
  readonly id: string;
  readonly parent: string;
  readonly kind: "regenerate" | "compare";
  readonly winner: string | null;
  readonly createdAt: string;
  readonly siblings: ReadonlyArray<VariantSibling>;
}

interface VariantState {
  readonly groupsByThread: Readonly<Record<string, ReadonlyArray<VariantGroup>>>;
  /** Sibling chats the sidebar leaves out, so a family reads as one conversation. */
  readonly hidden: ReadonlySet<string>;
  /** Every variant chat's family, named by the family's first chat. */
  readonly familyRoots: Readonly<Record<string, string>>;
  /** False until the server answered, and wherever LocalChat's API is absent. */
  readonly available: boolean;
  /** Provider kinds a project-only chat may branch onto; absent means any. */
  readonly allowedDriversByThread: Readonly<Record<string, ReadonlyArray<string>>>;
}

const useVariantStore = create<VariantState>(() => ({
  groupsByThread: {},
  hidden: new Set(),
  familyRoots: {},
  available: false,
  allowedDriversByThread: {},
}));

async function loadVariants(threadId: string | null, draftProjectId?: string | null) {
  try {
    const params = new URLSearchParams();
    if (threadId) params.set("threadId", threadId);
    if (draftProjectId) params.set("projectId", draftProjectId);
    const response = await lcFetch(`/api/localchat/variants?${params.toString()}`);
    if (!response.ok) return;
    const body = (await response.json()) as {
      groups: ReadonlyArray<VariantGroup>;
      hidden: ReadonlyArray<string>;
      familyRoots?: Readonly<Record<string, string>>;
      allowedDrivers?: ReadonlyArray<string> | null;
    };
    const { allowedDrivers } = body;
    useVariantStore.setState((state) => ({
      available: true,
      hidden: new Set(body.hidden),
      familyRoots: body.familyRoots ?? {},
      groupsByThread: threadId
        ? { ...state.groupsByThread, [threadId]: body.groups }
        : state.groupsByThread,
      allowedDriversByThread:
        threadId && allowedDrivers
          ? { ...state.allowedDriversByThread, [threadId]: allowedDrivers }
          : Object.fromEntries(
              Object.entries(state.allowedDriversByThread).filter(([id]) => id !== threadId),
            ),
    }));
  } catch {
    /* The host may still be pairing; the next event retries. */
  }
}

/** Keeps the variant groups of `threadId` (or only the hidden siblings, without one) fresh. */
export function useVariantSync(threadId: string | null) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the chat's variant groups from the local server.
  useEffect(() => {
    void loadVariants(threadId);
  }, [threadId]);
  useLocalChatEvents("variants", () => void loadVariants(threadId));
}

/**
 * Whether the sidebar leaves a chat out. A family of variants is one row: the open sibling when
 * one is open, otherwise the sibling the conversation continues in.
 */
export function useVariantRowHidden(openThreadId: string | null): (threadId: string) => boolean {
  const hidden = useVariantStore((state) => state.hidden);
  const familyRoots = useVariantStore((state) => state.familyRoots);
  const openFamily = openThreadId === null ? undefined : familyRoots[openThreadId];
  return (threadId) =>
    threadId !== openThreadId &&
    (openFamily === undefined
      ? hidden.has(threadId)
      : familyRoots[threadId] === openFamily || hidden.has(threadId));
}

/** Learns which models an unsent draft may be compared on, from the project it will be filed in. */
export const loadDraftModelLimits = (threadId: string, projectId: string | null) =>
  loadVariants(threadId, projectId);

export function useVariantsAvailable(): boolean {
  return useVariantStore((state) => state.available);
}

/** The group whose turn in `threadId` opens with `userMessageId`, if that turn has alternatives. */
function useVariantGroup(threadId: string | null, userMessageId: string | null) {
  return useVariantStore((state) =>
    threadId === null || userMessageId === null
      ? undefined
      : state.groupsByThread[threadId]?.find(
          (group) =>
            group.siblings.length > 1 &&
            group.siblings.some(
              (sibling) => sibling.threadId === threadId && sibling.messageId === userMessageId,
            ),
        ),
  );
}

/** The compare group this chat is showing side by side: its latest one with no winner picked. */
export function useOpenCompareGroup(threadId: string | null) {
  return useVariantStore((state) =>
    threadId === null
      ? undefined
      : state.groupsByThread[threadId]?.findLast(
          (group) => group.kind === "compare" && group.winner === null && group.siblings.length > 1,
        ),
  );
}

async function readError(response: Response, fallback: string) {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : fallback;
  } catch {
    return fallback;
  }
}

export type VariantOutcome =
  | { readonly status: "started"; readonly threadId: string }
  /** LocalChat's API is not here (another host, or an encrypted workspace): use the old path. */
  | { readonly status: "unavailable" }
  | { readonly status: "refused"; readonly message: string };

export async function branchVariant(input: {
  readonly sourceThreadId: string;
  readonly messageId: string;
  readonly text?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
}): Promise<VariantOutcome> {
  try {
    const response = await lcPost("/api/localchat/variants/branch", input);
    if (response.status === 403 || response.status === 404) return { status: "unavailable" };
    if (!response.ok)
      return {
        status: "refused",
        message: await readError(response, m(msg("Could not branch this turn."))),
      };
    const body = (await response.json()) as { target: string };
    return { status: "started", threadId: body.target };
  } catch {
    return { status: "unavailable" };
  }
}

export async function startCompare(input: {
  readonly sourceThreadId: string;
  readonly messageId?: string | undefined;
  readonly prompt: string;
  readonly models: ReadonlyArray<ModelSelection>;
  readonly projectId?: string | undefined;
}): Promise<{ readonly threads: ReadonlyArray<string> } | { readonly error: string }> {
  try {
    const response = await lcPost("/api/localchat/variants/compare", input);
    if (!response.ok)
      return { error: await readError(response, m(msg("Could not start the comparison."))) };
    return (await response.json()) as { threads: ReadonlyArray<string> };
  } catch {
    return { error: m(msg("Could not reach the local server.")) };
  }
}

export async function chooseVariant(groupId: string, threadId: string): Promise<boolean> {
  try {
    return (await lcPost("/api/localchat/variants/winner", { groupId, threadId })).ok;
  } catch {
    return false;
  }
}

/** Opens a sibling chat once its shell reached this window. */
export function useOpenVariantThread(environmentId: EnvironmentId) {
  const navigate = useNavigate();
  return async (threadId: string) => {
    const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
    if (!(await waitForThreadShell(ref))) return false;
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    return true;
  };
}

/** `< 2 / 3 >`: steps between the answers a turn has, each a sibling chat. */
export function VariantSwitcher(props: {
  readonly threadRef: ScopedThreadRef;
  readonly userMessageId: string;
}) {
  const gt = useGT();
  const group = useVariantGroup(props.threadRef.threadId, props.userMessageId);
  const open = useOpenVariantThread(props.threadRef.environmentId);
  if (group === undefined) return null;
  const index = group.siblings.findIndex(
    (sibling) => sibling.threadId === props.threadRef.threadId,
  );
  if (index < 0) return null;
  const go = (offset: number) => {
    const target = group.siblings[index + offset];
    if (target === undefined) return;
    // The chosen sibling is the one the sidebar shows for this conversation.
    void chooseVariant(group.id, target.threadId).then(() => open(target.threadId));
  };
  return (
    <span
      className="inline-flex select-none items-center gap-0.5 text-muted-foreground"
      role="group"
      aria-label={gt`Versions of this reply`}
    >
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        disabled={index === 0}
        onClick={() => go(-1)}
        aria-label={gt`Previous version`}
      >
        <ChevronLeftIcon className="size-3" />
      </Button>
      <span className="min-w-8 text-center text-xs tabular-nums">
        {index + 1} / {group.siblings.length}
      </span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        disabled={index === group.siblings.length - 1}
        onClick={() => go(1)}
        aria-label={gt`Next version`}
      >
        <ChevronRightIcon className="size-3" />
      </Button>
    </span>
  );
}

export interface ModelChoice {
  readonly key: string;
  readonly selection: ModelSelection;
  readonly provider: string;
  readonly label: string;
}

/** Every model of every connected provider, starred ones first. */
export function useModelChoices(
  environmentId: EnvironmentId,
  /** Leaves out models this chat's project-only space does not allow. */
  forThreadId?: string,
): ReadonlyArray<ModelChoice> {
  const allowedDrivers = useVariantStore((state) =>
    forThreadId === undefined ? undefined : state.allowedDriversByThread[forThreadId],
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const favorites = useEnvironmentModelPreferences(environmentId).favorites.map(
    (favorite) => `${favorite.provider}:${favorite.model}`,
  );
  if (!config) return [];
  const entries = brandProviderInstanceEntries(
    deriveProviderInstanceEntries(config.providers),
    config.settings,
  ).filter(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.isAvailable &&
      (allowedDrivers === undefined || allowedDrivers.includes(entry.driverKind)),
  );
  const choices = entries.flatMap((entry) =>
    entry.models.map((model): ModelChoice => ({
      key: `${entry.instanceId}:${model.slug}`,
      selection: { instanceId: entry.instanceId, model: model.slug },
      provider: entry.displayName,
      label: getDisplayModelName(model),
    })),
  );
  const rank = (choice: ModelChoice) => {
    const index = favorites.indexOf(choice.key);
    return index < 0 ? favorites.length : index;
  };
  return choices.toSorted((left, right) => rank(left) - rank(right));
}

/** Regenerate, and beside it the same question put to another model. Both keep the old answer. */
export function RegenerateControls(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
  readonly disabled: boolean;
  /** The pre-variant regenerate, for a host without LocalChat's API. */
  readonly fallback: () => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const open = useOpenVariantThread(props.threadRef.environmentId);
  const choices = useModelChoices(props.threadRef.environmentId, props.threadRef.threadId);
  const favorites = useEnvironmentModelPreferences(props.threadRef.environmentId).favorites.map(
    (favorite) => `${favorite.provider}:${favorite.model}`,
  );
  const available = useVariantsAvailable();
  const run = async (modelSelection?: ModelSelection) => {
    setBusy(true);
    const outcome = await branchVariant({
      sourceThreadId: props.threadRef.threadId,
      messageId: props.messageId,
      modelSelection,
    });
    if (outcome.status === "started") await open(outcome.threadId);
    else if (outcome.status === "unavailable") props.fallback();
    else toastManager.add({ type: "error", title: outcome.message });
    setBusy(false);
  };
  const providers = [...new Set(choices.map((choice) => choice.provider))];
  return (
    <span className="inline-flex items-center">
      <SharedTooltipTrigger
        label={gt`Regenerate response`}
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={props.disabled || busy}
            onClick={() => void run()}
            aria-label={gt`Regenerate response`}
          />
        }
      >
        <RefreshCwIcon className={busy ? "size-3 motion-safe:animate-pulse" : "size-3"} />
      </SharedTooltipTrigger>
      {available && choices.length > 0 ? (
        <Menu>
          <SharedTooltipTrigger
            label={gt`Retry with another model`}
            render={
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={props.disabled || busy}
                    aria-label={gt`Retry with another model`}
                  />
                }
              />
            }
          >
            <ChevronDownIcon className="size-3" />
          </SharedTooltipTrigger>
          <MenuPopup side="top" align="start" className="max-h-80 min-w-56">
            {providers.map((provider) => (
              <MenuGroup key={provider}>
                <MenuGroupLabel>{provider}</MenuGroupLabel>
                {choices
                  .filter((choice) => choice.provider === provider)
                  .map((choice) => (
                    <MenuItem key={choice.key} onClick={() => void run(choice.selection)}>
                      <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                      {favorites.includes(choice.key) ? (
                        <StarIcon className="size-3 fill-current text-warning" aria-hidden />
                      ) : null}
                    </MenuItem>
                  ))}
              </MenuGroup>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </span>
  );
}
