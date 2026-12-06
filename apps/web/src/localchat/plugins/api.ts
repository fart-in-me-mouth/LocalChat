import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { lcFetch, lcPost } from "../api";
import { useComposerModes } from "../chat/stores";
import { useLocalChatEvents } from "../events";

export type PluginKind = "builtin" | "mcp";
export type PluginStatus = "setup" | "ready" | "error";
export type SecretStatus = "ok" | "missing" | "key-mismatch";
export type SecretsProtection = "os-keystore" | "file";
export type WebSearchProvider = "builtin" | "tavily" | "brave" | "exa" | "searxng";
export type CustomMcpTransport = "http" | "stdio";

export interface PluginRecord {
  readonly id: string;
  readonly kind: PluginKind;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly status: PluginStatus;
  readonly config: Readonly<Record<string, unknown>>;
  readonly secretName: string | null;
  readonly secretStatus: SecretStatus;
  readonly hasSecret: boolean;
  readonly account: string | null;
  readonly error: string | null;
  readonly updatedAt: string | null;
}

export interface PluginGrant {
  readonly plugin: string;
  readonly tool: string;
}

export interface PluginsSnapshot {
  readonly plugins: ReadonlyArray<PluginRecord>;
  readonly grants: ReadonlyArray<PluginGrant>;
  readonly secretsProtection: SecretsProtection;
}

export interface PluginTestResult {
  readonly ok: boolean;
  readonly message: string;
  readonly provider?: string | undefined;
  readonly resultCount?: number | undefined;
  readonly warning?: string | undefined;
}

export interface WebSearchResultItem {
  readonly index: number;
  readonly title: string;
  readonly url: string;
  readonly domain: string;
  readonly snippet: string;
}

export interface WebSourcesPayload {
  readonly query: string;
  readonly results: ReadonlyArray<WebSearchResultItem>;
  /** Which search answered; "builtin" is the keyless one, which sites rate-limit. */
  readonly provider?: string | undefined;
  /** Why results are missing or thin, in the server's words. */
  readonly warning?: string | undefined;
}

export interface FetchedWebPage {
  readonly url: string;
  readonly title: string;
  readonly mime: string;
  readonly text: string;
  readonly bytes: number;
}

export interface UpdatePluginConfigPayload {
  readonly id: string;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly secretValue?: string | undefined;
  readonly clearSecret?: boolean | undefined;
  readonly account?: string | null | undefined;
  readonly status?: PluginStatus | undefined;
  readonly error?: string | null | undefined;
  readonly enabled?: boolean | undefined;
}

export interface CreateCustomPluginPayload {
  readonly name: string;
  readonly description?: string | undefined;
  readonly transport: CustomMcpTransport;
  readonly url?: string | undefined;
  readonly command?: string | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly headersMeta?: ReadonlyArray<string> | undefined;
  readonly secretValue?: string | undefined;
  readonly enabled?: boolean | undefined;
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status})`);
  }
  return payload as T;
}

async function fetchPlugins(): Promise<PluginsSnapshot> {
  const response = await lcFetch("/api/localchat/plugins");
  return parseJsonOrThrow<PluginsSnapshot>(response);
}

async function togglePlugin(id: string, enabled: boolean): Promise<PluginRecord> {
  const response = await lcPost("/api/localchat/plugins/toggle", { id, enabled });
  const data = await parseJsonOrThrow<{ plugin: PluginRecord }>(response);
  return data.plugin;
}

async function updatePluginConfig(payload: UpdatePluginConfigPayload): Promise<PluginRecord> {
  const response = await lcPost("/api/localchat/plugins/config", payload);
  const data = await parseJsonOrThrow<{ plugin: PluginRecord }>(response);
  return data.plugin;
}

async function testPlugin(id: string): Promise<PluginTestResult> {
  const response = await lcPost("/api/localchat/plugins/test", { id });
  return parseJsonOrThrow<PluginTestResult>(response);
}

async function createCustomPlugin(payload: CreateCustomPluginPayload): Promise<PluginRecord> {
  const response = await lcPost("/api/localchat/plugins/custom", payload);
  const data = await parseJsonOrThrow<{ plugin: PluginRecord }>(response);
  return data.plugin;
}

async function deleteCustomPlugin(id: string): Promise<boolean> {
  const response = await lcPost("/api/localchat/plugins/custom/delete", { id });
  const data = await parseJsonOrThrow<{ deleted: boolean }>(response);
  return data.deleted;
}

async function revokePluginGrant(plugin: string, tool: string): Promise<void> {
  const response = await lcPost("/api/localchat/plugins/grants/revoke", { plugin, tool });
  await parseJsonOrThrow<{ ok: boolean }>(response);
}

export function usePlugins() {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<PluginsSnapshot>({
    plugins: [],
    grants: [],
    secretsProtection: "file",
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadFailedMessage = gt`Failed to load plugins.`;

  const refresh = async () => {
    try {
      const next = await fetchPlugins();
      setSnapshot(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : loadFailedMessage);
    } finally {
      setLoading(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads initial plugin catalog from local server.
  useEffect(() => {
    let cancelled = false;
    void fetchPlugins()
      .then((next) => {
        if (cancelled) return;
        setSnapshot(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : loadFailedMessage);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadFailedMessage]);

  useLocalChatEvents("plugins", () => {
    void refresh();
  });

  const toggle = async (id: string, enabled: boolean) => {
    setSnapshot((prev) => ({
      ...prev,
      plugins: prev.plugins.map((item) => (item.id === id ? { ...item, enabled } : item)),
    }));
    try {
      const updated = await togglePlugin(id, enabled);
      if (id === "web-search" && !updated.enabled) {
        useComposerModes.getState().clearMode("Web search");
      }
      setSnapshot((prev) => ({
        ...prev,
        plugins: prev.plugins.map((item) => (item.id === id ? updated : item)),
      }));
    } catch (err) {
      await refresh();
      throw err;
    }
  };

  const saveConfig = async (payload: UpdatePluginConfigPayload) => {
    const updated = await updatePluginConfig(payload);
    setSnapshot((prev) => ({
      ...prev,
      plugins: prev.plugins.map((item) => (item.id === updated.id ? updated : item)),
    }));
    return updated;
  };

  const addCustom = async (payload: CreateCustomPluginPayload) => {
    const created = await createCustomPlugin(payload);
    setSnapshot((prev) => ({
      ...prev,
      plugins: [...prev.plugins, created],
    }));
    return created;
  };

  const removeCustom = async (id: string) => {
    const deleted = await deleteCustomPlugin(id);
    if (deleted) {
      setSnapshot((prev) => ({
        ...prev,
        plugins: prev.plugins.filter((item) => item.id !== id),
        grants: prev.grants.filter((g) => g.plugin !== id),
      }));
    }
    return deleted;
  };

  const revokeGrant = async (plugin: string, tool: string) => {
    await revokePluginGrant(plugin, tool);
    setSnapshot((prev) => ({
      ...prev,
      grants: prev.grants.filter((g) => !(g.plugin === plugin && g.tool === tool)),
    }));
  };

  return {
    plugins: snapshot.plugins,
    grants: snapshot.grants,
    secretsProtection: snapshot.secretsProtection,
    loading,
    error,
    refresh,
    toggle,
    saveConfig,
    test: testPlugin,
    addCustom,
    removeCustom,
    revokeGrant,
  };
}
