import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, Columns3Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import { waitForThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";

import { loadDraftModelLimits, startCompare, useModelChoices } from "./variants";

const MAX_MODELS = 3;

/** Picks two or three models and sends them the same prompt, side by side. */
export function ComparePicker(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  /** An unsent draft: the comparison creates the chat. */
  readonly isDraft: boolean;
  readonly getPrompt: () => string;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const choices = useModelChoices(props.environmentId, props.threadId);
  const [prompt, setPrompt] = useState("");
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The menu opens this dialog by prop, which skips onOpenChange; adopt the draft's text then.
  const [wasOpen, setWasOpen] = useState(false);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      setPrompt(props.getPrompt());
      setError(null);
    }
  }

  const { open, isDraft, threadId, projectId } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks the local server which models a project-only draft may use; an open chat already knows.
  useEffect(() => {
    if (open && isDraft) void loadDraftModelLimits(threadId, projectId);
  }, [open, isDraft, threadId, projectId]);

  const toggle = (key: string) =>
    setPicked((current) =>
      current.includes(key)
        ? current.filter((entry) => entry !== key)
        : current.length >= MAX_MODELS
          ? current
          : [...current, key],
    );
  const start = async () => {
    setBusy(true);
    setError(null);
    const result = await startCompare({
      sourceThreadId: props.threadId,
      prompt: prompt.trim(),
      models: picked.flatMap((key) => {
        const choice = choices.find((candidate) => candidate.key === key);
        return choice ? [choice.selection] : [];
      }),
      ...(props.isDraft && props.projectId !== null ? { projectId: props.projectId } : {}),
    });
    if ("error" in result) {
      setError(result.error);
      setBusy(false);
      return;
    }
    props.onStarted();
    props.onOpenChange(false);
    setBusy(false);
    if (props.isDraft) {
      const ref = scopeThreadRef(props.environmentId, props.threadId);
      if (await waitForThreadShell(ref))
        await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    }
  };
  const providers = [...new Set(choices.map((choice) => choice.provider))];
  const ready = picked.length >= 2 && prompt.trim().length > 0 && !busy;

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Columns3Icon aria-hidden className="size-4.5 text-muted-foreground" />
            <DialogTitle>{gt`Compare models`}</DialogTitle>
          </div>
          <DialogDescription>
            {gt`Send one prompt to two or three models and keep the answer you prefer.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            value={prompt}
            disabled={busy}
            rows={3}
            aria-label={gt`Prompt`}
            placeholder={gt`What should they answer?`}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="mt-3 max-h-64 space-y-3 overflow-y-auto pr-1">
            {choices.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {gt`Connect a provider in Settings to compare its models.`}
              </p>
            ) : null}
            {providers.map((provider) => (
              <div key={provider}>
                <p className="mb-1 text-muted-foreground text-xs">{provider}</p>
                <div className="flex flex-wrap gap-1.5">
                  {choices
                    .filter((choice) => choice.provider === provider)
                    .map((choice) => {
                      const on = picked.includes(choice.key);
                      return (
                        <button
                          key={choice.key}
                          type="button"
                          aria-pressed={on}
                          disabled={busy || (!on && picked.length >= MAX_MODELS)}
                          onClick={() => toggle(choice.key)}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-50",
                            on
                              ? "border-primary/50 bg-primary/10 text-foreground"
                              : "border-border/70 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground",
                          )}
                        >
                          {on ? <CheckIcon aria-hidden className="size-3" /> : null}
                          {choice.label}
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}
          </div>
          {error ? (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive-foreground text-sm"
            >
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose
            render={<Button type="button" variant="outline" size="sm" disabled={busy} />}
          >
            {gt`Cancel`}
          </DialogClose>
          <Button type="button" size="sm" disabled={!ready} onClick={() => void start()}>
            {busy ? <Spinner className="size-3.5" /> : null}
            {gt`Compare ${picked.length} models`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
