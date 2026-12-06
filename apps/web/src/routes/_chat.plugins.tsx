import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  EllipsisIcon,
  KeyRoundIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { SidebarInset } from "../components/ui/sidebar";
import { Switch } from "../components/ui/switch";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { AddCustomPluginModal } from "../localchat/plugins/AddCustomPluginModal";
import { usePlugins, type PluginRecord } from "../localchat/plugins/api";
import { PluginConfigModal } from "../localchat/plugins/PluginConfigModal";
import { PluginIconTile } from "../localchat/plugins/PluginIcon";

type PluginsTab = "public" | "personal";

function PluginsPage() {
  const gt = useGT();
  const {
    plugins,
    grants,
    secretsProtection,
    loading,
    error,
    toggle,
    saveConfig,
    test,
    addCustom,
    removeCustom,
    revokeGrant,
  } = usePlugins();

  const [tab, setTab] = useState<PluginsTab>("public");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const selectedPlugin = plugins.find((p) => p.id === selectedPluginId) ?? null;

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const matchesSearch = (plugin: PluginRecord) => {
    if (!normalizedSearch) return true;
    return (
      plugin.name.toLowerCase().includes(normalizedSearch) ||
      plugin.description.toLowerCase().includes(normalizedSearch) ||
      plugin.id.toLowerCase().includes(normalizedSearch)
    );
  };

  const publicPlugins = plugins.filter((p) => p.kind === "builtin" && matchesSearch(p));
  const personalPlugins = plugins.filter((p) => p.kind === "mcp" && matchesSearch(p));
  const totalPublicCount = plugins.filter((p) => p.kind === "builtin").length;
  const totalPersonalCount = plugins.filter((p) => p.kind === "mcp").length;

  const renderStatusBadge = (plugin: PluginRecord) => {
    if (plugin.secretStatus === "key-mismatch") {
      return (
        <Badge variant="warning" size="sm">
          {gt`Reconnect`}
        </Badge>
      );
    }
    if (plugin.status === "ready") {
      return (
        <Badge variant="success" size="sm">
          {gt`Ready`}
        </Badge>
      );
    }
    if (plugin.status === "error") {
      return (
        <Badge variant="error" size="sm">
          {gt`Error`}
        </Badge>
      );
    }
    return (
      <Badge variant="secondary" size="sm">
        {gt`Setup`}
      </Badge>
    );
  };

  const renderPluginRow = (plugin: PluginRecord) => {
    const isSetup = plugin.status === "setup" && plugin.kind === "builtin";
    return (
      <div
        key={plugin.id}
        className="group flex items-center gap-3.5 rounded-xl border border-border/75 bg-card/65 px-4 py-3.5 transition-colors hover:border-border hover:bg-card"
      >
        <button
          type="button"
          onClick={() => setSelectedPluginId(plugin.id)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-left outline-none"
        >
          <PluginIconTile plugin={plugin} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{plugin.name}</span>
              {renderStatusBadge(plugin)}
              {plugin.kind === "mcp" ? (
                <Badge variant="outline" size="sm">
                  {plugin.config.transport === "stdio" ? gt`stdio` : gt`HTTP`}
                </Badge>
              ) : null}
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{plugin.description}</p>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <Switch
            size="sm"
            checked={plugin.enabled}
            aria-label={gt`Toggle ${plugin.name}`}
            onCheckedChange={(checked) => void toggle(plugin.id, checked)}
          />
          {plugin.kind === "mcp" ? (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Configure ${plugin.name}`}
                onClick={() => setSelectedPluginId(plugin.id)}
              >
                <EllipsisIcon />
              </Button>
              <Button
                variant="ghost-destructive"
                size="icon-sm"
                aria-label={gt`Delete ${plugin.name}`}
                onClick={() => void removeCustom(plugin.id)}
              >
                <Trash2Icon />
              </Button>
            </>
          ) : (
            <Button
              variant={isSetup ? "outline" : "ghost"}
              size="icon-sm"
              aria-label={isSetup ? gt`Set up ${plugin.name}` : gt`Configure ${plugin.name}`}
              onClick={() => setSelectedPluginId(plugin.id)}
            >
              {isSetup ? <PlusIcon /> : <EllipsisIcon />}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border/60">
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-foreground">{gt`Plugins`}</h1>
          </div>

          <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
            <label className="relative hidden w-56 items-center sm:flex">
              <SearchIcon
                className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={gt`Search plugins`}
                aria-label={gt`Search plugins`}
                className="h-8 w-full rounded-full border border-input bg-background/80 pr-3 pl-8 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring"
              />
            </label>

            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Plugin settings and permissions`}
              onClick={() => setSettingsOpen(true)}
            >
              <SettingsIcon />
            </Button>

            <Menu>
              <MenuTrigger render={<Button size="sm-pill" variant="default" />}>
                <span>{gt`Add`}</span>
                <ChevronDownIcon className="size-3.5" aria-hidden="true" />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => setAddOpen(true)}>
                  <PlusIcon className="size-4" aria-hidden="true" />
                  <span>{gt`Add custom MCP plugin`}</span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => setSelectedPluginId("web-search")}>
                  <span>{gt`Configure Web Search`}</span>
                </MenuItem>
                <MenuItem onClick={() => setSelectedPluginId("data-analysis")}>
                  <span>{gt`Configure Data Analysis`}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        </div>
      </WorkspacePageHeader>

      <main className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 py-6 sm:px-8">
        <div className="mx-auto max-w-4xl space-y-6">
          <div className="space-y-1">
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">{gt`Plugins`}</h2>
            <p className="text-sm text-muted-foreground">
              {gt`Connect plugins to let any model work across your tools`}
            </p>
          </div>

          <label className="relative flex items-center sm:hidden">
            <SearchIcon
              className="pointer-events-none absolute left-3 size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={gt`Search plugins`}
              aria-label={gt`Search plugins`}
              className="h-9 w-full rounded-full border border-input bg-background pr-3 pl-9 text-sm text-foreground outline-none focus:border-ring"
            />
          </label>

          <div
            role="tablist"
            aria-label={gt`Plugin categories`}
            className="flex items-center gap-1 border-b border-border/70"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "public"}
              onClick={() => setTab("public")}
              className={cn(
                "relative cursor-pointer px-3 pb-2.5 text-sm font-medium transition-colors",
                tab === "public"
                  ? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {gt`Public`}
              <span className="ml-1.5 text-xs text-muted-foreground">{totalPublicCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "personal"}
              onClick={() => setTab("personal")}
              className={cn(
                "relative cursor-pointer px-3 pb-2.5 text-sm font-medium transition-colors",
                tab === "personal"
                  ? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {gt`Personal`}
              <span className="ml-1.5 text-xs text-muted-foreground">{totalPersonalCount}</span>
            </button>
          </div>

          {error ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {error}
            </div>
          ) : null}

          {loading ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {[0, 1, 2, 3, 4, 5].map((idx) => (
                <div
                  key={idx}
                  className="h-[74px] animate-pulse rounded-xl border border-border/60 bg-muted/40"
                />
              ))}
            </div>
          ) : tab === "public" ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {gt`Popular`}
                </h3>
              </div>
              {publicPlugins.length === 0 ? (
                <div className="py-6">
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>{gt`No matching plugins`}</EmptyTitle>
                      <EmptyDescription>
                        {gt`Try a different search term or clear your filter.`}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {publicPlugins.map(renderPluginRow)}
                </div>
              )}
            </section>
          ) : (
            <section className="space-y-3">
              {personalPlugins.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border/80 py-6">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <PlusIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        {normalizedSearch
                          ? gt`No matching personal plugins`
                          : gt`No personal MCP plugins yet`}
                      </EmptyTitle>
                      <EmptyDescription>
                        {normalizedSearch
                          ? gt`Try a different search query.`
                          : gt`Register your own HTTP or stdio Model Context Protocol servers to extend LocalChat.`}
                      </EmptyDescription>
                    </EmptyHeader>
                    {!normalizedSearch ? (
                      <EmptyContent>
                        <Button onClick={() => setAddOpen(true)}>
                          <PlusIcon className="size-4" aria-hidden="true" />
                          {gt`Add your first custom MCP plugin`}
                        </Button>
                      </EmptyContent>
                    ) : null}
                  </Empty>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {personalPlugins.map(renderPluginRow)}
                </div>
              )}
            </section>
          )}
        </div>
      </main>

      <PluginConfigModal
        plugin={selectedPlugin}
        grants={grants}
        onClose={() => setSelectedPluginId(null)}
        onSave={saveConfig}
        onToggle={toggle}
        onTest={test}
        onDelete={removeCustom}
        onRevokeGrant={revokeGrant}
      />

      <AddCustomPluginModal
        open={addOpen}
        onOpenChange={setAddOpen}
        onCreate={async (payload) => {
          await addCustom(payload);
          setTab("personal");
        }}
      />

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{gt`Plugin security & permissions`}</DialogTitle>
            <DialogDescription>
              {gt`Inspect how plugin credentials are protected and manage saved tool approvals.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-5">
              <div className="rounded-xl border border-border/75 bg-muted/30 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <KeyRoundIcon className="size-4 text-primary" aria-hidden="true" />
                    <span>{gt`Secret storage protection`}</span>
                  </div>
                  <Badge
                    variant={secretsProtection === "os-keystore" ? "success" : "warning"}
                    size="sm"
                  >
                    {secretsProtection === "os-keystore"
                      ? gt`OS keystore (DPAPI)`
                      : gt`Local key file`}
                  </Badge>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  {secretsProtection === "os-keystore"
                    ? gt`Plugin API keys and tokens are encrypted with AES-256-GCM using a master key wrapped by your operating system keystore.`
                    : gt`Plugin API keys and tokens are encrypted with AES-256-GCM using a key stored beside your local data directory (dev or headless mode).`}
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <ShieldCheckIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                  <span>{gt`Saved "Always allow" grants`}</span>
                </div>
                {grants.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {gt`No tools have saved "Always allow" approvals yet.`}
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {grants.map((grant) => {
                      const pluginName =
                        plugins.find((p) => p.id === grant.plugin)?.name ?? grant.plugin;
                      return (
                        <li
                          key={`${grant.plugin}:${grant.tool}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-foreground">
                              {pluginName}
                            </div>
                            <code className="block truncate font-mono text-2xs text-muted-foreground">
                              {grant.tool}
                            </code>
                          </div>
                          <Button
                            variant="ghost-destructive"
                            size="xs"
                            onClick={() => void revokeGrant(grant.plugin, grant.tool)}
                          >
                            {gt`Revoke`}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{gt`Close`}</DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/plugins")({
  component: PluginsPage,
});
