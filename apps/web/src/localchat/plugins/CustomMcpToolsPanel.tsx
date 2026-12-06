import { useGT } from "gt-react";
import { AlertCircleIcon, RefreshCwIcon, WrenchIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { lcPost } from "../api";
import type { PluginRecord } from "./api";

export interface DiscoveredMcpToolItem {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: Readonly<Record<string, unknown>> | undefined;
}

export interface CustomMcpToolsPanelProps {
  readonly plugin: PluginRecord;
  readonly onUpdated?: (plugin?: PluginRecord) => void | Promise<void>;
}

function readCachedTools(plugin: PluginRecord): ReadonlyArray<DiscoveredMcpToolItem> {
  const raw = plugin.config.discoveredTools;
  if (!Array.isArray(raw)) return [];
  const items: DiscoveredMcpToolItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as { name?: unknown; description?: unknown; inputSchema?: unknown };
    if (typeof rec.name !== "string" || !rec.name.trim()) continue;
    items.push({
      name: rec.name.trim(),
      description: typeof rec.description === "string" ? rec.description.trim() : "",
      inputSchema:
        typeof rec.inputSchema === "object" &&
        rec.inputSchema !== null &&
        !Array.isArray(rec.inputSchema)
          ? (rec.inputSchema as Record<string, unknown>)
          : undefined,
    });
  }
  return items;
}

function parameterNamesOf(
  schema: Readonly<Record<string, unknown>> | undefined,
): ReadonlyArray<string> {
  if (!schema) return [];
  const props = schema.properties;
  if (typeof props !== "object" || props === null || Array.isArray(props)) return [];
  return Object.keys(props as Record<string, unknown>).slice(0, 8);
}

export function CustomMcpToolsPanel({ plugin, onUpdated }: CustomMcpToolsPanelProps) {
  const gt = useGT();
  const [discovered, setDiscovered] = useState<ReadonlyArray<DiscoveredMcpToolItem> | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const tools = discovered ?? readCachedTools(plugin);
  const activeError = errorMessage ?? plugin.error;

  const handleDiscover = async () => {
    setDiscovering(true);
    setErrorMessage(null);
    try {
      const response = await lcPost("/api/localchat/plugins/custom/discover", { id: plugin.id });
      const payload = (await response.json().catch(() => null)) as {
        tools?: ReadonlyArray<DiscoveredMcpToolItem>;
        plugin?: PluginRecord;
        error?: string;
      } | null;

      if (!response.ok) {
        throw new Error(payload?.error || gt`Could not discover tools from this MCP server.`);
      }

      setDiscovered(Array.isArray(payload?.tools) ? payload.tools : []);
      await onUpdated?.(payload?.plugin);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : gt`Could not discover tools from this MCP server.`,
      );
      await onUpdated?.();
    } finally {
      setDiscovering(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/75 bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <WrenchIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="text-xs font-medium text-foreground">{gt`Discovered tools`}</span>
          <Badge variant={tools.length > 0 ? "success" : "secondary"} size="sm">
            {tools.length === 1 ? gt`1 tool` : gt`${tools.length} tools`}
          </Badge>
        </div>

        <Button
          variant="outline"
          size="xs"
          disabled={discovering}
          onClick={() => void handleDiscover()}
        >
          <RefreshCwIcon
            className={cn("size-3.5", discovering && "animate-spin")}
            aria-hidden="true"
          />
          {discovering ? gt`Discovering…` : gt`Discover tools`}
        </Button>
      </div>

      {activeError ? (
        <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{activeError}</span>
        </div>
      ) : null}

      {tools.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {gt`No tools cached yet. Click "Discover tools" to connect to this MCP server and load its tool catalog. Every external tool call still requires your confirmation unless granted "Always allow".`}
        </p>
      ) : (
        <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
          {tools.map((tool) => {
            const params = parameterNamesOf(tool.inputSchema);
            return (
              <li
                key={tool.name}
                className="rounded-md border border-border/70 bg-background px-3 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <code className="font-mono text-xs font-medium text-foreground">{tool.name}</code>
                  {params.length > 0 ? (
                    <span className="font-mono text-2xs text-muted-foreground">
                      ({params.join(", ")})
                    </span>
                  ) : null}
                </div>
                {tool.description ? (
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {tool.description}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
