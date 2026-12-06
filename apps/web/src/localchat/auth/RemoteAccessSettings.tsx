import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  LockIcon,
  LogOutIcon,
  MonitorIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { useLocalChatEvents } from "../events";
import {
  disableLocalChatPassword,
  fetchLocalChatAuthConfig,
  logoutLocalChat,
  revokeLocalChatSessions,
  setLocalChatPassword,
  updateLocalChatAuthSettings,
  type LocalChatAuthConfig,
  type LocalChatAuthSessionItem,
} from "./api";

const SESSION_DURATION_OPTIONS = [
  { value: "7", days: 7 },
  { value: "30", days: 30 },
  { value: "90", days: 90 },
  { value: "365", days: 365 },
] as const;

function formatShortDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function sessionDisplayName(
  session: LocalChatAuthSessionItem,
  desktopFallback: string,
  fallback: string,
): string {
  if (session.label) return session.label;
  const parts = [session.browser, session.os].filter(Boolean);
  if (parts.length > 0) return parts.join(" on ");
  if (session.subject === "desktop-bootstrap") return desktopFallback;
  return fallback;
}

export function RemoteAccessSettings() {
  const gt = useGT();
  const [config, setConfig] = useState<LocalChatAuthConfig | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOthersOnChange, setRevokeOthersOnChange] = useState(true);
  const [disablePasswordInput, setDisablePasswordInput] = useState("");
  const [panelMode, setPanelMode] = useState<"idle" | "change" | "disable">("idle");

  const [portInput, setPortInput] = useState("");
  const [restartNeeded, setRestartNeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [copiedCommand, setCopiedCommand] = useState(false);

  const reload = async () => {
    const next = await fetchLocalChatAuthConfig();
    if (next === null) {
      setUnavailable(true);
      setLoading(false);
      return;
    }
    setUnavailable(false);
    setConfig(next);
    setPortInput(String(next.configuredPort));
    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads remote-access settings on mount.
  useEffect(() => {
    let cancelled = false;
    void fetchLocalChatAuthConfig().then((next) => {
      if (cancelled) return;
      if (next === null) {
        setUnavailable(true);
        setLoading(false);
        return;
      }
      setUnavailable(false);
      setConfig(next);
      setPortInput(String(next.configuredPort));
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLocalChatEvents("auth", () => {
    void reload();
  });

  if (unavailable || (!loading && config === null)) {
    return null;
  }

  const handleSetOrChangePassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage("");
    setSuccessMessage("");

    if (newPassword.length < 8) {
      setErrorMessage(gt`Password must be at least 8 characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage(gt`Passwords do not match.`);
      return;
    }
    if (config?.passwordEnabled && currentPassword.length === 0) {
      setErrorMessage(gt`Enter your current password.`);
      return;
    }

    setBusy(true);
    const result = await setLocalChatPassword({
      ...(config?.passwordEnabled ? { currentPassword } : {}),
      newPassword,
      remoteEnabled: config?.passwordEnabled ? config.remoteEnabled : true,
      sessionDays: config?.sessionDays ?? 90,
      revokeOthers: revokeOthersOnChange,
    });
    setBusy(false);

    if (!result.ok) {
      setErrorMessage(result.error);
      return;
    }

    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPanelMode("idle");
    setSuccessMessage(
      config?.passwordEnabled
        ? gt`Password updated.`
        : gt`Password protection and remote access are now enabled.`,
    );
    await reload();
  };

  const handleDisablePassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage("");
    setSuccessMessage("");
    if (disablePasswordInput.length === 0) {
      setErrorMessage(gt`Enter your current password to remove password protection.`);
      return;
    }
    setBusy(true);
    const result = await disableLocalChatPassword(disablePasswordInput);
    setBusy(false);
    if (!result.ok) {
      setErrorMessage(result.error);
      return;
    }
    setDisablePasswordInput("");
    setPanelMode("idle");
    setSuccessMessage(gt`Password protection removed. Remote access is now off.`);
    await reload();
  };

  const handleUpdateSetting = async (patch: {
    readonly remoteEnabled?: boolean;
    readonly sessionDays?: number;
    readonly configuredPort?: number;
    readonly bindAllInterfaces?: boolean;
  }) => {
    setErrorMessage("");
    setSuccessMessage("");
    setBusy(true);
    const result = await updateLocalChatAuthSettings(patch);
    setBusy(false);
    if (!result.ok) {
      setErrorMessage(result.error);
      return;
    }
    if (result.restartRequired) {
      setRestartNeeded(true);
    }
    setSuccessMessage(
      result.restartRequired
        ? gt`Saved. Restart Local Chat for the new port or network binding to take effect.`
        : gt`Saved.`,
    );
    await reload();
  };

  const handleSavePort = async () => {
    const parsed = Number(portInput.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setErrorMessage(gt`Use a port number between 1024 and 65535.`);
      return;
    }
    await handleUpdateSetting({ configuredPort: parsed });
  };

  const handleRevokeSession = async (sessionId: string) => {
    setBusy(true);
    await revokeLocalChatSessions({ sessionId });
    setBusy(false);
    await reload();
  };

  const handleRevokeOtherSessions = async () => {
    setBusy(true);
    await revokeLocalChatSessions({ allOthers: true });
    setBusy(false);
    setSuccessMessage(gt`Signed out all other devices.`);
    await reload();
  };

  const handleLogoutCurrent = async () => {
    setBusy(true);
    await logoutLocalChat();
    window.location.replace("/pair");
  };

  const listenPort = config?.listenPort ?? 3773;
  const gcpTunnelCommand = `gcloud compute ssh YOUR_VM --zone=YOUR_ZONE -- -N -R 8080:127.0.0.1:${listenPort}`;

  const handleCopyCommand = () => {
    void navigator.clipboard.writeText(gcpTunnelCommand);
    setCopiedCommand(true);
    window.setTimeout(() => setCopiedCommand(false), 1800);
  };

  const otherSessionCount = (config?.sessions ?? []).filter((s) => !s.current).length;

  return (
    <SettingsSection id="password-remote-access" title={gt`Password & remote access`}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/25 px-4 py-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
              {config?.passwordEnabled ? (
                <ShieldCheckIcon className="size-4 text-success" />
              ) : (
                <LockIcon className="size-4 text-muted-foreground" />
              )}
            </span>
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-foreground">
                {config?.passwordEnabled
                  ? config.remoteEnabled
                    ? gt`Password protected · Remote access on`
                    : gt`Password protected · Local only`
                  : gt`Local only (no password set)`}
              </div>
              <p className="text-xs text-muted-foreground">
                {config?.passwordEnabled ? (
                  <T>
                    Anyone visiting your forwarded URL must enter your password once; signed-in
                    browsers stay authenticated via a cached HttpOnly cookie.
                  </T>
                ) : (
                  <T>
                    Set a password to safely port-forward Local Chat through Google Cloud or a
                    reverse proxy and access your chats from anywhere.
                  </T>
                )}
              </p>
            </div>
          </div>
          {config?.passwordEnabled ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setErrorMessage("");
                  setSuccessMessage("");
                  setPanelMode(panelMode === "change" ? "idle" : "change");
                }}
              >
                {gt`Change password`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLogoutCurrent()}
              >
                <LogOutIcon className="mr-1.5 size-3.5" />
                {gt`Lock now`}
              </Button>
            </div>
          ) : null}
        </div>

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        {successMessage ? (
          <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
            {successMessage}
          </div>
        ) : null}

        {restartNeeded ? (
          <div className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs text-warning-foreground">
            <T>Restart Local Chat to apply the updated port or network listener setting.</T>
          </div>
        ) : null}

        {!config?.passwordEnabled || panelMode === "change" ? (
          <form
            className="space-y-3 rounded-xl border border-border/70 bg-background/40 p-4"
            onSubmit={(event) => void handleSetOrChangePassword(event)}
          >
            <div className="text-sm font-medium text-foreground">
              {config?.passwordEnabled ? gt`Change password` : gt`Set an access password`}
            </div>
            {config?.passwordEnabled ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="lc-cur-pw">
                  {gt`Current password`}
                </label>
                <Input
                  id="lc-cur-pw"
                  type="password"
                  autoComplete="current-password"
                  nativeInput
                  disabled={busy}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.currentTarget.value)}
                />
              </div>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="lc-new-pw">
                  {gt`New password`}
                </label>
                <Input
                  id="lc-new-pw"
                  type="password"
                  autoComplete="new-password"
                  nativeInput
                  disabled={busy}
                  placeholder={gt`At least 8 characters`}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.currentTarget.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="lc-cfm-pw">
                  {gt`Confirm password`}
                </label>
                <Input
                  id="lc-cfm-pw"
                  type="password"
                  autoComplete="new-password"
                  nativeInput
                  disabled={busy}
                  placeholder={gt`Repeat password`}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.currentTarget.value)}
                />
              </div>
            </div>

            {config?.passwordEnabled ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={revokeOthersOnChange}
                  onChange={(e) => setRevokeOthersOnChange(e.currentTarget.checked)}
                  className="size-3.5 rounded border-border accent-primary"
                />
                <span>{gt`Sign out all other browsers and devices`}</span>
              </label>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button size="sm" type="submit" disabled={busy}>
                {config?.passwordEnabled
                  ? gt`Update password`
                  : gt`Enable password & remote access`}
              </Button>
              {config?.passwordEnabled ? (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => setPanelMode("idle")}
                >
                  {gt`Cancel`}
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}

        {config?.passwordEnabled ? (
          <>
            <SettingsRow
              title={gt`Allow remote forwarded access`}
              description={
                <T>
                  Accept authenticated requests from forwarded hosts (Google Cloud tunnels, reverse
                  proxies, custom domains). Local MCP tools always stay loopback-only.
                </T>
              }
              control={
                <Switch
                  checked={config.remoteEnabled}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    void handleUpdateSetting({ remoteEnabled: Boolean(checked) })
                  }
                  aria-label={gt`Allow remote forwarded access`}
                />
              }
            />

            <SettingsRow
              title={gt`Keep browsers signed in`}
              description={
                <T>
                  How long a browser stays signed in after entering your password once. Sessions
                  survive restarts until expired or revoked.
                </T>
              }
              control={
                <Select
                  value={String(config.sessionDays)}
                  onValueChange={(value) => {
                    const days = Number(value);
                    if (Number.isInteger(days)) {
                      void handleUpdateSetting({ sessionDays: days });
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-full sm:w-40"
                    aria-label={gt`Session length`}
                  >
                    <SelectValue>
                      {config.sessionDays === 365
                        ? gt`1 year`
                        : gt`${{ days: config.sessionDays }} days`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {SESSION_DURATION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} hideIndicator value={opt.value}>
                        {opt.days === 365 ? gt`1 year` : gt`${{ days: opt.days }} days`}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />

            <SettingsRow
              title={gt`Local server port`}
              description={
                <T>
                  Currently listening on{" "}
                  <span className="font-mono text-foreground">
                    <Var>{`${config.listenHost}:${config.listenPort}`}</Var>
                  </span>
                  . Pin a fixed port so your Google Cloud port-forward stays stable across restarts.
                </T>
              }
              control={
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={gt`Local server port`}
                    className="w-24"
                    nativeInput
                    disabled={busy}
                    value={portInput}
                    onChange={(e) => setPortInput(e.currentTarget.value)}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || portInput.trim() === String(config.configuredPort)}
                    onClick={() => void handleSavePort()}
                  >
                    {gt`Save`}
                  </Button>
                </div>
              }
            />

            <SettingsRow
              title={gt`Listen on all interfaces (0.0.0.0)`}
              description={
                <T>
                  Keep off when using SSH or Google Cloud tunnels to 127.0.0.1. Enable only for
                  direct LAN or router port forwarding (applies after restart).
                </T>
              }
              control={
                <Switch
                  checked={config.bindAllInterfaces}
                  disabled={busy || !config.remoteEnabled}
                  onCheckedChange={(checked) =>
                    void handleUpdateSetting({ bindAllInterfaces: Boolean(checked) })
                  }
                  aria-label={gt`Listen on all interfaces`}
                />
              }
            />

            <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <GlobeIcon className="size-3.5 text-muted-foreground" />
                  <span>{gt`Google Cloud port-forwarding command`}</span>
                </div>
                <Button size="sm" variant="ghost" onClick={handleCopyCommand}>
                  {copiedCommand ? (
                    <>
                      <CheckIcon className="mr-1.5 size-3.5 text-success" />
                      {gt`Copied`}
                    </>
                  ) : (
                    <>
                      <CopyIcon className="mr-1.5 size-3.5" />
                      {gt`Copy`}
                    </>
                  )}
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-lg bg-background/80 px-3 py-2 font-mono text-xs text-foreground">
                {gcpTunnelCommand}
              </pre>
              <p className="text-xs leading-relaxed text-muted-foreground">
                <T>
                  For internet access, put HTTPS in front of port 8080 on your Google Cloud VM (for
                  example Caddy, Nginx, or a Google Cloud HTTPS Load Balancer setting
                  X-Forwarded-Proto: https) so your password and cached session cookie stay
                  encrypted in transit.
                </T>
              </p>
            </div>

            <div className="space-y-2.5 rounded-xl border border-border/70 bg-background/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-foreground">{gt`Signed-in devices`}</div>
                  <p className="text-xs text-muted-foreground">
                    {gt`Browsers with a cached sign-in cookie for this server.`}
                  </p>
                </div>
                {otherSessionCount > 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleRevokeOtherSessions()}
                  >
                    {gt`Sign out other devices`}
                  </Button>
                ) : null}
              </div>

              <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                {config.sessions.map((item) => (
                  <div
                    key={item.sessionId}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {item.deviceType === "mobile" || item.deviceType === "tablet" ? (
                        <SmartphoneIcon className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-medium text-foreground">
                          <span className="truncate">
                            {sessionDisplayName(item, gt`Local Chat Desktop`, gt`Browser session`)}
                          </span>
                          {item.current ? (
                            <span className="rounded-full bg-success/15 px-2 py-0.5 text-3xs font-medium text-success">
                              {gt`This device`}
                            </span>
                          ) : null}
                        </div>
                        <div className="text-muted-foreground">
                          {item.ipAddress ? `${item.ipAddress} · ` : ""}
                          {gt`Expires ${{ date: formatShortDate(item.expiresAt) }}`}
                        </div>
                      </div>
                    </div>
                    {!item.current ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleRevokeSession(item.sessionId)}
                      >
                        <Trash2Icon className="mr-1 size-3.5" />
                        {gt`Revoke`}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            {panelMode === "disable" ? (
              <form
                className="space-y-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4"
                onSubmit={(event) => void handleDisablePassword(event)}
              >
                <div className="text-sm font-medium text-foreground">
                  {gt`Remove password protection`}
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    This turns off remote forwarded access immediately and signs out all other
                    devices.
                  </T>
                </p>
                <Input
                  type="password"
                  autoComplete="current-password"
                  nativeInput
                  disabled={busy}
                  placeholder={gt`Enter current password to confirm`}
                  value={disablePasswordInput}
                  onChange={(e) => setDisablePasswordInput(e.currentTarget.value)}
                />
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="destructive" type="submit" disabled={busy}>
                    {gt`Remove password & turn off remote access`}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setDisablePasswordInput("");
                      setPanelMode("idle");
                    }}
                  >
                    {gt`Cancel`}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="pt-1">
                <Button
                  size="sm"
                  variant="ghost-destructive"
                  disabled={busy}
                  onClick={() => {
                    setErrorMessage("");
                    setSuccessMessage("");
                    setPanelMode("disable");
                  }}
                >
                  {gt`Remove password protection`}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </SettingsSection>
  );
}
