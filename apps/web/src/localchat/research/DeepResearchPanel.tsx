import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  CompassIcon,
  FilePenLineIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  Loader2Icon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import {
  DEEP_RESEARCH_PHASES,
  type DeepResearchPhase,
  type DeepResearchProgressStep,
  useResearchReadiness,
  useThreadResearchProgress,
} from "./api";

export interface DeepResearchProgressCardProps {
  readonly threadId: string | null | undefined;
  readonly isWorking?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly className?: string | undefined;
}

export interface DeepResearchReadinessBannerProps {
  readonly scope: string;
  readonly threadId?: string | undefined;
  readonly onOpenPlugins?: (() => void) | undefined;
  readonly onOpenSources?: (() => void) | undefined;
  readonly className?: string | undefined;
}

function getLatestRunSteps(
  steps: ReadonlyArray<DeepResearchProgressStep>,
): ReadonlyArray<DeepResearchProgressStep> {
  if (steps.length === 0) return steps;
  let runStart = 0;
  for (let i = 1; i < steps.length; i++) {
    if (steps[i]?.phase === "planning" && steps[i - 1]?.phase === "complete") {
      runStart = i;
    }
  }
  return steps.slice(runStart);
}

function phaseIndex(phase: DeepResearchPhase): number {
  return DEEP_RESEARCH_PHASES.indexOf(phase);
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function PhaseIcon({
  phase,
  spinning = false,
  className,
}: {
  readonly phase: DeepResearchPhase;
  readonly spinning?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  if (spinning && phase !== "complete") {
    return <Loader2Icon className={cn("size-3.5 animate-spin", className)} aria-hidden="true" />;
  }
  switch (phase) {
    case "planning":
      return <CompassIcon className={cn("size-3.5", className)} aria-hidden="true" />;
    case "searching":
      return <SearchIcon className={cn("size-3.5", className)} aria-hidden="true" />;
    case "reading":
      return <BookOpenIcon className={cn("size-3.5", className)} aria-hidden="true" />;
    case "synthesizing":
      return <FilePenLineIcon className={cn("size-3.5", className)} aria-hidden="true" />;
    case "complete":
      return <CheckCircle2Icon className={cn("size-3.5", className)} aria-hidden="true" />;
  }
}

/**
 * Collapsible live Deep Research step card rendered inside the chat timeline while a
 * Deep Research turn is running or once it completes.
 */
export function DeepResearchProgressCard({
  threadId,
  isWorking = false,
  defaultOpen,
  className,
}: DeepResearchProgressCardProps) {
  const gt = useGT();
  const { steps } = useThreadResearchProgress(threadId);
  const runSteps = getLatestRunSteps(steps);
  const latestStep = runSteps.length > 0 ? runSteps[runSteps.length - 1] : null;
  const firstStep = runSteps.length > 0 ? runSteps[0] : null;

  const isComplete = latestStep?.phase === "complete";
  const activeRunning = Boolean(isWorking) && !isComplete;

  const [userOpen, setUserOpen] = useState<boolean | null>(defaultOpen ?? null);
  const open = userOpen ?? activeRunning;

  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ticks elapsed duration once per second while Deep Research is actively running.
  useEffect(() => {
    if (!activeRunning) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeRunning]);

  if (!latestStep || !firstStep) return null;

  const phaseLabels: Record<DeepResearchPhase, string> = {
    planning: gt`Planning`,
    searching: gt`Searching`,
    reading: gt`Reading`,
    synthesizing: gt`Synthesizing`,
    complete: gt`Complete`,
  };

  const uniqueQueries: string[] = [];
  const seenQueries = new Set<string>();
  let maxSourcesRead = 0;

  for (const step of runSteps) {
    if (step.sourcesRead !== undefined && step.sourcesRead > maxSourcesRead) {
      maxSourcesRead = step.sourcesRead;
    }
    if (step.queries) {
      for (const query of step.queries) {
        const normalized = query.trim();
        const key = normalized.toLowerCase();
        if (normalized.length > 0 && !seenQueries.has(key)) {
          seenQueries.add(key);
          uniqueQueries.push(normalized);
        }
      }
    }
  }

  const startMs = Date.parse(firstStep.at);
  const endMs = activeRunning ? nowMs : Date.parse(latestStep.at);
  const elapsedMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
  const currentPhaseIdx = phaseIndex(latestStep.phase);

  return (
    <div
      className={cn(
        "my-2.5 overflow-hidden rounded-xl border border-border/80 bg-card/75 shadow-xs backdrop-blur-xs",
        activeRunning && "border-primary/35",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/45"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-lg border",
              isComplete
                ? "border-success/30 bg-success/10 text-success-foreground"
                : activeRunning
                  ? "border-primary/35 bg-primary/10 text-primary"
                  : "border-border bg-muted/60 text-muted-foreground",
            )}
          >
            <PhaseIcon phase={latestStep.phase} spinning={activeRunning} />
          </span>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold tracking-tight text-foreground">
                {gt`Deep Research`}
              </span>
              <span
                className={cn(
                  "inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium",
                  isComplete
                    ? "bg-success/15 text-success-foreground"
                    : activeRunning
                      ? "bg-primary/12 text-primary"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {activeRunning
                  ? gt`${phaseLabels[latestStep.phase]}…`
                  : isComplete
                    ? gt`Research complete`
                    : phaseLabels[latestStep.phase]}
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{latestStep.summary}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-2xs text-muted-foreground tabular-nums">
          {uniqueQueries.length > 0 ? (
            <span className="hidden items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 sm:inline-flex">
              <SearchIcon className="size-3" aria-hidden="true" />
              <span>{gt`${uniqueQueries.length} queries`}</span>
            </span>
          ) : null}
          {maxSourcesRead > 0 ? (
            <span className="hidden items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 sm:inline-flex">
              <BookOpenIcon className="size-3" aria-hidden="true" />
              <span>{gt`${maxSourcesRead} sources`}</span>
            </span>
          ) : null}
          {elapsedMs > 0 || activeRunning ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5">
              <ClockIcon className="size-3" aria-hidden="true" />
              <span>{formatElapsed(elapsedMs)}</span>
            </span>
          ) : null}
          {open ? (
            <ChevronUpIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
        </div>
      </button>

      {open ? (
        <div className="border-t border-border/70 px-3.5 py-3">
          {/* 5-stage horizontal phase progression */}
          <ol aria-label={gt`Research phases`} className="mb-3 flex flex-wrap items-center gap-1.5">
            {DEEP_RESEARCH_PHASES.map((phase, idx) => {
              const reached = idx < currentPhaseIdx || isComplete;
              const current = idx === currentPhaseIdx && !isComplete;
              return (
                <li
                  key={phase}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors",
                    reached
                      ? "border-success/30 bg-success/10 text-success-foreground"
                      : current
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border/60 bg-muted/35 text-muted-foreground/75",
                  )}
                >
                  <PhaseIcon phase={phase} spinning={current && activeRunning} className="size-3" />
                  <span>{phaseLabels[phase]}</span>
                </li>
              );
            })}
          </ol>

          {/* Compact mobile-visible counters */}
          {uniqueQueries.length > 0 || maxSourcesRead > 0 ? (
            <div className="mb-2.5 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground sm:hidden">
              {uniqueQueries.length > 0 ? (
                <span>{gt`${uniqueQueries.length} queries explored`}</span>
              ) : null}
              {maxSourcesRead > 0 ? <span>{gt`${maxSourcesRead} sources read`}</span> : null}
            </div>
          ) : null}

          {/* Recorded live timeline steps */}
          <ol className="space-y-2 border-l border-border/80 pl-3">
            {runSteps.map((step) => {
              const isLatest = step === latestStep;
              return (
                <li key={`${step.at}:${step.phase}:${step.summary}`} className="relative text-xs">
                  <span
                    className={cn(
                      "absolute -left-[1.0625rem] top-1 size-2 rounded-full border",
                      step.phase === "complete"
                        ? "border-success bg-success"
                        : isLatest && activeRunning
                          ? "border-primary bg-primary"
                          : "border-border bg-background",
                    )}
                    aria-hidden="true"
                  />
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="font-medium text-foreground">{phaseLabels[step.phase]}</span>
                    <span className="text-muted-foreground">{step.summary}</span>
                    {step.sourcesRead !== undefined && step.sourcesRead > 0 ? (
                      <span className="text-2xs text-muted-foreground/80 tabular-nums">
                        ({gt`${step.sourcesRead} read`})
                      </span>
                    ) : null}
                  </div>
                  {step.queries && step.queries.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {step.queries.map((query) => (
                        <span
                          key={query}
                          className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground"
                        >
                          <SearchIcon className="size-2.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{query}</span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Compact inline notice shown in the composer when Deep Research mode is toggled on and search
 * uses the built-in keyless fallback, Web Search is disabled, or an isolated project has 0 sources.
 */
export function DeepResearchReadinessBanner({
  scope,
  threadId,
  onOpenPlugins,
  onOpenSources,
  className,
}: DeepResearchReadinessBannerProps) {
  const gt = useGT();
  const { readiness, loading } = useResearchReadiness(scope, threadId);

  if (loading || !readiness) return null;
  const { isolated } = readiness;
  if (readiness.mode === "web-and-sources" && readiness.ready && !readiness.warning) {
    return null;
  }

  const renderPluginsAction = (label: string) =>
    onOpenPlugins ? (
      <button
        type="button"
        onClick={onOpenPlugins}
        className="shrink-0 cursor-pointer rounded-md border border-current/25 px-2 py-0.5 text-2xs font-medium underline-offset-2 transition-colors hover:bg-background/50 hover:underline"
      >
        {label}
      </button>
    ) : (
      <a
        href="/plugins"
        className="shrink-0 rounded-md border border-current/25 px-2 py-0.5 text-2xs font-medium underline-offset-2 transition-colors hover:bg-background/50 hover:underline"
      >
        {label}
      </a>
    );

  // Case 1: Isolated project with 0 sources -> blocked until sources are added
  if (!readiness.ready && isolated) {
    return (
      <div
        role="status"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-surface px-3 py-1.5 text-xs text-warning-foreground",
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            {gt`Project-only mode blocks internet access and this project has no indexed sources yet. Upload files in Project Sources to run Deep Research.`}
          </span>
        </div>
        {onOpenSources ? (
          <button
            type="button"
            onClick={onOpenSources}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-current/25 px-2 py-0.5 text-2xs font-medium transition-colors hover:bg-background/50"
          >
            <FolderOpenIcon className="size-3" aria-hidden="true" />
            <span>{gt`Open Project Sources`}</span>
          </button>
        ) : null}
      </div>
    );
  }

  // Case 2: Web Search disabled and 0 sources -> blocked until user enables Web Search or adds sources
  if (!readiness.ready) {
    return (
      <div
        role="status"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-surface px-3 py-1.5 text-xs text-warning-foreground",
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            {gt`Web Search is turned off and no project sources are available. Enable Web Search in Plugins or upload project sources to run Deep Research.`}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {renderPluginsAction(gt`Open Plugins`)}
          {onOpenSources ? (
            <button
              type="button"
              onClick={onOpenSources}
              className="shrink-0 cursor-pointer rounded-md border border-current/25 px-2 py-0.5 text-2xs font-medium transition-colors hover:bg-background/50"
            >
              {gt`Project Sources`}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  // Case 3: Built-in keyless web fallback -> honest best-effort coverage notice
  if (readiness.mode === "builtin-web") {
    return (
      <div
        role="status"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground",
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <GlobeIcon className="size-3.5 shrink-0 text-foreground/75" aria-hidden="true" />
          <span className="min-w-0">
            {gt`Using built-in keyless web search (best-effort coverage). Add a Brave or Tavily key in Plugins for broader real-time results.`}
          </span>
        </div>
        {renderPluginsAction(gt`Configure Web Search`)}
      </div>
    );
  }

  // Case 4: Sources-only ready (isolated project with sources, or Web Search disabled with sources)
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/45 px-3 py-1.5 text-xs text-muted-foreground",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {isolated ? (
          <ShieldCheckIcon className="size-3.5 shrink-0 text-foreground/75" aria-hidden="true" />
        ) : (
          <FileTextIcon className="size-3.5 shrink-0 text-foreground/75" aria-hidden="true" />
        )}
        <span className="min-w-0">
          {isolated
            ? gt`Project-only mode: Deep Research stays strictly inside your ${readiness.sourceCount} indexed project sources (no internet access).`
            : gt`Web Search is off: Deep Research will search only your ${readiness.sourceCount} indexed sources.`}
        </span>
      </div>
      {!isolated ? renderPluginsAction(gt`Open Plugins`) : null}
    </div>
  );
}
