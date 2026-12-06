import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ProviderInstanceId,
  scheduledTaskThreadMode,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { FileTextIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import {
  scheduledTaskDefaultModel,
  toDateTimeLocalValue,
  weekdayShortLabel,
} from "../../components/settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../../components/settings/settingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { requestConfirmDialog } from "../../confirmDialog";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  appendLinkedSpaceTarget,
  createScheduledSpaceTarget,
  extractLinkedSpaceTarget,
  stripLinkedSpaceTarget,
  type LinkedSpaceTarget,
} from "./api";
import type { ScheduledTaskTemplate } from "./templates";

export type LocalScheduleKind = "daily" | "weekly" | "interval" | "once";
export type IntervalUnit = "minutes" | "hours";
export type SimpleThreadBehavior = "new_thread" | "continue";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = [
  msg({ context: "two-letter Sunday" })`Su`,
  msg({ context: "two-letter Monday" })`Mo`,
  msg({ context: "two-letter Tuesday" })`Tu`,
  msg({ context: "two-letter Wednesday" })`We`,
  msg({ context: "two-letter Thursday" })`Th`,
  msg({ context: "two-letter Friday" })`Fr`,
  msg({ context: "two-letter Saturday" })`Sa`,
] as const;

interface EditorDraft {
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleKind: LocalScheduleKind;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlySet<number>;
  readonly intervalValue: string;
  readonly intervalUnit: IntervalUnit;
  readonly runAt: string;
  readonly savedRunAt: string;
  readonly threadBehavior: SimpleThreadBehavior;
  readonly modelSelection: ModelSelection | null;
  readonly updateSpacePage: boolean;
  readonly spacePageTitle: string;
  readonly existingSpaceTarget: LinkedSpaceTarget | null;
}

function defaultRunAtDate(): Date {
  return new Date(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000);
}

function buildInitialDraft(
  task: ScheduledTask | null,
  template: ScheduledTaskTemplate | null,
  resolveMessage: ReturnType<typeof useMessages>,
): EditorDraft {
  if (task) {
    const linkedTarget = extractLinkedSpaceTarget(task.prompt);
    const cleanPrompt = linkedTarget ? stripLinkedSpaceTarget(task.prompt) : task.prompt;
    const schedule = task.schedule;

    let scheduleKind: LocalScheduleKind = "daily";
    let timeOfDay = "09:00";
    let weekdays: ReadonlySet<number> = new Set([1, 2, 3, 4, 5]);
    let intervalValue = "60";
    let intervalUnit: IntervalUnit = "minutes";
    let runAt = "";
    let savedRunAt = "";

    if (schedule.type === "fixed_time") {
      timeOfDay = schedule.timeOfDay.padStart(5, "0");
      const days = schedule.weekdays ?? [];
      if (days.length > 0 && days.length < 7) {
        scheduleKind = "weekly";
        weekdays = new Set(days);
      } else {
        scheduleKind = "daily";
        weekdays = new Set([0, 1, 2, 3, 4, 5, 6]);
      }
    } else if (schedule.type === "interval") {
      scheduleKind = "interval";
      const totalMinutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
      if (totalMinutes >= 60 && totalMinutes % 60 === 0) {
        intervalUnit = "hours";
        intervalValue = String(totalMinutes / 60);
      } else {
        intervalUnit = "minutes";
        intervalValue = String(totalMinutes);
      }
    } else if (schedule.type === "once") {
      scheduleKind = "once";
      runAt = toDateTimeLocalValue(new Date(schedule.runAt));
      savedRunAt = schedule.runAt;
    }

    const mode = scheduledTaskThreadMode(task);
    const threadBehavior: SimpleThreadBehavior = mode === "new_thread" ? "new_thread" : "continue";

    return {
      title: task.title,
      prompt: cleanPrompt,
      enabled: task.enabled,
      scheduleKind,
      timeOfDay,
      weekdays,
      intervalValue,
      intervalUnit,
      runAt,
      savedRunAt,
      threadBehavior,
      modelSelection: task.modelSelection,
      updateSpacePage: linkedTarget !== null,
      spacePageTitle: linkedTarget?.title ?? task.title,
      existingSpaceTarget: linkedTarget,
    };
  }

  if (template) {
    const resolvedTitle = resolveMessage(template.title);
    return {
      title: resolvedTitle,
      prompt: template.prompt,
      enabled: true,
      scheduleKind: template.scheduleKind,
      timeOfDay: template.timeOfDay,
      weekdays: new Set(template.weekdays ?? [1, 2, 3, 4, 5]),
      intervalValue: "1",
      intervalUnit: "hours",
      runAt: "",
      savedRunAt: "",
      threadBehavior: template.spacePageDefault ? "continue" : "new_thread",
      modelSelection: null,
      updateSpacePage: template.spacePageDefault === true,
      spacePageTitle: resolvedTitle,
      existingSpaceTarget: null,
    };
  }

  return {
    title: "",
    prompt: "",
    enabled: true,
    scheduleKind: "daily",
    timeOfDay: "09:00",
    weekdays: new Set([1, 2, 3, 4, 5]),
    intervalValue: "1",
    intervalUnit: "hours",
    runAt: "",
    savedRunAt: "",
    threadBehavior: "new_thread",
    modelSelection: null,
    updateSpacePage: false,
    spacePageTitle: "",
    existingSpaceTarget: null,
  };
}

