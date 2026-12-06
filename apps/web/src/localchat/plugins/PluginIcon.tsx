import {
  BarChart3Icon,
  CalendarIcon,
  GitBranchIcon,
  GlobeIcon,
  HardDriveIcon,
  ImageIcon,
  MailIcon,
  PlugIcon,
  TerminalIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import type { PluginRecord } from "./api";

interface TileStyle {
  readonly bg: string;
  readonly fg: string;
}

const PLUGIN_STYLES: Record<string, TileStyle> = {
  gmail: {
    bg: "bg-red-500/12 border-red-500/20 dark:bg-red-500/18 dark:border-red-500/25",
    fg: "text-red-600 dark:text-red-400",
  },
  "google-drive": {
    bg: "bg-amber-500/12 border-amber-500/20 dark:bg-amber-500/18 dark:border-amber-500/25",
    fg: "text-amber-600 dark:text-amber-400",
  },
  "google-calendar": {
    bg: "bg-blue-500/12 border-blue-500/20 dark:bg-blue-500/18 dark:border-blue-500/25",
    fg: "text-blue-600 dark:text-blue-400",
  },
  github: {
    bg: "bg-zinc-900/10 border-zinc-900/18 dark:bg-zinc-100/12 dark:border-zinc-100/20",
    fg: "text-zinc-900 dark:text-zinc-100",
  },
  "web-search": {
    bg: "bg-sky-500/12 border-sky-500/20 dark:bg-sky-500/18 dark:border-sky-500/25",
    fg: "text-sky-600 dark:text-sky-400",
  },
  "data-analysis": {
    bg: "bg-emerald-500/12 border-emerald-500/20 dark:bg-emerald-500/18 dark:border-emerald-500/25",
    fg: "text-emerald-600 dark:text-emerald-400",
  },
  "image-gen": {
    bg: "bg-violet-500/12 border-violet-500/20 dark:bg-violet-500/18 dark:border-violet-500/25",
    fg: "text-violet-600 dark:text-violet-400",
  },
};

export function PluginIconTile({
  plugin,
  size = "default",
  className,
}: {
  readonly plugin: Pick<PluginRecord, "id" | "kind" | "config">;
  readonly size?: "sm" | "default" | "lg";
  readonly className?: string;
}) {
  const style = PLUGIN_STYLES[plugin.id] ?? {
    bg: "bg-primary/10 border-primary/20",
    fg: "text-primary",
  };
  const boxClass =
    size === "sm"
      ? "size-8 rounded-lg [&_svg]:size-4"
      : size === "lg"
        ? "size-11 rounded-xl [&_svg]:size-5"
        : "size-10 rounded-xl [&_svg]:size-[18px]";

  const renderGlyph = () => {
    switch (plugin.id) {
      case "gmail":
        return <MailIcon />;
      case "google-drive":
        return <HardDriveIcon />;
      case "google-calendar":
        return <CalendarIcon />;
      case "github":
        return <GitBranchIcon />;
      case "web-search":
        return <GlobeIcon />;
      case "data-analysis":
        return <BarChart3Icon />;
      case "image-gen":
        return <ImageIcon />;
      default:
        return plugin.config.transport === "stdio" ? <TerminalIcon /> : <PlugIcon />;
    }
  };

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center border",
        boxClass,
        style.bg,
        style.fg,
        className,
      )}
    >
      {renderGlyph()}
    </span>
  );
}
