import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  FlaskConicalIcon,
  KeyRoundIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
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
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import type {
  PluginGrant,
  PluginRecord,
  PluginTestResult,
  UpdatePluginConfigPayload,
  WebSearchProvider,
} from "./api";
import { CustomMcpToolsPanel } from "./CustomMcpToolsPanel";
import { GitHubSetupPanel } from "./GitHubSetupPanel";
import { GoogleSetupWizard } from "./GoogleSetupWizard";
import { ImageGenSetupPanel } from "./ImageGenSetupPanel";
import { PluginIconTile } from "./PluginIcon";

const OWN_PANEL_PLUGINS = new Set([
  "gmail",
  "google-drive",
  "google-calendar",
  "github",
  "image-gen",
]);

function PluginConfigForm({
  plugin,
  grants,
  onSave,
  onToggle,
  onTest,
  onDelete,
  onRevokeGrant,
  onClose,
}: {
  readonly plugin: PluginRecord;
  readonly grants: ReadonlyArray<PluginGrant>;
  readonly onSave: (payload: UpdatePluginConfigPayload) => Promise<PluginRecord>;
  readonly onToggle: (id: string, enabled: boolean) => Promise<void>;
  readonly onTest: (id: string) => Promise<PluginTestResult>;
  readonly onDelete: (id: string) => Promise<boolean>;
  readonly onRevokeGrant: (plugin: string, tool: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();

  const initialWebProvider =
    typeof plugin.config.provider === "string"
      ? (plugin.config.provider as WebSearchProvider)
      : "builtin";
  const [webProvider, setWebProvider] = useState<WebSearchProvider>(initialWebProvider);
  const [searxngUrl, setSearxngUrl] = useState(
    typeof plugin.config.searxngUrl === "string" ? plugin.config.searxngUrl : "",
  );
  const [secretValue, setSecretValue] = useState("");
  const [customName, setCustomName] = useState(plugin.name);
  const [customDesc, setCustomDesc] = useState(plugin.description);
  const [customUrl, setCustomUrl] = useState(
    typeof plugin.config.url === "string" ? plugin.config.url : "",
  );
  const [customCommand, setCustomCommand] = useState(
    typeof plugin.config.command === "string" ? plugin.config.command : "",
  );
  const [customArgs, setCustomArgs] = useState(
    Array.isArray(plugin.config.args) ? plugin.config.args.join(" ") : "",
  );

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [testResult, setTestResult] = useState<PluginTestResult | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const pluginGrants = grants.filter((g) => g.plugin === plugin.id);

  const webProviders: ReadonlyArray<{
    readonly id: WebSearchProvider;
    readonly label: string;
    readonly hint: string;
  }> = [
    {
      id: "builtin",
      label: gt`Built-in (no key, best-effort)`,
      hint: gt`Uses DuckDuckGo Lite with Wikipedia fallback. No API key required.`,
    },
    {
      id: "tavily",
      label: gt`Tavily`,
      hint: gt`Fast AI-optimized search results. Requires a Tavily API key.`,
    },
    {
      id: "brave",
      label: gt`Brave Search`,
      hint: gt`Independent web index with generous free tier. Requires a Brave API key.`,
    },
    {
      id: "exa",
      label: gt`Exa`,
      hint: gt`Neural web search with clean excerpts. Requires an Exa API key.`,
    },
    {
      id: "searxng",
      label: gt`SearXNG`,
      hint: gt`Self-hosted metasearch instance via JSON API.`,
    },
  ];

  const handleSaveWebSearch = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await onSave({
        id: plugin.id,
        config: {
          provider: webProvider,
          ...(webProvider === "searxng" && searxngUrl.trim()
            ? { searxngUrl: searxngUrl.trim() }
            : {}),
        },
        ...(secretValue.trim() ? { secretValue: secretValue.trim() } : {}),
      });
      setSecretValue("");
      setFeedback({ kind: "ok", text: gt`Web Search settings saved.` });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not save settings.`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCustom = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const transport = plugin.config.transport === "stdio" ? "stdio" : "http";
      const parsedArgs = customArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await onSave({
        id: plugin.id,
        config: {
          name: customName.trim(),
          description: customDesc.trim(),
          transport,
          ...(transport === "http"
            ? { url: customUrl.trim() }
            : { command: customCommand.trim(), args: parsedArgs }),
        },
        ...(secretValue.trim() ? { secretValue: secretValue.trim() } : {}),
      });
      setSecretValue("");
      setFeedback({ kind: "ok", text: gt`Custom plugin settings saved.` });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not save settings.`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearSecret = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await onSave({ id: plugin.id, clearSecret: true });
      setSecretValue("");
      setFeedback({ kind: "ok", text: gt`Saved credential removed.` });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not remove credential.`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRunTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTest(plugin.id);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : gt`Test failed.`,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDeleteCustom = async () => {
    setDeleting(true);
    try {
      await onDelete(plugin.id);
      onClose();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : gt`Could not delete plugin.`,
      });
    } finally {
      setDeleting(false);
    }
  };

  const isGooglePlugin =
    plugin.id === "gmail" || plugin.id === "google-drive" || plugin.id === "google-calendar";

  const needsWebKey = webProvider === "tavily" || webProvider === "brave" || webProvider === "exa";

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3 pr-8">
          <PluginIconTile plugin={plugin} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <DialogTitle>{plugin.name}</DialogTitle>
              <Badge
                variant={
                  plugin.secretStatus === "key-mismatch"
                    ? "warning"
                    : plugin.status === "ready"
                      ? "success"
                      : plugin.status === "error"
                        ? "error"
                        : "secondary"
                }
                size="sm"
              >
                {plugin.secretStatus === "key-mismatch"
                  ? gt`Reconnect`
                  : plugin.status === "ready"
                    ? gt`Ready`
                    : plugin.status === "error"
                      ? gt`Error`
                      : gt`Setup`}
              </Badge>
            </div>
            <DialogDescription className="mt-0.5">{plugin.description}</DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-5">
          {plugin.secretStatus === "key-mismatch" ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-warning/35 bg-warning/10 p-3 text-xs text-warning-foreground">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div>
                {gt`A saved credential exists for this plugin, but could not be decrypted with the current OS key. Re-enter and save your key to reconnect.`}
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3.5 py-2.5">
            <div>
              <div className="text-sm font-medium">{gt`Enabled for chats`}</div>
              <div className="text-xs text-muted-foreground">
                {gt`Allow models to invoke this plugin's tools when relevant.`}
              </div>
            </div>
            <Switch
              checked={plugin.enabled}
              onCheckedChange={(checked) => void onToggle(plugin.id, checked)}
            />
          </div>

          {plugin.id === "web-search" ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>{gt`Search backend`}</Label>
                <div className="space-y-1.5">
                  {webProviders.map((item) => (
                    <label
                      key={item.id}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
                        webProvider === item.id
                          ? "border-primary bg-primary/8"
                          : "border-border/70 bg-background hover:bg-accent/40",
                      )}
                    >
                      <input
                        type="radio"
                        name="web-search-provider"
                        value={item.id}
                        checked={webProvider === item.id}
                        onChange={() => setWebProvider(item.id)}
                        className="mt-0.5 accent-primary"
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-foreground">{item.label}</div>
                        <div className="text-xs text-muted-foreground">{item.hint}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              {needsWebKey ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="web-search-api-key">{gt`API key`}</Label>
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
                          onClick={() => void handleClearSecret()}
                        >
                          {gt`Clear`}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <Input
                    id="web-search-api-key"
                    type="password"
                    font="mono"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder={
                      plugin.hasSecret
                        ? gt`Enter a new key to replace the saved key`
                        : gt`Paste your API key`
                    }
                    autoComplete="off"
                  />
                </div>
              ) : null}

              {webProvider === "searxng" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="web-search-searxng-url">{gt`SearXNG instance URL`}</Label>
                  <Input
                    id="web-search-searxng-url"
                    type="url"
                    font="mono"
                    value={searxngUrl}
                    onChange={(e) => setSearxngUrl(e.target.value)}
                    placeholder="https://search.example.com"
                  />
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={testing}
                  onClick={() => void handleRunTest()}
                >
                  <FlaskConicalIcon className="size-3.5" aria-hidden="true" />
                  {testing ? gt`Testing search…` : gt`Test search`}
                </Button>
                <Button size="sm" disabled={saving} onClick={() => void handleSaveWebSearch()}>
                  {saving ? gt`Saving…` : gt`Save settings`}
                </Button>
              </div>
            </div>
          ) : null}

          {plugin.id === "data-analysis" ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-border/70 bg-muted/25 p-3.5 text-xs leading-relaxed text-muted-foreground">
                <p className="font-medium text-foreground">{gt`How to use Data Analysis`}</p>
                <p className="mt-1">
                  {gt`Upload or attach any CSV, TSV, JSON, or NDJSON file to a chat or project, then ask questions or mention @Data. Models inspect schemas and run strictly read-only SQL queries inside an ephemeral in-memory SQLite engine.`}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={testing}
                onClick={() => void handleRunTest()}
              >
                <FlaskConicalIcon className="size-3.5" aria-hidden="true" />
                {testing ? gt`Checking SQL engine…` : gt`Test SQL engine`}
              </Button>
            </div>
          ) : null}

          {plugin.id === "image-gen" ? <ImageGenSetupPanel plugin={plugin} /> : null}

          {isGooglePlugin ? <GoogleSetupWizard activePluginId={plugin.id} /> : null}

          {plugin.id === "github" ? <GitHubSetupPanel plugin={plugin} /> : null}

          {plugin.kind === "mcp" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="edit-mcp-name">{gt`Name`}</Label>
                <Input
                  id="edit-mcp-name"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  maxLength={100}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-mcp-desc">{gt`Description`}</Label>
                <Input
                  id="edit-mcp-desc"
                  value={customDesc}
                  onChange={(e) => setCustomDesc(e.target.value)}
                  maxLength={240}
                />
              </div>
              {plugin.config.transport === "stdio" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-mcp-cmd">{gt`Command`}</Label>
                    <Input
                      id="edit-mcp-cmd"
                      font="mono"
                      value={customCommand}
                      onChange={(e) => setCustomCommand(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-mcp-args">{gt`Arguments`}</Label>
                    <Input
                      id="edit-mcp-args"
                      font="mono"
                      value={customArgs}
                      onChange={(e) => setCustomArgs(e.target.value)}
                    />
                  </div>
                </>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="edit-mcp-url">{gt`Server URL`}</Label>
                  <Input
                    id="edit-mcp-url"
                    type="url"
                    font="mono"
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="edit-mcp-secret">{gt`Auth token / API key`}</Label>
                  {plugin.hasSecret ? (
                    <div className="flex items-center gap-2">
                      <Badge variant="success" size="sm">
                        {gt`Saved`}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={saving}
                        onClick={() => void handleClearSecret()}
                      >
                        {gt`Clear`}
                      </Button>
                    </div>
                  ) : null}
                </div>
                <Input
                  id="edit-mcp-secret"
                  type="password"
                  font="mono"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder={gt`Leave blank to keep existing token`}
                  autoComplete="off"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={testing}
                    onClick={() => void handleRunTest()}
                  >
                    <FlaskConicalIcon className="size-3.5" aria-hidden="true" />
                    {testing ? gt`Testing…` : gt`Test`}
                  </Button>
                  <Button size="sm" disabled={saving} onClick={() => void handleSaveCustom()}>
                    {saving ? gt`Saving…` : gt`Save changes`}
                  </Button>
                </div>
                <Button
                  variant="destructive-outline"
                  size="sm"
                  disabled={deleting}
                  onClick={() => void handleDeleteCustom()}
                >
                  <Trash2Icon className="size-3.5" aria-hidden="true" />
                  {deleting ? gt`Deleting…` : gt`Delete`}
                </Button>
              </div>
              <CustomMcpToolsPanel plugin={plugin} />
            </div>
          ) : null}

          {testResult ? (
            <div
              className={cn(
                "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs",
                testResult.ok
                  ? "border-success/30 bg-success/10 text-success-foreground"
                  : "border-destructive/30 bg-destructive/10 text-destructive",
              )}
            >
              {testResult.ok ? (
                <CheckCircle2Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              ) : (
                <XCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <span>{testResult.message}</span>
            </div>
          ) : null}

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

          <div className="space-y-2 border-t border-border/70 pt-4">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>{gt`Permissions & "Always allow" grants`}</span>
            </div>
            {pluginGrants.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {gt`No saved "Always allow" tool approvals for this plugin.`}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {pluginGrants.map((grant) => (
                  <li
                    key={`${grant.plugin}:${grant.tool}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-1.5"
                  >
                    <code className="truncate font-mono text-xs text-foreground">{grant.tool}</code>
                    <Button
                      variant="ghost-destructive"
                      size="xs"
                      onClick={() => void onRevokeGrant(grant.plugin, grant.tool)}
                    >
                      {gt`Revoke`}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{gt`Done`}</DialogClose>
      </DialogFooter>
    </>
  );
}

export function PluginConfigModal({
  plugin,
  grants,
  onClose,
  onSave,
  onToggle,
  onTest,
  onDelete,
  onRevokeGrant,
}: {
  readonly plugin: PluginRecord | null;
  readonly grants: ReadonlyArray<PluginGrant>;
  readonly onClose: () => void;
  readonly onSave: (payload: UpdatePluginConfigPayload) => Promise<PluginRecord>;
  readonly onToggle: (id: string, enabled: boolean) => Promise<void>;
  readonly onTest: (id: string) => Promise<PluginTestResult>;
  readonly onDelete: (id: string) => Promise<boolean>;
  readonly onRevokeGrant: (plugin: string, tool: string) => Promise<void>;
}) {
  return (
    <Dialog open={plugin !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogPopup className="max-w-lg">
        {plugin !== null ? (
          <PluginConfigForm
            // Account panels keep their own step state, which a remount on every save would reset.
            key={
              OWN_PANEL_PLUGINS.has(plugin.id)
                ? plugin.id
                : `${plugin.id}-${plugin.updatedAt ?? "init"}`
            }
            plugin={plugin}
            grants={grants}
            onSave={onSave}
            onToggle={onToggle}
            onTest={onTest}
            onDelete={onDelete}
            onRevokeGrant={onRevokeGrant}
            onClose={onClose}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
