import { useGT } from "gt-react";
import { CheckIcon, KeyRoundIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { cn } from "~/lib/utils";
import { lcPost } from "../api";
import type { PluginRecord } from "./api";

export type ImageGenBackendId = "openai" | "gemini" | "codex-subscription";

export interface ImageGenSetupPanelProps {
  readonly plugin: PluginRecord;
  readonly onUpdated?: (plugin?: PluginRecord) => void | Promise<void>;
}

function initialBackendOf(plugin: PluginRecord): ImageGenBackendId {
  const raw = plugin.config.backend ?? plugin.config.provider;
  if (raw === "gemini") return "gemini";
  if (raw === "codex-subscription" || raw === "chatgpt") return "codex-subscription";
  return "openai";
}

async function parseResponse<T>(response: Response, fallbackError: string): Promise<T> {
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.error || fallbackError);
  }
  return payload as T;
}

export function ImageGenSetupPanel({ plugin, onUpdated }: ImageGenSetupPanelProps) {
  const gt = useGT();
  const [backend, setBackend] = useState<ImageGenBackendId>(() => initialBackendOf(plugin));
  const [apiKey, setApiKey] = useState("");
  const [optInConfirmed, setOptInConfirmed] = useState(plugin.config.optInConfirmed === true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const backends: ReadonlyArray<{
    readonly id: ImageGenBackendId;
    readonly title: string;
    readonly description: string;
    readonly badge?: string;
  }> = [
    {
      id: "openai",
      title: gt`OpenAI API Key`,
      description: gt`Generates high-resolution PNG images with gpt-image-1 using your own OpenAI API key.`,
    },
    {
      id: "gemini",
      title: gt`Google Gemini Imagen API Key`,
      description: gt`Generates PNG images with Google Imagen 3 using your Gemini API key.`,
    },
    {
      id: "codex-subscription",
      title: gt`ChatGPT Subscription (opt-in)`,
      description: gt`Uses your signed-in ChatGPT / Codex CLI subscription instead of a separate API key.`,
      badge: gt`Opt-in`,
    },
  ];

  const handleSave = async () => {
    if (backend === "codex-subscription" && !optInConfirmed) {
      setFeedback({
        kind: "error",
        text: gt`Confirm the opt-in disclosure to use ChatGPT Subscription image generation.`,
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/plugins/image-gen/config", {
        backend,
        ...(backend !== "codex-subscription" && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(backend === "codex-subscription" ? { optInConfirmed } : {}),
      });
      const data = await parseResponse<{ plugin?: PluginRecord }>(
        response,
        gt`Could not save Image Generation settings.`,
      );
      setApiKey("");
      setFeedback({ kind: "ok", text: gt`Image Generation settings saved.` });
      await onUpdated?.(data.plugin);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not save Image Generation settings.`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/plugins/image-gen/config", {
        backend,
        clearKey: true,
        ...(backend === "codex-subscription" ? { optInConfirmed } : {}),
      });
      const data = await parseResponse<{ plugin?: PluginRecord }>(
        response,
        gt`Could not remove saved API key.`,
      );
      setApiKey("");
      setFeedback({ kind: "ok", text: gt`Saved API key cleared.` });
      await onUpdated?.(data.plugin);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not remove saved API key.`,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>{gt`Image generation backend`}</Label>
        <div className="space-y-2">
          {backends.map((item) => {
            const selected = backend === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setBackend(item.id)}
                className={cn(
                  "flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-3.5 py-2.5 text-left transition-colors",
                  selected
                    ? "border-primary bg-primary/8"
                    : "border-border/75 bg-background hover:bg-accent/40",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">{item.title}</span>
                  {item.badge ? (
                    <Badge variant="warning" size="sm">
                      {item.badge}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{item.description}</p>
              </button>
            );
          })}
        </div>
      </div>

      {backend === "codex-subscription" ? (
        <div className="space-y-3 rounded-lg border border-warning/35 bg-warning/10 p-3.5">
          <div className="flex items-start gap-2.5 text-xs text-warning-foreground">
            <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 font-medium">
                <span>{gt`External prompt disclosure`}</span>
                <Badge variant="warning" size="sm">
                  {gt`Disabled in Project-only & Vault`}
                </Badge>
              </div>
              <p className="leading-relaxed">
                {gt`Image prompts are sent to ChatGPT through your signed-in Codex subscription. This backend is automatically blocked in Project-only spaces and Vault mode.`}
              </p>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={optInConfirmed}
              onChange={(e) => setOptInConfirmed(e.target.checked)}
              className="mt-0.5 accent-primary"
            />
            <span>
              {gt`I understand prompts will be sent via ChatGPT and want to opt in to this backend.`}
            </span>
          </label>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="image-gen-setup-key">
              {backend === "gemini" ? gt`Google Gemini API key` : gt`OpenAI API key`}
            </Label>
            {plugin.hasSecret ? (
              <div className="flex items-center gap-2">
                <Badge variant="success" size="sm">
                  <KeyRoundIcon className="size-3" aria-hidden="true" />
                  {gt`Key saved`}
                </Badge>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={saving}
                  onClick={() => void handleClearKey()}
                >
                  {gt`Clear`}
                </Button>
              </div>
            ) : null}
          </div>
          <Input
            id="image-gen-setup-key"
            type="password"
            font="mono"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              plugin.hasSecret
                ? gt`Enter a new key to replace the saved key`
                : backend === "gemini"
                  ? gt`Paste your Gemini API key`
                  : gt`Paste your OpenAI API key`
            }
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            {gt`Your API key is encrypted locally via LocalChat Secrets. Generated PNGs are saved into Space -> Images.`}
          </p>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button size="sm" disabled={saving} onClick={() => void handleSave()}>
          <CheckIcon className="size-3.5" aria-hidden="true" />
          {saving ? gt`Saving…` : gt`Save`}
        </Button>
      </div>

      {feedback ? (
        <p
          className={cn(
            "rounded-lg border px-3 py-2 text-xs",
            feedback.kind === "ok"
              ? "border-success/30 bg-success/10 text-success-foreground"
              : "border-destructive/30 bg-destructive/10 text-destructive",
          )}
        >
          {feedback.text}
        </p>
      ) : null}
    </div>
  );
}