export interface TaskEditorModalProps {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly template?: ScheduledTaskTemplate | null | undefined;
  readonly timeZone?: string | undefined;
  readonly onSaved?: ((task: ScheduledTask) => void) | undefined;
  readonly onDeleted?: ((taskId: ScheduledTask["id"]) => void) | undefined;
  readonly onClose: () => void;
}

export function TaskEditorModal({
  environmentId,
  task,
  template = null,
  timeZone,
  onSaved,
  onDeleted,
  onClose,
}: TaskEditorModalProps) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const environment = useEnvironment(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const allProjects = useProjects();
  const { openScratchProject } = useScratchProject();

  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });

  const [draft, setDraft] = useState<EditorDraft>(() =>
    buildInitialDraft(task, template, messages),
  );
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState<"run" | "delete" | null>(null);
  const submitPending = useRef(false);

  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const offersOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true ||
    task?.schedule.type === "once";
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const zoneLabel = scheduleTimeZoneLabel(timeZone);

  const envProjects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const defaultProject =
    (task
      ? allProjects.find((p) => p.environmentId === environmentId && p.id === task.projectId)
      : null) ??
    envProjects.find((p) => p.pinnedAt != null) ??
    envProjects[0] ??
    null;

  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    defaultProject?.id ?? null,
  );
  const firstInstance = instanceEntries[0];
  const activeSelection =
    draft.modelSelection &&
    instanceEntries.some(
      (entry) => entry.instanceId === draft.modelSelection?.instanceId && entry.enabled,
    )
      ? draft.modelSelection
      : scheduledTaskDefaultModel(settings, defaultProject, instanceEntries);
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    activeModel,
  );

  const reportError = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error),
      }),
    );
  };

  const buildSchedule = (): ScheduledTaskUpsertSchedule | null => {
    if (draft.scheduleKind === "daily") {
      if (!draft.timeOfDay) {
        reportError(gt`Invalid schedule`, gt`Choose a time of day.`);
        return null;
      }
      return {
        type: "fixed_time",
        timeOfDay: draft.timeOfDay,
      };
    }

    if (draft.scheduleKind === "weekly") {
      if (!draft.timeOfDay) {
        reportError(gt`Invalid schedule`, gt`Choose a time of day.`);
        return null;
      }
      const days = [...draft.weekdays].filter((d) => d >= 0 && d <= 6).toSorted((a, b) => a - b);
      if (days.length === 0) {
        reportError(gt`Invalid schedule`, gt`Select at least one day of the week.`);
        return null;
      }
      return {
        type: "fixed_time",
        timeOfDay: draft.timeOfDay,
        ...(days.length === 7 ? {} : { weekdays: days }),
      };
    }

    if (draft.scheduleKind === "interval") {
      const numeric = Number(draft.intervalValue);
      const multiplier = draft.intervalUnit === "hours" ? 3_600_000 : 60_000;
      const everyMs = Math.round(numeric * multiplier);
      if (!Number.isSafeInteger(everyMs) || everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS) {
        reportError(gt`Invalid interval`, gt`Enter an interval of at least one minute.`);
        return null;
      }
      return { type: "interval", everyMs };
    }

    // once
    if (!offersOnce) {
      reportError(
        gt`One-time schedules unavailable`,
        gt`This environment does not support one-time schedules yet.`,
      );
      return null;
    }
    const parsed = new Date(draft.runAt);
    if (!draft.runAt || Number.isNaN(parsed.getTime())) {
      reportError(gt`Invalid run time`, gt`Pick a date and time.`);
      return null;
    }
    if (toDateTimeLocalValue(parsed) !== draft.runAt) {
      reportError(gt`Invalid run time`, gt`That time does not exist in your time zone.`);
      return null;
    }
    const saved = draft.savedRunAt ? new Date(draft.savedRunAt) : null;
    const runAtIso =
      saved !== null && toDateTimeLocalValue(saved) === draft.runAt
        ? draft.savedRunAt
        : parsed.toISOString();
    return { type: "once", runAt: runAtIso };
  };

  const handleSave = async () => {
    if (
      submitPending.current ||
      saving ||
      !connected ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }

    const trimmedTitle = draft.title.trim();
    const trimmedPrompt = draft.prompt.trim();
    if (!trimmedTitle || !trimmedPrompt) {
      reportError(gt`Task is incomplete`, gt`Add both a title and a prompt.`);
      return;
    }
    if (!activeSelection) {
      reportError(gt`No model available`, gt`Configure a model provider before scheduling a task.`);
      return;
    }

    const schedule = buildSchedule();
    if (!schedule) return;

    submitPending.current = true;
    setSaving(true);
    try {
      let projectId: ProjectId | null = defaultProject?.id ?? null;
      if (!projectId) {
        const scratch = await openScratchProject(
          environmentId,
          gt`Could not prepare workspace for scheduled task`,
        );
        projectId = scratch?.id ?? null;
      }
      if (!projectId) {
        submitPending.current = false;
        setSaving(false);
        return;
      }

      let finalPrompt = trimmedPrompt;
      if (draft.updateSpacePage) {
        const desiredTitle = draft.spacePageTitle.trim() || trimmedTitle;
        const target =
          draft.existingSpaceTarget !== null
            ? {
                artifactId: draft.existingSpaceTarget.artifactId,
                title: desiredTitle,
              }
            : await createScheduledSpaceTarget({ title: desiredTitle });
        finalPrompt = appendLinkedSpaceTarget(trimmedPrompt, target);
      }

      const unbindThread =
        task !== null && task.threadId !== null && draft.threadBehavior === "new_thread";

      const input: ScheduledTaskUpsertInput = {
        ...(task ? { id: task.id, requireExisting: true } : {}),
        title: trimmedTitle,
        prompt: finalPrompt,
        enabled: draft.enabled,
        schedule,
        projectId,
        threadId: task && draft.threadBehavior === "continue" ? task.threadId : null,
        ...(unbindThread ? { unbindThread: true } : {}),
        ...(offersThreadModes ? { threadMode: draft.threadBehavior } : {}),
        workspaceStrategy: task?.workspaceStrategy ?? { type: "root" },
        modelSelection: activeSelection,
        runtimeMode:
          clampManagedRuntimeMode(
            environment?.serverConfig?.managedPolicy,
            task?.runtimeMode ?? "full-access",
          ) ??
          task?.runtimeMode ??
          "full-access",
        interactionMode: task?.interactionMode ?? "default",
        creationSource: "web",
      };

      const result = await upsertTask({ environmentId, input });
      if (result._tag === "Failure") {
        submitPending.current = false;
        if (!isAtomCommandInterrupted(result)) {
          reportError(gt`Could not save scheduled task`, squashAtomCommandFailure(result));
        }
        return;
      }

      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: task ? gt`Scheduled task updated` : gt`Scheduled task created`,
          description: trimmedTitle,
        }),
      );
      onSaved?.(result.value.task);
      onClose();
    } catch (error) {
      submitPending.current = false;
      reportError(gt`Could not save scheduled task`, error);
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    if (!task || saving || actionBusy !== null) return;
    setActionBusy("run");
    const result = await runNow({ environmentId, input: { id: task.id } });
    setActionBusy(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(gt`Could not run task`, squashAtomCommandFailure(result));
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Task started`,
        description: task.title,
      }),
    );
  };

  const handleDelete = async () => {
    if (!task || saving || actionBusy !== null) return;
    const confirmMessage = `${gt`Delete "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(confirmMessage, { variant: "destructive" })) ??
      window.confirm(confirmMessage);
    if (!confirmed) return;

    setActionBusy("delete");
    const result = await deleteTask({ environmentId, input: { id: task.id } });
    setActionBusy(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(gt`Could not delete task`, squashAtomCommandFailure(result));
      return;
    }
    onDeleted?.(task.id);
    onClose();
  };

  const busy = saving || actionBusy !== null;

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{task ? gt`Edit scheduled task` : gt`New scheduled task`}</DialogTitle>
          <DialogDescription>
            <T>
              Schedule a prompt to run automatically and optionally maintain a living Space page.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <fieldset disabled={busy} className="min-w-0 space-y-5">
            {!connected ? (
              <p className="text-sm text-destructive">
                <T>Reconnect your local environment before saving.</T>
              </p>
            ) : null}

            {/* Title */}
            <div className="space-y-1.5">
              <Label htmlFor="lc-sched-title">{gt`Title`}</Label>
              <Input
                id="lc-sched-title"
                placeholder={gt`e.g. Daily morning briefing`}
                value={draft.title}
                onChange={(event) => {
                  const nextTitle = event.target.value;
                  setDraft((current) => ({
                    ...current,
                    title: nextTitle,
                    spacePageTitle:
                      !current.existingSpaceTarget &&
                      (current.spacePageTitle === "" || current.spacePageTitle === current.title)
                        ? nextTitle
                        : current.spacePageTitle,
                  }));
                }}
              />
            </div>

            {/* Prompt */}
            <div className="space-y-1.5">
              <Label htmlFor="lc-sched-prompt">{gt`Prompt`}</Label>
              <Textarea
                id="lc-sched-prompt"
                rows={4}
                className="max-h-56 overflow-y-auto"
                placeholder={gt`Describe what Local Chat should do on each run…`}
                value={draft.prompt}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </div>

            {/* Schedule Builder */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>{gt`Schedule`}</Label>
                <ToggleGroup
                  aria-label={gt`Schedule cadence`}
                  value={[draft.scheduleKind]}
                  onValueChange={(values) => {
                    const next = values[0] as LocalScheduleKind | undefined;
                    if (!next) return;
                    setDraft((current) => {
                      if (next === "once" && !current.runAt) {
                        const suggested = defaultRunAtDate();
                        return {
                          ...current,
                          scheduleKind: next,
                          runAt: toDateTimeLocalValue(suggested),
                          savedRunAt: suggested.toISOString(),
                        };
                      }
                      return { ...current, scheduleKind: next };
                    });
                  }}
                >
                  <Toggle value="daily">{gt`Daily`}</Toggle>
                  <Toggle value="weekly">{gt`Weekly`}</Toggle>
                  <Toggle value="interval">{gt`Interval`}</Toggle>
                  {offersOnce ? <Toggle value="once">{gt`Once`}</Toggle> : null}
                </ToggleGroup>
              </div>

              {draft.scheduleKind === "daily" ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <Label htmlFor="lc-sched-daily-time">{gt`Run every day at`}</Label>
                  <Input
                    id="lc-sched-daily-time"
                    type="time"
                    nativeInput
                    className="w-36"
                    value={draft.timeOfDay}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                    }
                  />
                  {zoneLabel ? (
                    <span className="text-xs text-muted-foreground">{zoneLabel}</span>
                  ) : null}
                </div>
              ) : draft.scheduleKind === "weekly" ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Label htmlFor="lc-sched-weekly-time">{gt`Run at`}</Label>
                    <Input
                      id="lc-sched-weekly-time"
                      type="time"
                      nativeInput
                      className="w-36"
                      value={draft.timeOfDay}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                      }
                    />
                    {zoneLabel ? (
                      <span className="text-xs text-muted-foreground">{zoneLabel}</span>
                    ) : null}
                  </div>
                  <ToggleGroup
                    multiple
                    variant="outline"
                    size="sm"
                    aria-label={gt`Weekdays`}
                    value={[...draft.weekdays].map(String)}
                    onValueChange={(values) => {
                      if (values.length === 0) return;
                      setDraft((current) => ({
                        ...current,
                        weekdays: new Set(values.map(Number)),
                      }));
                    }}
                  >
                    {WEEKDAY_ORDER.map((day) => (
                      <Toggle
                        key={day}
                        value={String(day)}
                        aria-label={weekdayShortLabel(day, locale)}
                      >
                        {messages(WEEKDAY_SHORT[day])}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>
              ) : draft.scheduleKind === "interval" ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <Label htmlFor="lc-sched-interval-val">{gt`Run every`}</Label>
                  <Input
                    id="lc-sched-interval-val"
                    type="number"
                    nativeInput
                    min={1}
                    step={1}
                    className="w-24"
                    value={draft.intervalValue}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, intervalValue: event.target.value }))
                    }
                  />
                  <Select
                    value={draft.intervalUnit}
                    onValueChange={(value) =>
                      setDraft((current) => ({
                        ...current,
                        intervalUnit: value === "hours" ? "hours" : "minutes",
                      }))
                    }
                  >
                    <SelectTrigger size="sm" className="w-28" aria-label={gt`Interval unit`}>
                      <SelectValue>
                        {draft.intervalUnit === "hours" ? gt`Hours` : gt`Minutes`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="minutes">{gt`Minutes`}</SelectItem>
                      <SelectItem value="hours">{gt`Hours`}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2.5">
                  <Label htmlFor="lc-sched-once-at">{gt`Run once on`}</Label>
                  <Input
                    id="lc-sched-once-at"
                    type="datetime-local"
                    nativeInput
                    className="w-60"
                    value={draft.runAt}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, runAt: event.target.value }))
                    }
                  />
                </div>
              )}
            </div>

            {/* Model + Thread Behavior */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{gt`Model`}</Label>
                <ProviderModelPicker
                  environmentId={environmentId}
                  disabled={busy || !connected}
                  activeInstanceId={activeInstanceId}
                  model={activeModel}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  isComposerOwned={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onInstanceModelChange={(instanceId, model) => {
                    setDraft((current) => ({
                      ...current,
                      modelSelection: createModelSelection(instanceId, model),
                    }));
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="lc-sched-thread-mode">{gt`Conversation`}</Label>
                <Select
                  value={draft.threadBehavior}
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      threadBehavior: value === "continue" ? "continue" : "new_thread",
                    }))
                  }
                >
                  <SelectTrigger size="sm" id="lc-sched-thread-mode">
                    <SelectValue>
                      {draft.threadBehavior === "continue"
                        ? gt`Continue in the same chat`
                        : gt`Start a new chat each run`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="new_thread">{gt`Start a new chat each run`}</SelectItem>
                    <SelectItem value="continue">{gt`Continue in the same chat`}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            {/* Update a Space Page toggle */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <FileTextIcon className="size-4 text-primary" />
                    <Label htmlFor="lc-sched-space-page">{gt`Update a Space page`}</Label>
                    {draft.existingSpaceTarget ? (
                      <Badge variant="success" size="sm">
                        {gt`Linked`}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {gt`Creates a living Space page and instructs the model to keep it updated on every run.`}
                  </p>
                </div>
                <Switch
                  id="lc-sched-space-page"
                  checked={draft.updateSpacePage}
                  onCheckedChange={(checked) =>
                    setDraft((current) => ({
                      ...current,
                      updateSpacePage: checked,
                      spacePageTitle:
                        current.spacePageTitle || current.title || gt`Scheduled Briefing`,
                    }))
                  }
                />
              </div>

              {draft.updateSpacePage ? (
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="lc-sched-space-title">{gt`Space page title`}</Label>
                  <Input
                    id="lc-sched-space-title"
                    placeholder={gt`e.g. Daily Morning Briefing`}
                    value={draft.spacePageTitle}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, spacePageTitle: event.target.value }))
                    }
                  />
                </div>
              ) : null}
            </div>

            {/* Enabled toggle */}
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor="lc-sched-enabled">{gt`Active`}</Label>
                <p className="text-xs text-muted-foreground">
                  {gt`Paused tasks stay saved and can be resumed anytime.`}
                </p>
              </div>
              <Switch
                id="lc-sched-enabled"
                checked={draft.enabled}
                onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
              />
            </div>
          </fieldset>
        </DialogPanel>

        <DialogFooter className="flex flex-wrap items-center justify-between">
          <div className="flex items-center gap-2">
            {task ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !canOperate || !connected}
                  onClick={() => void handleRunNow()}
                >
                  <PlayIcon className="size-3.5" />
                  {actionBusy === "run" ? gt`Starting…` : gt`Run now`}
                </Button>
                <Button
                  size="sm"
                  variant="destructive-outline"
                  disabled={busy || !canOperate || !connected}
                  onClick={() => void handleDelete()}
                >
                  <Trash2Icon className="size-3.5" />
                  {gt`Delete`}
                </Button>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <DialogClose render={<Button variant="outline" size="sm" disabled={busy} />}>
              {gt`Cancel`}
            </DialogClose>
            <Button
              size="sm"
              disabled={busy || !canOperate || !connected}
              onClick={() => void handleSave()}
            >
              {saving ? gt`Saving…` : task ? gt`Save changes` : gt`Schedule task`}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
