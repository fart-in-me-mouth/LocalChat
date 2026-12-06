import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CalendarIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileJsonIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LogOutIcon,
  MailIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UploadIcon,
} from "lucide-react";
import { type DragEvent, useEffect, useEffectEvent, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { lcFetch, lcPost } from "../api";
import { useLocalChatEvents } from "../events";

export type GoogleServiceId = "gmail" | "google-drive" | "google-calendar";

export interface GoogleOAuthStatus {
  readonly hasClient: boolean;
  readonly clientIdHint?: string;
  readonly connected: boolean;
  readonly email?: string;
  readonly scopes: ReadonlyArray<string>;
  readonly includeWrites: boolean;
  readonly protection: "os-keystore" | "file";
}

export interface GoogleSetupWizardProps {
  readonly activePluginId?: string | undefined;
  readonly onDone?: (() => void) | undefined;
}

const ALL_GOOGLE_SERVICES: ReadonlyArray<GoogleServiceId> = [
  "gmail",
  "google-drive",
  "google-calendar",
];

async function parseJsonOrThrow<T>(response: Response, fallback: string): Promise<T> {
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.error || fallback);
  }
  return payload as T;
}

async function fetchGoogleStatus(fallbackError: string): Promise<GoogleOAuthStatus> {
  const response = await lcFetch("/api/localchat/oauth/google/status");
  return parseJsonOrThrow<GoogleOAuthStatus>(response, fallbackError);
}

function formatScopeBadge(scope: string, gt: ReturnType<typeof useGT>): string | null {
  if (scope.endsWith("/gmail.readonly")) return gt`Gmail: Read`;
  if (scope.endsWith("/gmail.compose")) return gt`Gmail: Drafts`;
  if (scope.endsWith("/gmail.send")) return gt`Gmail: Send`;
  if (scope.endsWith("/drive.readonly")) return gt`Drive: Read`;
  if (scope.endsWith("/drive.file")) return gt`Drive: Create Docs`;
  if (scope.endsWith("/calendar.readonly")) return gt`Calendar: Read`;
  if (scope.endsWith("/calendar.events")) return gt`Calendar: Write`;
  return null;
}

