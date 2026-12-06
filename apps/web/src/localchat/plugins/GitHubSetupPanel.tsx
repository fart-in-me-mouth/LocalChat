import { useGT } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  TerminalIcon,
  UnplugIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { cn } from "~/lib/utils";
import { lcPost } from "../api";
import type { PluginRecord } from "./api";

export interface GitHubSetupPanelProps {
  readonly plugin: PluginRecord;
  readonly onUpdated?: (plugin?: PluginRecord) => void | Promise<void>;
}

async function parseResponse<T>(response: Response, fallbackError: string): Promise<T> {
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.error || fallbackError);
  }
  return payload as T;
}

export function GitHubSetupPanel({ plugin, onUpdated }: GitHubSetupPanelProps) {
  const gt = useGT();
  const [patOpen, setPatOpen] = useState(plugin.config.authMode === "pat");
  const [patToken, setPatToken] = useState("");
  const [busy, setBusy] = useState<"gh" | "pat" | "disconnect" | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const isConnected = plugin.status === "ready" && Boolean(plugin.account);
  const authMode =
    plugin.config.authMode === "pat"
      ? "pat"
      : plugin.config.authMode === "gh-cli"
        ? "gh-cli"
        : null;

  const handleConnectGh = async () => {
    setBusy("gh");
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/plugins/github/connect-gh", {});
      const data = await parseResponse<{ account: string; plugin?: PluginRecord }>(
        response,
        gt`Could not connect with GitHub CLI.`,
      );
      setFeedback({
        kind: "ok",
        text: gt`Connected to GitHub as @${data.account} using GitHub CLI.`,
      });
      await onUpdated?.(data.plugin);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not connect with GitHub CLI.`,
      });
    } finally {
      setBusy(null);
    }
  };

  const handleConnectPat = async () => {
    const trimmed = patToken.trim();
    if (!trimmed) {
      setFeedback({ kind: "error", text: gt`Paste a fine-grained Personal Access Token first.` });
      return;
    }
    setBusy("pat");
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/plugins/github/connect-pat", {
        token: trimmed,
      });
      const data = await parseResponse<{ account: string; plugin?: PluginRecord }>(
        response,
        gt`Could not verify Personal Access Token.`,
      );
      setPatToken("");
      setFeedback({
        kind: "ok",
        text: gt`Connected to GitHub as @${data.account} with your Personal Access Token.`,
      });
      await onUpdated?.(data.plugin);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not verify Personal Access Token.`,
      });
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setBusy("disconnect");
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/plugins/github/disconnect", {});
      const data = await parseResponse<{ plugin?: PluginRecord }>(
        response,
        gt`Could not disconnect GitHub.`,
      );
      setPatToken("");
      setFeedback({ kind: "ok", text: gt`GitHub disconnected.` });
      await onUpdated?.(data.plugin);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not disconnect GitHub.`,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {isConnected && plugin.account ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/35 bg-success/10 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <CheckCircle2Icon
              className="size-4 shrink-0 text-success-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-foreground">{gt`Connected`}</span>
                <Badge variant="success" size="sm">
                  @{plugin.account}
                </Badge>
                {authMode ? (
                  <Badge variant="secondary" size="sm">
                    {authMode === "gh-cli" ? gt`GitHub CLI` : gt`Personal Access Token`}
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {gt`Read tools run automatically; creating issues or posting comments always asks for confirmation.`}
              </p>
            </div>
          </div>
          <Button
            variant="destructive-outline"
            size="xs"
            disabled={busy !== null}
            onClick={() => void handleDisconnect()}
          >
            <UnplugIcon className="size-3.5" aria-hidden="true" />
            {busy === "disconnect" ? gt`Disconnecting…` : gt`Disconnect`}
          </Button>
        </div>
      ) : null}

      <div className="space-y-2 rounded-lg border border-border/75 bg-muted/25 p-3.5">
        <div className="text-xs font-medium text-foreground">
          {gt`One-click local GitHub CLI connection`}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {gt`Uses your existing local GitHub CLI session (gh auth token) without copying a token into LocalChat.`}
        </p>
        <Button size="sm" disabled={busy !== null} onClick={() => void handleConnectGh()}>
          <TerminalIcon className="size-3.5" aria-hidden="true" />
          {busy === "gh" ? gt`Connecting with GitHub CLI…` : gt`Connect with GitHub CLI (gh)`}
        </Button>
      </div>

      <div className="rounded-lg border border-border/75 bg-background">
        <button
          type="button"
          onClick={() => setPatOpen((open) => !open)}
          className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
        >
          <span className="flex items-center gap-2">
            <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {gt`Or connect with a fine-grained Personal Access Token`}
          </span>
          {patOpen ? (
            <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
        </button>

        {patOpen ? (
          <div className="space-y-3 border-t border-border/70 px-3.5 py-3">
            <div className="space-y-1.5">
              <Label htmlFor="github-pat-input">{gt`Fine-grained Personal Access Token`}</Label>
              <Input
                id="github-pat-input"
                type="password"
                font="mono"
                value={patToken}
                onChange={(e) => setPatToken(e.target.value)}
                placeholder={gt`github_pat_…`}
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                {gt`Grant repository read access for PRs, issues, CI checks, and code search (plus Issues write access if you want to create issues or comments). Stored encrypted locally.`}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null || patToken.trim().length === 0}
              onClick={() => void handleConnectPat()}
            >
              {busy === "pat" ? gt`Verifying token…` : gt`Connect with token`}
            </Button>
          </div>
        ) : null}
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
