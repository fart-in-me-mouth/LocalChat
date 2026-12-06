import {
  CalendarClockIcon,
  LayoutGridIcon,
  LibraryBigIcon,
  LockIcon,
  PanelLeftCloseIcon,
  PlugIcon,
  SearchIcon,
  SquarePenIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { memo, useEffect, useState, type ComponentProps } from "react";
import { Link } from "@tanstack/react-router";
import { fetchLocalChatAuthStatus, logoutLocalChat } from "../../localchat/auth/api";
import { useLocalChatEvents } from "../../localchat/events";

import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useScratchProject } from "../../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { openCommandPalette } from "../../commandPaletteBus";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarUpdateArchitectureWarning } from "./SidebarUpdatePill";
import { SidebarFooter, SidebarTrigger, useSidebar, useSidebarMobile } from "../ui/sidebar";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const ROW_STYLE = { fontSize: 13.5 } as const;

const ROW_CLASS_NAME =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-50";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const { toggleSidebar } = useSidebar();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-1 pr-2",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex min-w-0 flex-1 items-center gap-2">
        <SidebarBrand onBackdrop={backdropVariant !== null} />
        {pillLabel ? (
          <Badge data-environment-identification="pill" size="sm" variant="secondary">
            {pillLabel}
          </Badge>
        ) : null}
      </div>
      <div className="relative z-10 flex shrink-0 items-center [-webkit-app-region:no-drag]">
        <HeaderIconButton
          label={gt`Search chats`}
          onClick={() => openCommandPalette({ query: "" })}
        >
          <SearchIcon className="size-4" />
        </HeaderIconButton>
        <HeaderIconButton
          className="hidden md:inline-flex"
          label={gt`Close sidebar`}
          onClick={toggleSidebar}
        >
          <PanelLeftCloseIcon className="size-4" />
        </HeaderIconButton>
      </div>
    </div>
  );
});

function HeaderIconButton({
  label,
  className,
  children,
  ...rest
}: { label: string } & Omit<ComponentProps<typeof Button>, "aria-label" | "size" | "variant">) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          {...rest}
          aria-label={label}
          className={cn("size-7", className)}
          size="icon-sm"
          variant="ghost-muted"
        />
      }
      label={label}
      side="bottom"
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function SidebarBrandWidthProbe({
  onWidthChange,
}: {
  isElectron?: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarBrandMark onBackdrop={false} />
        <div className="w-14" />
      </div>
    </div>
  );
}

function SidebarBrand({ onBackdrop }: { onBackdrop: boolean }) {
  const gt = useGT();
  return (
    <Link
      aria-label={gt`Local Chat home`}
      className={cn(
        "relative z-10 ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md px-1 outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex [-webkit-app-region:no-drag]",
        onBackdrop ? "text-primary-foreground" : "text-foreground",
      )}
      to="/"
    >
      <SidebarBrandMark onBackdrop={onBackdrop} />
    </Link>
  );
}

function SidebarBrandMark({ onBackdrop }: { onBackdrop: boolean }) {
  return (
    <span
      className={cn(
        "truncate text-base font-semibold tracking-tight",
        onBackdrop ? "text-primary-foreground" : "text-foreground",
      )}
    >
      {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product wordmark */}
      {"Local Chat"}
    </span>
  );
}

/** "New chat", "Library" and the LocalChat pages, the rows under the header. */
export const SidebarPrimaryActions = memo(function SidebarPrimaryActions() {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const target = scratchEnvironmentId(usePrimaryEnvironmentId());
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  return (
    <nav aria-label={gt`Sidebar actions`} className="flex flex-col gap-px">
      <button
        type="button"
        className={ROW_CLASS_NAME}
        style={ROW_STYLE}
        disabled={!target}
        onClick={() => {
          if (!target) return;
          if (isMobile) setOpenMobile(false);
          void startScratchThread(target);
        }}
      >
        <SquarePenIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {gt`New chat`}
      </button>
      <button
        type="button"
        className={ROW_CLASS_NAME}
        style={ROW_STYLE}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
          window.dispatchEvent(new Event("localchat:library"));
        }}
      >
        <LibraryBigIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {gt`Library`}
      </button>
      <Link to="/space" className={ROW_CLASS_NAME} style={ROW_STYLE} onClick={closeMobile}>
        <LayoutGridIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {gt`Space`}
      </Link>
      <Link to="/scheduled" className={ROW_CLASS_NAME} style={ROW_STYLE} onClick={closeMobile}>
        <CalendarClockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {gt`Scheduled`}
      </Link>
      <Link to="/plugins" className={ROW_CLASS_NAME} style={ROW_STYLE} onClick={closeMobile}>
        <PlugIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {gt`Plugins`}
      </Link>
    </nav>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  const gt = useGT();
  const [passwordEnabled, setPasswordEnabled] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reflects whether the quick-lock button should be shown.
  useEffect(() => {
    let active = true;
    void fetchLocalChatAuthStatus().then((status) => {
      if (active && status !== null) {
        setPasswordEnabled(status.passwordEnabled);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useLocalChatEvents("auth", () => {
    void fetchLocalChatAuthStatus().then((status) => {
      if (status !== null) setPasswordEnabled(status.passwordEnabled);
    });
  });

  return (
    <SidebarFooter>
      <div className="flex flex-col gap-1">
        {typeof window !== "undefined" && window.desktopBridge ? (
          <SidebarUpdateArchitectureWarning />
        ) : null}
        <SidebarThreadUndoNotice />
        <div className="flex items-center gap-1">
          <Link
            className={cn(ROW_CLASS_NAME, "h-9 min-w-0 flex-1")}
            style={ROW_STYLE}
            to="/settings"
          >
            <span
              aria-hidden
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground"
            >
              {"L"}
            </span>
            {gt`Settings`}
          </Link>
          {passwordEnabled ? (
            <SharedTooltipTrigger
              label={gt`Lock and sign out`}
              render={
                <button
                  type="button"
                  aria-label={gt`Lock and sign out`}
                  className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => {
                    void logoutLocalChat().then(() => {
                      window.location.replace("/pair");
                    });
                  }}
                />
              }
            >
              <LockIcon aria-hidden className="size-4" />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </div>
    </SidebarFooter>
  );
});