export function GoogleSetupWizard({ activePluginId, onDone }: GoogleSetupWizardProps) {
  const gt = useGT();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [status, setStatus] = useState<GoogleOAuthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [dragActive, setDragActive] = useState(false);
  const [showManualFields, setShowManualFields] = useState(false);
  const [showGuideSteps, setShowGuideSteps] = useState(true);
  const [clientIdInput, setClientIdInput] = useState("");
  const [clientSecretInput, setClientSecretInput] = useState("");
  const [selectedServices, setSelectedServices] = useState<ReadonlyArray<GoogleServiceId>>([
    ...ALL_GOOGLE_SERVICES,
  ]);
  const [includeWrites, setIncludeWrites] = useState(false);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [savingClient, setSavingClient] = useState(false);
  const [startingAuth, setStartingAuth] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const loadFailedText = gt`Could not load Google connection status.`;

  const syncFromStatus = useEffectEvent((next: GoogleOAuthStatus) => {
    setStatus(next);
    if (next.connected) {
      setPendingAuthUrl(null);
      setShowGuideSteps(false);
      setIncludeWrites(next.includeWrites);
    } else if (next.hasClient) {
      setShowGuideSteps(false);
    }
  });

  const refreshStatus = async () => {
    try {
      const next = await fetchGoogleStatus(loadFailedText);
      syncFromStatus(next);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : loadFailedText,
      });
    } finally {
      setLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads initial Google OAuth status from local server.
  useEffect(() => {
    let cancelled = false;
    void fetchGoogleStatus(loadFailedText)
      .then((next) => {
        if (cancelled) return;
        syncFromStatus(next);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : loadFailedText,
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadFailedText]);

  useLocalChatEvents("plugins", () => {
    void refreshStatus();
  });

  const saveClientPayload = async (payload: {
    readonly rawJson?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
  }) => {
    setSavingClient(true);
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/oauth/google/client", payload);
      await parseJsonOrThrow<{ ok: boolean }>(
        response,
        gt`Could not save Google OAuth client credentials.`,
      );
      setClientIdInput("");
      setClientSecretInput("");
      setShowManualFields(false);
      setFeedback({
        kind: "ok",
        text: gt`Desktop OAuth credentials encrypted and saved locally.`,
      });
      await refreshStatus();
    } catch (err) {
      setFeedback({
        kind: "error",
        text:
          err instanceof Error ? err.message : gt`Could not save Google OAuth client credentials.`,
      });
    } finally {
      setSavingClient(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 64_000) {
      setFeedback({
        kind: "error",
        text: gt`That file is too large to be a Google client_secret_*.json file.`,
      });
      return;
    }
    const text = await file.text();
    await saveClientPayload({ rawJson: text });
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const handleSaveManual = async () => {
    if (!clientIdInput.trim()) {
      setFeedback({
        kind: "error",
        text: gt`Enter a Google Desktop OAuth Client ID first.`,
      });
      return;
    }
    await saveClientPayload({
      clientId: clientIdInput.trim(),
      clientSecret: clientSecretInput.trim(),
    });
  };

  const toggleService = (serviceId: GoogleServiceId, enabled: boolean) => {
    setSelectedServices((prev) => {
      if (enabled) {
        return prev.includes(serviceId) ? prev : [...prev, serviceId];
      }
      return prev.filter((item) => item !== serviceId);
    });
  };

  const handleStartOAuth = async () => {
    if (selectedServices.length === 0) {
      setFeedback({
        kind: "error",
        text: gt`Select at least one Google service to connect.`,
      });
      return;
    }
    setStartingAuth(true);
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/oauth/google/start", {
        services: selectedServices,
        includeWrites,
      });
      const data = await parseJsonOrThrow<{ authUrl: string; redirectUri: string }>(
        response,
        gt`Could not start Google sign-in.`,
      );
      setPendingAuthUrl(data.authUrl);
      window.open(data.authUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not start Google sign-in.`,
      });
    } finally {
      setStartingAuth(false);
    }
  };

  const handleDisconnect = async (clearClient = false) => {
    setDisconnecting(true);
    setFeedback(null);
    try {
      const response = await lcPost("/api/localchat/oauth/google/disconnect", { clearClient });
      await parseJsonOrThrow<{ ok: boolean }>(response, gt`Could not disconnect Google account.`);
      setPendingAuthUrl(null);
      setFeedback({
        kind: "ok",
        text: clearClient
          ? gt`Google account disconnected and saved OAuth client removed.`
          : gt`Google account disconnected. Your saved OAuth client was kept for easy reconnection.`,
      });
      await refreshStatus();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not disconnect Google account.`,
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const serviceOptions: ReadonlyArray<{
    readonly id: GoogleServiceId;
    readonly label: string;
    readonly description: string;
    readonly icon: typeof MailIcon;
  }> = [
    {
      id: "gmail",
      label: gt`Gmail`,
      description: gt`Search and read emails; optionally draft or send with confirmation.`,
      icon: MailIcon,
    },
    {
      id: "google-drive",
      label: gt`Google Drive`,
      description: gt`Search, list, and read Docs, Sheets, and Slides; optionally create Docs.`,
      icon: HardDriveIcon,
    },
    {
      id: "google-calendar",
      label: gt`Google Calendar`,
      description: gt`List upcoming events; optionally create, update, or delete events.`,
      icon: CalendarIcon,
    },
  ];

  const grantedScopeLabels = (status?.scopes ?? [])
    .map((scope) => formatScopeBadge(scope, gt))
    .filter((label): label is string => label !== null);

  if (loading) {
    return (
      <div className="rounded-lg border border-border/70 bg-muted/25 p-4 text-xs text-muted-foreground">
        {gt`Loading Google OAuth status…`}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {status?.connected ? (
        <div className="space-y-3 rounded-lg border border-success/35 bg-success/8 p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <CheckCircle2Icon
                className="mt-0.5 size-4 shrink-0 text-success-foreground"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">{gt`Connected to Google`}</div>
                {status.email ? (
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {status.email}
                  </div>
                ) : null}
              </div>
            </div>
            <Badge variant="secondary" size="sm">
              <ShieldCheckIcon className="size-3" aria-hidden="true" />
              {status.protection === "os-keystore" ? gt`OS Keystore` : gt`Local Encrypted File`}
            </Badge>
          </div>

          {grantedScopeLabels.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {grantedScopeLabels.map((label) => (
                <Badge key={label} variant="outline" size="sm">
                  {label}
                </Badge>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              variant="outline"
              size="xs"
              disabled={startingAuth || disconnecting}
              onClick={() => void handleStartOAuth()}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden="true" />
              {startingAuth ? gt`Opening Google…` : gt`Reconnect`}
            </Button>
            <Button
              variant="destructive-outline"
              size="xs"
              disabled={disconnecting}
              onClick={() => void handleDisconnect(false)}
            >
              <LogOutIcon className="size-3.5" aria-hidden="true" />
              {disconnecting ? gt`Disconnecting…` : gt`Disconnect`}
            </Button>
            {onDone ? (
              <Button variant="ghost" size="xs" onClick={onDone}>
                {gt`Done`}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Step 1: Google Cloud Console setup guide */}
      <div className="rounded-lg border border-border/75 bg-muted/20">
        <button
          type="button"
          onClick={() => setShowGuideSteps((open) => !open)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left"
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-2xs font-semibold text-primary">
              1
            </span>
            <span className="text-xs font-medium text-foreground">
              {gt`Create a Desktop app OAuth client in Google Cloud Console`}
            </span>
          </div>
          {showGuideSteps ? (
            <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
        </button>

        {showGuideSteps ? (
          <div className="space-y-2.5 border-t border-border/60 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
            <ol className="list-decimal space-y-1.5 pl-4">
              <li>
                {gt`Open Google Cloud Console, create or select a personal project, and enable the Gmail API, Google Drive API, and Google Calendar API.`}
              </li>
              <li>
                {gt`Under Google Auth Platform (OAuth consent screen), configure your app and add your Google email as a test user (or publish to Production).`}
              </li>
              <li>
                {gt`Create OAuth 2.0 credentials of type Desktop app (not Web application), then download the client_secret_*.json file.`}
              </li>
            </ol>

            <div className="flex items-start gap-2 rounded-md border border-warning/35 bg-warning/10 p-2.5 text-2xs text-warning-foreground">
              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {gt`In Testing mode, Google expires tokens every 7 days. Publishing your personal app to Production shows one 'Google hasn't verified this app' click-through once, then stays signed in.`}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Step 2: Upload client_secret_*.json or enter manually */}
      <div className="space-y-2.5 rounded-lg border border-border/75 bg-muted/20 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-2xs font-semibold text-primary">
              2
            </span>
            <span className="text-xs font-medium text-foreground">
              {gt`Save Desktop OAuth credentials`}
            </span>
          </div>
          {status?.hasClient ? (
            <div className="flex items-center gap-2">
              <Badge variant="success" size="sm">
                <KeyRoundIcon className="size-3" aria-hidden="true" />
                {gt`Client saved`}
              </Badge>
              <Button
                variant="ghost"
                size="xs"
                disabled={disconnecting}
                onClick={() => void handleDisconnect(true)}
              >
                {gt`Clear`}
              </Button>
            </div>
          ) : null}
        </div>

        {status?.hasClient && status.clientIdHint ? (
          <p className="font-mono text-2xs text-muted-foreground">
            {gt`Saved Client ID: ${status.clientIdHint}`}
          </p>
        ) : null}

        <div
          role="button"
          tabIndex={0}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-4 text-center transition-colors",
            dragActive
              ? "border-primary bg-primary/10"
              : "border-border/80 bg-background/70 hover:bg-accent/40",
          )}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              void handleFile(file);
              e.target.value = "";
            }}
          />
          {status?.hasClient ? (
            <FileJsonIcon className="size-5 text-muted-foreground" aria-hidden="true" />
          ) : (
            <UploadIcon className="size-5 text-muted-foreground" aria-hidden="true" />
          )}
          <div className="text-xs font-medium text-foreground">
            {savingClient
              ? gt`Encrypting and saving credentials…`
              : status?.hasClient
                ? gt`Drop a new client_secret_*.json to replace`
                : gt`Drop client_secret_*.json here, or click to browse`}
          </div>
          <div className="text-2xs text-muted-foreground">
            {gt`Encrypted locally in your OS keystore (DPAPI / Keychain). Never leaves this device.`}
          </div>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowManualFields((open) => !open)}
            className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {showManualFields ? (
              <ChevronDownIcon className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronRightIcon className="size-3.5" aria-hidden="true" />
            )}
            <span>{gt`Or enter Client ID and Client Secret manually`}</span>
          </button>

          {showManualFields ? (
            <div className="mt-2.5 space-y-2.5 rounded-md border border-border/70 bg-background/80 p-3">
              <div className="space-y-1">
                <Label htmlFor="google-oauth-client-id">{gt`Desktop Client ID`}</Label>
                <Input
                  id="google-oauth-client-id"
                  font="mono"
                  value={clientIdInput}
                  onChange={(e) => setClientIdInput(e.target.value)}
                  placeholder="1234567890-abcdef.apps.googleusercontent.com"
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="google-oauth-client-secret">{gt`Client Secret (optional for PKCE)`}</Label>
                <Input
                  id="google-oauth-client-secret"
                  type="password"
                  font="mono"
                  value={clientSecretInput}
                  onChange={(e) => setClientSecretInput(e.target.value)}
                  placeholder={gt`GOCSPX-…`}
                  autoComplete="off"
                />
              </div>
              <Button size="xs" disabled={savingClient} onClick={() => void handleSaveManual()}>
                {savingClient ? gt`Saving…` : gt`Save credentials`}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Step 3: Services, permissions, and Sign in with Google */}
      <div className="space-y-3 rounded-lg border border-border/75 bg-muted/20 p-3.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-2xs font-semibold text-primary">
            3
          </span>
          <span className="text-xs font-medium text-foreground">
            {gt`Choose services & sign in with Google`}
          </span>
        </div>

        <div className="space-y-1.5">
          {serviceOptions.map((service) => {
            const Icon = service.icon;
            const checked = selectedServices.includes(service.id);
            const isHighlighted = activePluginId === service.id;
            return (
              <div
                key={service.id}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-lg border px-3 py-2",
                  isHighlighted
                    ? "border-primary/50 bg-primary/6"
                    : "border-border/70 bg-background/70",
                )}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <Icon
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-foreground">{service.label}</div>
                    <div className="text-2xs text-muted-foreground">{service.description}</div>
                  </div>
                </div>
                <Switch
                  checked={checked}
                  onCheckedChange={(next) => toggleService(service.id, next)}
                  aria-label={service.label}
                />
              </div>
            );
          })}
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-background/70 px-3 py-2.5">
          <Checkbox
            checked={includeWrites}
            onCheckedChange={(checked) => setIncludeWrites(checked === true)}
            className="mt-0.5"
          />
          <span className="text-xs leading-snug text-foreground">
            {gt`Enable write actions (sending email, creating events/docs; always asks for confirmation)`}
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!status?.hasClient || selectedServices.length === 0 || startingAuth}
            onClick={() => void handleStartOAuth()}
          >
            <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
            {startingAuth
              ? gt`Opening Google sign-in…`
              : status?.connected
                ? gt`Reconnect with Google`
                : gt`Sign in with Google`}
          </Button>
          {!status?.hasClient ? (
            <span className="text-2xs text-muted-foreground">
              {gt`Complete step 2 before signing in.`}
            </span>
          ) : null}
        </div>

        {pendingAuthUrl ? (
          <div className="rounded-md border border-border/70 bg-background/80 p-2.5 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              {gt`Waiting for Google sign-in to complete in your browser…`}
            </p>
            <p className="mt-1 text-2xs">
              {gt`If the browser tab did not open automatically,`}{" "}
              <a
                href={pendingAuthUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-primary underline underline-offset-2"
              >
                {gt`open the Google sign-in page`}
              </a>
              .
            </p>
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
