import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  scheduledTaskThreadMode,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { msg, useGT, useLocale, useMessages, type Msg } from "gt-react";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CalendarCheck2Icon,
  Clock3Icon,
  CpuIcon,
  FileTextIcon,
  MailIcon,
  MessageSquareIcon,
  MoonIcon,
  NewspaperIcon,
  PauseIcon,
  PencilIcon,
  PlaneIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UtensilsIcon,
  WalletIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { ScheduledRelativeLabel } from "../../components/settings/ScheduledTasksSettings";
import {
  scheduleLabel,
  weekdayShortLabel,
} from "../../components/settings/scheduledTasksSettings.logic";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { SidebarInset, SidebarTrigger } from "../../components/ui/sidebar";
import { Spinner } from "../../components/ui/spinner";
import { Switch } from "../../components/ui/switch";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatDateTimeTimestamp, formatTimeOfDay } from "../../timestampFormat";
import { usePlugins } from "../plugins/api";
import { extractLinkedSpaceTarget, stripLinkedSpaceTarget } from "./api";
import { TaskEditorModal } from "./TaskEditorModal";
import {
  SCHEDULED_TASK_TEMPLATES,
  type ScheduledTaskTemplate,
  type TemplateIconId,
} from "./templates";

const TEMPLATE_ICONS: Readonly<Record<TemplateIconId, LucideIcon>> = {
  finances: WalletIcon,
  meals: UtensilsIcon,
  email: MailIcon,
  sleep: MoonIcon,
  flights: PlaneIcon,
  briefing: NewspaperIcon,
};

const RUN_STATUS_LABELS: Readonly<Record<ScheduledTask["lastRunStatus"], string | Msg>> = {
  never: msg("Never run"),
  running: msg({ context: "scheduled task run status" })`Running`,
  succeeded: msg("Succeeded"),
  failed: msg({ context: "scheduled task run status" })`Failed`,
};

function runStatusVariant(status: ScheduledTask["lastRunStatus"]) {
  if (status === "failed") return "error" as const;
  if (status === "succeeded") return "success" as const;
  if (status === "running") return "info" as const;
  return "outline" as const;
}

function isCompletedOneShot(task: ScheduledTask): boolean {
  return task.schedule.type === "once" && task.nextRunAt === null && task.runCount > 0;
}

function isActiveTask(task: ScheduledTask): boolean {
  return task.enabled && !isCompletedOneShot(task);
}

function formatCadenceSummary(
  task: ScheduledTask,
  timestampFormat: "12-hour" | "24-hour" | "locale",
  locale: string,
  messages: ReturnType<typeof useMessages>,
): string {
  const schedule = task.schedule;
  if (schedule.type === "fixed_time") {
    const time = formatTimeOfDay(schedule.timeOfDay, timestampFormat);
    const days = [...new Set(schedule.weekdays ?? [])]
      .filter((day) => day >= 0 && day <= 6)
      .toSorted((a, b) => a - b);
    if (days.length === 0 || days.length === 7) {
      return messages(msg`Daily · ${{ time }}`);
    }
    if (days.length === 5 && days.every((d) => d >= 1 && d <= 5)) {
      return messages(msg`Weekdays · ${{ time }}`);
    }
    const dayStr = days.map((d) => weekdayShortLabel(d, locale)).join(", ");
    return messages(msg`Weekly · ${{ days: dayStr }} ${{ time }}`);
  }
  if (schedule.type === "interval") {
    const mins = Math.round(schedule.everyMs / 60_000);
    if (mins >= 60 && mins % 60 === 0) {
      return messages(msg`Every ${{ hours: mins / 60 }}h`);
    }
    return messages(msg`Every ${{ minutes: Math.max(1, mins) }}m`);
  }
  if (schedule.type === "once") {
    return messages(
      msg`Once · ${{ time: formatDateTimeTimestamp(schedule.runAt, timestampFormat) }}`,
    );
  }
  return messages(msg("Webhook"));
}

