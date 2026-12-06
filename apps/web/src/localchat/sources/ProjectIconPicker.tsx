import { useGT } from "gt-react";
import {
  BookOpenIcon,
  BrainIcon,
  BriefcaseIcon,
  Code2Icon,
  FlaskConicalIcon,
  FolderIcon,
  GlobeIcon,
  LightbulbIcon,
  PaletteIcon,
  RocketIcon,
  ShieldIcon,
  StarIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";

const PROJECT_ICONS = [
  { id: "Brain", icon: BrainIcon },
  { id: "BookOpen", icon: BookOpenIcon },
  { id: "Code2", icon: Code2Icon },
  { id: "Rocket", icon: RocketIcon },
  { id: "FlaskConical", icon: FlaskConicalIcon },
  { id: "Briefcase", icon: BriefcaseIcon },
  { id: "Globe", icon: GlobeIcon },
  { id: "Lightbulb", icon: LightbulbIcon },
  { id: "Palette", icon: PaletteIcon },
  { id: "Shield", icon: ShieldIcon },
  { id: "Sparkles", icon: StarIcon },
  { id: "Folder", icon: FolderIcon },
] as const;

export type ProjectIconName = (typeof PROJECT_ICONS)[number]["id"];

const PROJECT_COLORS = [
  { id: "pink", hex: "#ec4899" },
  { id: "violet", hex: "#8b5cf6" },
  { id: "blue", hex: "#3b82f6" },
  { id: "cyan", hex: "#06b6d4" },
  { id: "emerald", hex: "#10b981" },
  { id: "amber", hex: "#f59e0b" },
  { id: "orange", hex: "#f97316" },
  { id: "rose", hex: "#f43f5e" },
  { id: "slate", hex: "#94a3b8" },
  { id: "zinc", hex: "#a1a1aa" },
] as const;

export type ProjectColorName = (typeof PROJECT_COLORS)[number]["id"];

const COLOR_HEX_MAP = new Map<string, string>(PROJECT_COLORS.map((entry) => [entry.id, entry.hex]));

function resolveProjectColorHex(color: string | undefined): string | undefined {
  return color ? COLOR_HEX_MAP.get(color) : undefined;
}

function renderProjectIconGlyph(icon: string | undefined, className?: string): ReactNode {
  switch (icon) {
    case "Brain":
      return <BrainIcon aria-hidden className={className} />;
    case "BookOpen":
      return <BookOpenIcon aria-hidden className={className} />;
    case "Code2":
      return <Code2Icon aria-hidden className={className} />;
    case "Rocket":
      return <RocketIcon aria-hidden className={className} />;
    case "FlaskConical":
      return <FlaskConicalIcon aria-hidden className={className} />;
    case "Briefcase":
      return <BriefcaseIcon aria-hidden className={className} />;
    case "Globe":
      return <GlobeIcon aria-hidden className={className} />;
    case "Lightbulb":
      return <LightbulbIcon aria-hidden className={className} />;
    case "Palette":
      return <PaletteIcon aria-hidden className={className} />;
    case "Shield":
      return <ShieldIcon aria-hidden className={className} />;
    case "Sparkles":
      return <StarIcon aria-hidden className={className} />;
    default:
      return <FolderIcon aria-hidden className={className} />;
  }
}

export function ProjectIconBadge({
  icon,
  color,
  size = "md",
  className,
}: {
  readonly icon?: string;
  readonly color?: string;
  readonly size?: "sm" | "md" | "lg";
  readonly className?: string;
}) {
  const hex = resolveProjectColorHex(color);
  return (
    <span
      style={
        hex
          ? {
              backgroundColor: `color-mix(in srgb, ${hex} 16%, transparent)`,
              color: hex,
              boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${hex} 32%, transparent)`,
            }
          : undefined
      }
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-lg",
        !hex && "bg-muted text-muted-foreground ring-1 ring-inset ring-border/60",
        size === "sm" && "size-7 [&_svg]:size-3.5",
        size === "md" && "size-9 [&_svg]:size-4.5",
        size === "lg" && "size-10 rounded-xl [&_svg]:size-5",
        className,
      )}
    >
      {renderProjectIconGlyph(icon)}
    </span>
  );
}

export function ProjectIconPicker({
  icon,
  color,
  onChange,
}: {
  readonly icon: string;
  readonly color: string;
  readonly onChange: (next: { readonly icon: string; readonly color: string }) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const activeIcon = icon || "Folder";
  const activeColor = color || "zinc";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={gt`Choose project icon and color`}
            className="cursor-pointer rounded-xl outline-none transition-transform active:scale-95 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <ProjectIconBadge icon={activeIcon} color={activeColor} size="lg" />
      </PopoverTrigger>
      <PopoverPopup align="start" side="bottom" width="sm" padding="compact">
        <div className="space-y-3 p-1">
          <div>
            <p className="mb-2 font-medium text-muted-foreground text-xs">{gt`Icon`}</p>
            <div className="grid grid-cols-6 gap-1.5">
              {PROJECT_ICONS.map(({ id }) => {
                const selected = activeIcon === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-label={id}
                    aria-pressed={selected}
                    onClick={() => onChange({ icon: id, color: activeColor })}
                    className={cn(
                      "flex size-8 cursor-pointer items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "bg-foreground/12 text-foreground ring-1 ring-inset ring-foreground/25"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {renderProjectIconGlyph(id, "size-4")}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <p className="mb-2 font-medium text-muted-foreground text-xs">{gt`Color`}</p>
            <div className="grid grid-cols-5 gap-2">
              {PROJECT_COLORS.map((swatch) => {
                const selected = activeColor === swatch.id;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    aria-label={swatch.id}
                    aria-pressed={selected}
                    onClick={() => onChange({ icon: activeIcon, color: swatch.id })}
                    className={cn(
                      "flex size-7 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-105 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected && "ring-2 ring-inset ring-foreground",
                    )}
                  >
                    <span
                      className="size-4.5 rounded-full"
                      style={{ backgroundColor: swatch.hex }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
