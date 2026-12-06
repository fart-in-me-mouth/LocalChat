import { useGT } from "gt-react";
import { GlobeIcon, TerminalIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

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
import type { CreateCustomPluginPayload, CustomMcpTransport } from "./api";

export function AddCustomPluginModal({
  open,
  onOpenChange,
  onCreate,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreate: (payload: CreateCustomPluginPayload) => Promise<unknown>;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [transport, setTransport] = useState<CustomMcpTransport>("http");
  const [url, setUrl] = useState("");
  const [headersMeta, setHeadersMeta] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setName("");
    setDescription("");
    setTransport("http");
    setUrl("");
    setHeadersMeta("");
    setCommand("");
    setArgsText("");
    setSecretValue("");
    setEnabled(true);
    setError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(gt`Enter a name for this plugin.`);
      return;
    }
    if (transport === "http" && !url.trim()) {
      setError(gt`Enter the HTTP MCP server URL.`);
      return;
    }
    if (transport === "stdio" && !command.trim()) {
      setError(gt`Enter the command used to start this stdio MCP server.`);
      return;
    }

    setSubmitting(true);
    try {
      const parsedArgs = argsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedHeaders = headersMeta
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      await onCreate({
        name: trimmedName,
        description: description.trim() || undefined,
        transport,
        url: transport === "http" ? url.trim() : undefined,
        headersMeta: transport === "http" && parsedHeaders.length > 0 ? parsedHeaders : undefined,
        command: transport === "stdio" ? command.trim() : undefined,
        args: transport === "stdio" && parsedArgs.length > 0 ? parsedArgs : undefined,
        secretValue: secretValue.trim() || undefined,
        enabled,
      });
      reset();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : gt`Could not add custom plugin.`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setError(null);
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-lg">
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle>{gt`Add custom MCP plugin`}</DialogTitle>
            <DialogDescription>
              {gt`Connect a personal HTTP or stdio Model Context Protocol server. Credentials are encrypted before saving.`}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="custom-mcp-name">{gt`Plugin name`}</Label>
                <Input
                  id="custom-mcp-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={gt`e.g., Linear, Notion, Internal Docs`}
                  maxLength={100}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-mcp-desc">{gt`Description`}</Label>
                <Input
                  id="custom-mcp-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={gt`Short summary of what this plugin can do`}
                  maxLength={240}
                />
              </div>

              <div className="space-y-1.5">
                <Label>{gt`Transport`}</Label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setTransport("http")}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                      transport === "http"
                        ? "border-primary bg-primary/8 text-foreground"
                        : "border-input bg-background text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    <GlobeIcon className="size-4 shrink-0" aria-hidden="true" />
                    <div>
                      <div className="font-medium text-foreground">{gt`HTTP`}</div>
                      <div className="text-xs text-muted-foreground">{gt`Remote URL`}</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTransport("stdio")}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                      transport === "stdio"
                        ? "border-primary bg-primary/8 text-foreground"
                        : "border-input bg-background text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    <TerminalIcon className="size-4 shrink-0" aria-hidden="true" />
                    <div>
                      <div className="font-medium text-foreground">{gt`stdio`}</div>
                      <div className="text-xs text-muted-foreground">{gt`Local command`}</div>
                    </div>
                  </button>
                </div>
              </div>

              {transport === "http" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-mcp-url">{gt`Server URL`}</Label>
                    <Input
                      id="custom-mcp-url"
                      type="url"
                      font="mono"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://mcp.example.com/v1"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-mcp-headers">{gt`Header names (optional, comma-separated)`}</Label>
                    <Input
                      id="custom-mcp-headers"
                      font="mono"
                      value={headersMeta}
                      onChange={(e) => setHeadersMeta(e.target.value)}
                      placeholder={gt`Authorization, X-Workspace-Id`}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-mcp-cmd">{gt`Command`}</Label>
                    <Input
                      id="custom-mcp-cmd"
                      font="mono"
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="npx"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-mcp-args">{gt`Arguments (optional)`}</Label>
                    <Input
                      id="custom-mcp-args"
                      font="mono"
                      value={argsText}
                      onChange={(e) => setArgsText(e.target.value)}
                      placeholder="-y @modelcontextprotocol/server-everything"
                    />
                  </div>
                </>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="custom-mcp-secret">{gt`Bearer token or API key (optional)`}</Label>
                <Input
                  id="custom-mcp-secret"
                  type="password"
                  font="mono"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder={gt`Stored encrypted in LocalChat secrets`}
                  autoComplete="off"
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5">
                <div className="space-y-0.5">
                  <div className="text-sm font-medium">{gt`Enable immediately`}</div>
                  <div className="text-xs text-muted-foreground">
                    {gt`Make this plugin available in your Personal tab right away.`}
                  </div>
                </div>
                <Switch checked={enabled} onCheckedChange={setEnabled} />
              </div>

              {error ? (
                <p className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={submitting} />}>
              {gt`Cancel`}
            </DialogClose>
            <Button type="submit" disabled={submitting}>
              {submitting ? gt`Adding…` : gt`Add plugin`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