function ThreadQuickLink({
  environmentId,
  threadId,
  compact = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(ref);
  const label = compact ? gt`Open chat` : shell?.title.trim() || gt`Open chat`;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline underline-offset-2",
        compact && "shrink-0",
      )}
    >
      <MessageSquareIcon className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
      <ArrowUpRightIcon className="size-3 shrink-0 opacity-75" />
    </Link>
  );
}

interface EditorState {
  readonly task: ScheduledTask | null;
  readonly template: ScheduledTaskTemplate | null;
}

export function ScheduledWorkspace() {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const primaryEnvironment = usePrimaryEnvironment();
  const { environments } = useEnvironments();
  const activeEnvironment =
    (primaryEnvironment?.connection.phase === "connected" &&
    primaryEnvironment.serverConfig !== null
      ? primaryEnvironment
      : environments.find(
          (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
        )) ??
    primaryEnvironment ??
    environments[0] ??
    null;

  const environmentId = activeEnvironment?.environmentId ?? null;
  const connected =
    activeEnvironment !== null &&
    activeEnvironment.connection.phase === "connected" &&
    activeEnvironment.serverConfig !== null;

  const tasksQuery = useEnvironmentQuery(
    connected && environmentId !== null
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
    messages,
  );
  const canOperate = useAtomValue(
    environmentId !== null
      ? serverEnvironment.upsertScheduledTask.permissionAtom(environmentId)
      : serverEnvironment.upsertScheduledTask.permissionAtom("" as EnvironmentId),
  );

  const setEnabledCmd = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  const runNowCmd = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const deleteCmd = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });

  const { plugins } = usePlugins();

  const [selectedTaskId, setSelectedTaskId] = useState<ScheduledTaskId | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<ScheduledTaskId | null>(null);
  const [pluginPromptTemplateId, setPluginPromptTemplateId] = useState<string | null>(null);

  const tasks = tasksQuery.data?.tasks ?? [];
  const timeZone = tasksQuery.data?.timeZone;

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredTasks = normalizedQuery
    ? tasks.filter(
        (task) =>
          task.title.toLowerCase().includes(normalizedQuery) ||
          task.prompt.toLowerCase().includes(normalizedQuery),
      )
    : tasks;

  const activeTasks = filteredTasks.filter(isActiveTask);
  const inactiveTasks = filteredTasks.filter((task) => !isActiveTask(task));
  const selectedTask =
    selectedTaskId !== null ? (tasks.find((task) => task.id === selectedTaskId) ?? null) : null;

  const isPluginConnected = (pluginId: string): boolean => {
    const record = plugins.find((p) => p.id === pluginId);
    return Boolean(record && record.enabled && record.status === "ready");
  };

  const handleToggleEnabled = async (task: ScheduledTask) => {
    if (
      !environmentId ||
      busyTaskId !== null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setBusyTaskId(task.id);
    const result = await setEnabledCmd({
      environmentId,
      input: { id: task.id, enabled: !task.enabled },
    });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update task`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };

  const handleRunNow = async (task: ScheduledTask) => {
    if (
      !environmentId ||
      busyTaskId !== null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setBusyTaskId(task.id);
    const result = await runNowCmd({ environmentId, input: { id: task.id } });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not run task`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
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

  const handleDelete = async (task: ScheduledTask) => {
    if (
      !environmentId ||
      busyTaskId !== null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const confirmMessage = `${gt`Delete "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(confirmMessage, { variant: "destructive" })) ??
      window.confirm(confirmMessage);
    if (!confirmed) return;

    setBusyTaskId(task.id);
    const result = await deleteCmd({ environmentId, input: { id: task.id } });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not delete task`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
      return;
    }
    if (selectedTaskId === task.id) setSelectedTaskId(null);
  };

  const openNewTask = (template: ScheduledTaskTemplate | null = null) => {
    if (!environmentId || !connected) return;
    setPluginPromptTemplateId(null);
    setEditor({ task: null, template });
  };

  const openEditTask = (task: ScheduledTask) => {
    if (!environmentId || !connected) return;
    setEditor({ task, template: null });
  };

  const selectedLinkedSpace = selectedTask ? extractLinkedSpaceTarget(selectedTask.prompt) : null;
  const selectedCleanPrompt = selectedTask ? stripLinkedSpaceTarget(selectedTask.prompt) : "";

  return (
    <SidebarInset className="flex h-dvh min-h-0 min-w-0 flex-row overflow-hidden">
      {/* Left Scheduled Sub-Sidebar */}
      <aside className="flex w-72 shrink-0 flex-col border-r border-border/70 bg-muted/15">
        <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
          <div className="flex min-w-0 items-center gap-2">
            <SidebarTrigger className="md:hidden" />
            <h1 className="truncate text-base font-semibold tracking-tight text-foreground">
              {gt`Scheduled`}
            </h1>
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="icon-xs"
              variant={searchOpen ? "secondary" : "ghost"}
              aria-label={searchOpen ? gt`Close filter` : gt`Search tasks`}
              onClick={() => {
                setSearchOpen((open) => !open);
                if (searchOpen) setSearchQuery("");
              }}
            >
              {searchOpen ? <XIcon className="size-3.5" /> : <SearchIcon className="size-3.5" />}
            </Button>
            <Button
              size="xs"
              disabled={!connected || !canOperate}
              onClick={() => openNewTask(null)}
            >
              <PlusIcon className="size-3.5" />
              {gt`New task`}
            </Button>
          </div>
        </div>

        {searchOpen ? (
          <div className="px-3 pb-3">
            <InputGroup>
              <InputGroupAddon>
                <SearchIcon className="size-3.5 text-muted-foreground" />
              </InputGroupAddon>
              <InputGroupInput
                size="compact"
                autoFocus
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={gt`Filter tasks…`}
              />
            </InputGroup>
          </div>
        ) : null}

        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {!connected ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              {gt`Connect your local environment to manage scheduled tasks.`}
            </div>
          ) : tasksQuery.error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              {tasksQuery.error}
            </div>
          ) : tasksQuery.data === null ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
              <Spinner size="sm" />
              {gt`Loading tasks…`}
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="px-3 py-8 text-center">
              <p className="text-xs font-medium text-foreground">
                {normalizedQuery ? gt`No matching tasks` : gt`No scheduled tasks yet`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {normalizedQuery
                  ? gt`Try a different search term.`
                  : gt`Pick a starter template or create a custom task.`}
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Active Section */}
              <section aria-label={gt`Active tasks`} className="space-y-1">
                <div className="flex items-center justify-between px-2.5 py-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  <span>{gt`Active`}</span>
                  <span>{activeTasks.length}</span>
                </div>
                {activeTasks.length === 0 ? (
                  <p className="px-2.5 py-1.5 text-xs text-muted-foreground/80">
                    {gt`No active tasks`}
                  </p>
                ) : (
                  activeTasks.map((task) => {
                    const selected = selectedTask?.id === task.id;
                    const rowBusy = busyTaskId === task.id;
                    const cadence = formatCadenceSummary(task, timestampFormat, locale, messages);
                    return (
                      <div
                        key={task.id}
                        className={cn(
                          "group rounded-xl border p-2.5 transition-colors",
                          selected
                            ? "border-primary/40 bg-accent/80"
                            : "border-transparent hover:border-border/60 hover:bg-accent/40",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedTaskId(task.id)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {task.title}
                              </span>
                              {task.lastRunStatus === "running" ? (
                                <span
                                  className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary"
                                  aria-label={gt`Running`}
                                />
                              ) : task.lastRunStatus === "failed" ? (
                                <AlertCircleIcon
                                  className="size-3.5 shrink-0 text-destructive"
                                  aria-label={gt`Last run failed`}
                                />
                              ) : null}
                            </div>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {cadence}
                            </p>
                          </button>

                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              disabled={rowBusy || !canOperate}
                              aria-label={gt`Run ${{ title: task.title }} now`}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleRunNow(task);
                              }}
                            >
                              <PlayIcon className="size-3" />
                            </Button>
                            <Switch
                              checked={task.enabled}
                              disabled={rowBusy || !canOperate}
                              aria-label={gt`Pause or resume ${{ title: task.title }}`}
                              onCheckedChange={() => void handleToggleEnabled(task)}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </section>

              {/* Completed / Paused Section */}
              {inactiveTasks.length > 0 ? (
                <section aria-label={gt`Completed and paused tasks`} className="space-y-1">
                  <div className="flex items-center justify-between px-2.5 py-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                    <span>{gt`Completed / Paused`}</span>
                    <span>{inactiveTasks.length}</span>
                  </div>
                  {inactiveTasks.map((task) => {
                    const selected = selectedTask?.id === task.id;
                    const completed = isCompletedOneShot(task);
                    const rowBusy = busyTaskId === task.id;
                    return (
                      <div
                        key={task.id}
                        className={cn(
                          "group rounded-xl border p-2.5 transition-colors",
                          selected
                            ? "border-primary/40 bg-accent/80"
                            : "border-transparent hover:border-border/60 hover:bg-accent/40",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedTaskId(task.id)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-muted-foreground group-hover:text-foreground">
                                {task.title}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                              <Badge variant={completed ? "success" : "secondary"} size="sm">
                                {completed ? gt`Completed` : gt`Paused`}
                              </Badge>
                              {task.lastRunAt ? (
                                <span>
                                  <ScheduledRelativeLabel value={task.lastRunAt} />
                                </span>
                              ) : null}
                            </div>
                          </button>

                          {!completed ? (
                            <Switch
                              checked={task.enabled}
                              disabled={rowBusy || !canOperate}
                              aria-label={gt`Resume ${{ title: task.title }}`}
                              onCheckedChange={() => void handleToggleEnabled(task)}
                            />
                          ) : null}
                        </div>

                        {task.threadId !== null && environmentId !== null ? (
                          <div className="mt-2 border-t border-border/40 pt-1.5">
                            <ThreadQuickLink
                              environmentId={environmentId}
                              threadId={task.threadId}
                              compact
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </section>
              ) : null}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="scrollbar-gutter-both flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {selectedTask && environmentId !== null ? (
          /* Task Detail Panel */
          <div className="mx-auto w-full max-w-3xl space-y-6 px-6 py-8">
            <div className="flex items-center justify-between gap-3">
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => setSelectedTaskId(null)}
                className="-ml-2"
              >
                <ArrowLeftIcon className="size-3.5" />
                {gt`All templates`}
              </Button>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="default"
                  disabled={busyTaskId === selectedTask.id || !canOperate || !connected}
                  onClick={() => void handleRunNow(selectedTask)}
                >
                  <PlayIcon className="size-3.5" />
                  {gt`Run now`}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyTaskId === selectedTask.id || !canOperate || !connected}
                  onClick={() => openEditTask(selectedTask)}
                >
                  <PencilIcon className="size-3.5" />
                  {gt`Edit`}
                </Button>
                {!isCompletedOneShot(selectedTask) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyTaskId === selectedTask.id || !canOperate || !connected}
                    onClick={() => void handleToggleEnabled(selectedTask)}
                  >
                    {selectedTask.enabled ? (
                      <>
                        <PauseIcon className="size-3.5" />
                        {gt`Pause`}
                      </>
                    ) : (
                      <>
                        <PlayIcon className="size-3.5" />
                        {gt`Resume`}
                      </>
                    )}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="destructive-outline"
                  disabled={busyTaskId === selectedTask.id || !canOperate || !connected}
                  onClick={() => void handleDelete(selectedTask)}
                >
                  <Trash2Icon className="size-3.5" />
                  {gt`Delete`}
                </Button>
              </div>
            </div>

            {/* Header Summary */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                  {selectedTask.title}
                </h2>
                <Badge
                  variant={
                    isCompletedOneShot(selectedTask)
                      ? "success"
                      : selectedTask.enabled
                        ? "info"
                        : "secondary"
                  }
                >
                  {isCompletedOneShot(selectedTask)
                    ? gt`Completed`
                    : selectedTask.enabled
                      ? gt`Active`
                      : gt`Paused`}
                </Badge>
                {selectedTask.lastRunStatus !== "never" ? (
                  <Badge variant={runStatusVariant(selectedTask.lastRunStatus)}>
                    {messages(RUN_STATUS_LABELS[selectedTask.lastRunStatus])}
                  </Badge>
                ) : null}
              </div>
              <p className="text-sm text-muted-foreground">
                {scheduleLabel(
                  selectedTask.schedule,
                  timestampFormat,
                  timeZone,
                  selectedTask.nextRunAt,
                  messages,
                  locale,
                )}
              </p>
            </div>

            {selectedTask.lastRunError ? (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
              >
                <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium">{gt`Last run error`}</p>
                  <p className="break-words text-xs opacity-90">{selectedTask.lastRunError}</p>
                </div>
              </div>
            ) : null}

            {/* Metadata Grid */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-border/70 bg-card/70 p-4">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Clock3Icon className="size-3.5" />
                  {gt`Schedule & timing`}
                </div>
                <div className="mt-2 space-y-1 text-sm">
                  <p className="font-medium text-foreground">
                    {selectedTask.enabled && selectedTask.nextRunAt ? (
                      <>
                        {gt`Next run`}: <ScheduledRelativeLabel value={selectedTask.nextRunAt} />
                      </>
                    ) : isCompletedOneShot(selectedTask) ? (
                      gt`One-time run completed`
                    ) : (
                      gt`Not currently scheduled`
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {selectedTask.lastRunAt ? (
                      <>
                        {gt`Last run`}: <ScheduledRelativeLabel value={selectedTask.lastRunAt} /> ·{" "}
                        {gt`Runs`}: {selectedTask.runCount}
                      </>
                    ) : (
                      gt`Has not run yet`
                    )}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-border/70 bg-card/70 p-4">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <CpuIcon className="size-3.5" />
                  {gt`Model & conversation`}
                </div>
                <div className="mt-2 space-y-1 text-sm">
                  <p className="truncate font-mono text-xs font-medium text-foreground">
                    {selectedTask.modelSelection.model}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {scheduledTaskThreadMode(selectedTask) === "new_thread"
                      ? gt`Starts a new chat each run`
                      : gt`Continues in the same chat`}
                  </p>
                  {selectedTask.threadId !== null ? (
                    <div className="pt-1">
                      <ThreadQuickLink
                        environmentId={environmentId}
                        threadId={selectedTask.threadId}
                      />
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Linked Space Page Card */}
            {selectedLinkedSpace ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/5 p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
                    <FileTextIcon className="size-4.5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-muted-foreground">
                      {gt`Linked living Space page`}
                    </p>
                    <p className="truncate text-sm font-semibold text-foreground">
                      {selectedLinkedSpace.title}
                    </p>
                  </div>
                </div>
                <Button size="xs" variant="outline" render={<Link to="/space" />}>
                  {gt`Open in Space`}
                  <ArrowUpRightIcon className="size-3.5" />
                </Button>
              </div>
            ) : null}

            {/* Prompt Card */}
            <div className="space-y-2 rounded-xl border border-border/70 bg-card/70 p-4">
              <div className="text-xs font-medium text-muted-foreground">{gt`Prompt`}</div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                {selectedCleanPrompt}
              </p>
            </div>
          </div>
        ) : (
          /* Empty / Starter Templates Hero */
          <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-10">
            <div className="flex flex-col items-center text-center">
              <div className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-border/80 bg-card shadow-xs">
                <CalendarCheck2Icon className="size-7 text-primary" />
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                {gt`Schedule a task`}
              </h2>
              <p className="mt-2 max-w-md text-sm text-muted-foreground">
                {gt`Local Chat can take care of ongoing tasks so you don't have to.`}
              </p>
              <div className="mt-5">
                <Button
                  size="sm"
                  disabled={!connected || !canOperate}
                  onClick={() => openNewTask(null)}
                >
                  <PlusIcon className="size-4" />
                  {gt`Create custom task`}
                </Button>
              </div>
            </div>

            {/* 2-Column Starter Templates Grid */}
            <div className="mt-10 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              {SCHEDULED_TASK_TEMPLATES.map((template) => {
                const Icon = TEMPLATE_ICONS[template.icon];
                const needsPlugin =
                  template.requiredPlugin !== undefined &&
                  !isPluginConnected(template.requiredPlugin);
                const pluginName = template.requiredPluginName
                  ? messages(template.requiredPluginName)
                  : (template.requiredPlugin ?? "");
                const showingPluginChoice = pluginPromptTemplateId === template.id;

                return (
                  <div
                    key={template.id}
                    className={cn(
                      "group relative flex flex-col justify-between rounded-2xl border border-border/75 bg-card/75 p-4 text-left transition-all",
                      showingPluginChoice
                        ? "border-primary/50 bg-card shadow-xs"
                        : "hover:border-primary/40 hover:bg-card hover:shadow-xs",
                    )}
                  >
                    <button
                      type="button"
                      disabled={!connected || !canOperate}
                      onClick={() => {
                        if (needsPlugin) {
                          setPluginPromptTemplateId(showingPluginChoice ? null : template.id);
                        } else {
                          openNewTask(template);
                        }
                      }}
                      className="flex flex-1 flex-col text-left disabled:opacity-60"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span
                          className={cn(
                            "inline-flex size-9 shrink-0 items-center justify-center rounded-xl",
                            template.accentClassName,
                          )}
                        >
                          <Icon className="size-4.5" />
                        </span>

                        {needsPlugin ? (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(event) => {
                              event.stopPropagation();
                              void navigate({ to: "/plugins" });
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                event.stopPropagation();
                                void navigate({ to: "/plugins" });
                              }
                            }}
                            className="inline-flex cursor-pointer items-center"
                          >
                            <Badge variant="warning" size="sm">
                              <PlugIcon className="size-3" />
                              {gt`Connect ${{ plugin: pluginName }}`}
                            </Badge>
                          </span>
                        ) : template.spacePageDefault ? (
                          <Badge variant="info" size="sm">
                            <FileTextIcon className="size-3" />
                            {gt`Space page`}
                          </Badge>
                        ) : null}
                      </div>

                      <h3 className="mt-3 text-sm font-semibold text-foreground">
                        {messages(template.title)}
                      </h3>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {messages(template.description)}
                      </p>

                      <div className="mt-3 flex items-center gap-1.5 text-2xs font-medium text-muted-foreground/85">
                        <Clock3Icon className="size-3" />
                        <span>{messages(template.cadenceHint)}</span>
                      </div>
                    </button>

                    {showingPluginChoice && needsPlugin ? (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
                        <Button
                          size="xs"
                          variant="default"
                          onClick={() => void navigate({ to: "/plugins" })}
                        >
                          <PlugIcon className="size-3" />
                          {gt`Connect ${{ plugin: pluginName }}`}
                        </Button>
                        <Button size="xs" variant="outline" onClick={() => openNewTask(template)}>
                          {gt`Customize prompt first`}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>

      {/* Task Editor Modal */}
      {editor && environmentId !== null ? (
        <TaskEditorModal
          key={`${environmentId}:${editor.task?.id ?? editor.template?.id ?? "new"}`}
          environmentId={environmentId}
          task={editor.task}
          template={editor.template}
          timeZone={timeZone}
          onSaved={(saved) => setSelectedTaskId(saved.id)}
          onDeleted={(deletedId) => {
            if (selectedTaskId === deletedId) setSelectedTaskId(null);
          }}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </SidebarInset>
  );
}
