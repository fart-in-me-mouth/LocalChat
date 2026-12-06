import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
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
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { useResponseStyles, type ResponseStyle } from "./api";

const MAX_NAME_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_INSTRUCTION_CHARS = 2000;

export interface ResponseStylePickerProps {
  /** Compact pill for the chat composer, or full selector with custom list for Personalization Settings. */
  readonly variant?: "composer" | "settings";
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onStyleChange?: (styleId: string) => void;
}

export function ResponseStylePicker({
  variant = "composer",
  disabled = false,
  className,
  onStyleChange,
}: ResponseStylePickerProps) {
  const gt = useGT();
  const {
    activeId,
    activeStyle,
    builtin,
    custom,
    available,
    loading,
    selectStyle,
    saveCustomStyle,
    removeCustomStyle,
  } = useResponseStyles();

  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingStyle, setEditingStyle] = useState<ResponseStyle | null>(null);

  if (!available) return null;

  const isCustomActive = activeId !== "normal";
  const triggerLabel =
    variant === "composer" && !isCustomActive ? gt`Style` : (activeStyle?.name ?? gt`Normal`);

  const handleSelect = async (id: string) => {
    if (id === activeId || selectingId !== null) return;
    setSelectingId(id);
    try {
      await selectStyle(id);
      onStyleChange?.(id);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not switch response style`,
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSelectingId(null);
    }
  };

  const openCreateModal = () => {
    setEditingStyle(null);
    setModalOpen(true);
  };

  const openEditModal = (style: ResponseStyle) => {
    setEditingStyle(style);
    setModalOpen(true);
  };

  const handleQuickDelete = async (style: ResponseStyle) => {
    try {
      const next = await removeCustomStyle(style.id);
      onStyleChange?.(next.activeId);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not delete style`,
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  };

  const menuControl = (
    <Menu>
      <MenuTrigger
        render={
          variant === "composer" ? (
            <button
              type="button"
              disabled={disabled || loading}
              aria-label={gt`Response style: ${activeStyle?.name ?? gt`Normal`}`}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 font-medium text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                isCustomActive
                  ? "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/15"
                  : "border-border/70 bg-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                className,
              )}
            />
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || loading}
              className={cn("justify-between", className)}
            />
          )
        }
      >
        <SlidersHorizontalIcon aria-hidden className="size-3.5 shrink-0 opacity-80" />
        <span className="max-w-32 truncate">{triggerLabel}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-70" />
      </MenuTrigger>

      <MenuPopup align={variant === "composer" ? "start" : "end"} className="w-72">
        <MenuGroup>
          <MenuGroupLabel>{gt`Response styles`}</MenuGroupLabel>
          {builtin.map((style) => {
            const active = style.id === activeId;
            return (
              <MenuItem
                key={style.id}
                onClick={() => void handleSelect(style.id)}
                className="items-start"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 font-medium text-foreground text-sm leading-tight">
                    <span className="truncate">{style.name}</span>
                  </div>
                  {style.description ? (
                    <p className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-snug">
                      {style.description}
                    </p>
                  ) : null}
                </div>
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                  {selectingId === style.id ? (
                    <Spinner className="size-3.5" />
                  ) : active ? (
                    <CheckIcon aria-hidden className="size-4 text-primary" />
                  ) : null}
                </span>
              </MenuItem>
            );
          })}
        </MenuGroup>

        {custom.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{gt`Custom styles`}</MenuGroupLabel>
              {custom.map((style) => {
                const active = style.id === activeId;
                return (
                  <div key={style.id} className="group flex items-center gap-1">
                    <MenuItem
                      onClick={() => void handleSelect(style.id)}
                      className="min-w-0 flex-1 items-start"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground text-sm leading-tight">
                          {style.name}
                        </div>
                        {style.description ? (
                          <p className="mt-0.5 line-clamp-1 text-muted-foreground text-xs leading-snug">
                            {style.description}
                          </p>
                        ) : null}
                      </div>
                      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                        {selectingId === style.id ? (
                          <Spinner className="size-3.5" />
                        ) : active ? (
                          <CheckIcon aria-hidden className="size-4 text-primary" />
                        ) : null}
                      </span>
                    </MenuItem>
                    <button
                      type="button"
                      aria-label={gt`Edit ${style.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        openEditModal(style);
                      }}
                      className="mr-1 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <PencilIcon aria-hidden className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </MenuGroup>
          </>
        ) : null}

        <MenuSeparator />
        <MenuItem onClick={openCreateModal}>
          <PlusIcon aria-hidden className="size-4" />
          <span className="font-medium">{gt`Create custom style`}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );

  return (
    <>
      {variant === "settings" ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {menuControl}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || loading}
              onClick={openCreateModal}
            >
              <PlusIcon aria-hidden className="size-3.5" />
              {gt`Create custom style`}
            </Button>
          </div>

          {custom.length > 0 ? (
            <ul className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70">
              {custom.map((style) => {
                const active = style.id === activeId;
                return (
                  <li
                    key={style.id}
                    className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm"
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelect(style.id)}
                      className="min-w-0 flex-1 cursor-pointer text-left outline-none"
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">{style.name}</span>
                        {active ? (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 font-medium text-2xs text-primary">
                            {gt`Active`}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-muted-foreground text-xs">
                        {style.description || style.instruction}
                      </p>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={gt`Edit ${style.name}`}
                        onClick={() => openEditModal(style)}
                      >
                        <PencilIcon aria-hidden className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={gt`Delete ${style.name}`}
                        onClick={() => void handleQuickDelete(style)}
                      >
                        <Trash2Icon aria-hidden className="size-3.5" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : (
        menuControl
      )}

      {modalOpen ? (
        <CustomStyleModal
          open={modalOpen}
          initialStyle={editingStyle}
          onOpenChange={(nextOpen) => {
            setModalOpen(nextOpen);
            if (!nextOpen) setEditingStyle(null);
          }}
          onSave={async (payload) => {
            const saved = await saveCustomStyle(payload);
            if (editingStyle === null) {
              await selectStyle(saved.style.id);
              onStyleChange?.(saved.style.id);
            }
          }}
          onDelete={
            editingStyle
              ? async () => {
                  const next = await removeCustomStyle(editingStyle.id);
                  onStyleChange?.(next.activeId);
                }
              : undefined
          }
        />
      ) : null}
    </>
  );
}

function CustomStyleModal(props: {
  readonly open: boolean;
  readonly initialStyle: ResponseStyle | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (input: {
    readonly id?: string | undefined;
    readonly name: string;
    readonly description?: string | undefined;
    readonly instruction: string;
  }) => Promise<void>;
  readonly onDelete?: (() => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const isEditing = props.initialStyle !== null;
  const [name, setName] = useState(props.initialStyle?.name ?? "");
  const [description, setDescription] = useState(props.initialStyle?.description ?? "");
  const [instruction, setInstruction] = useState(props.initialStyle?.instruction ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await props.onSave({
        ...(props.initialStyle ? { id: props.initialStyle.id } : {}),
        name: name.trim(),
        description: description.trim(),
        instruction: instruction.trim(),
      });
      props.onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not save style.`);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!props.onDelete || busy) return;
    setError(null);
    setBusy(true);
    try {
      await props.onDelete();
      props.onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not delete style.`);
    } finally {
      setBusy(false);
    }
  };

  const canSave = !busy && name.trim().length > 0 && instruction.trim().length > 0;

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg">
        <form onSubmit={(event) => void handleSubmit(event)}>
          <DialogHeader>
            <DialogTitle>{isEditing ? gt`Edit custom style` : gt`Create custom style`}</DialogTitle>
            <DialogDescription>
              {gt`Define a reusable tone or formatting directive you can switch to from any chat.`}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-4">
              {error ? (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive-foreground text-sm"
                >
                  {error}
                </p>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="lc-style-name">{gt`Name`}</Label>
                <Input
                  id="lc-style-name"
                  value={name}
                  maxLength={MAX_NAME_CHARS}
                  disabled={busy}
                  placeholder={gt`e.g. Executive Brief`}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="lc-style-description">{gt`Short description (optional)`}</Label>
                <Input
                  id="lc-style-description"
                  value={description}
                  maxLength={MAX_DESCRIPTION_CHARS}
                  disabled={busy}
                  placeholder={gt`e.g. Bottom line up front with three bullets`}
                  onChange={(event) => setDescription(event.currentTarget.value)}
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="lc-style-instruction">{gt`Instructions`}</Label>
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {gt`${instruction.length} / ${MAX_INSTRUCTION_CHARS}`}
                  </span>
                </div>
                <Textarea
                  id="lc-style-instruction"
                  rows={5}
                  value={instruction}
                  maxLength={MAX_INSTRUCTION_CHARS}
                  disabled={busy}
                  placeholder={gt`Tell the model how to structure, format, or phrase replies when this style is active.`}
                  onChange={(event) => setInstruction(event.currentTarget.value)}
                />
              </div>
            </div>
          </DialogPanel>

          <DialogFooter className="justify-between">
            <div>
              {props.onDelete ? (
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                >
                  <Trash2Icon aria-hidden className="size-3.5" />
                  {gt`Delete`}
                </Button>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <DialogClose
                render={<Button type="button" variant="outline" size="sm" disabled={busy} />}
              >
                {gt`Cancel`}
              </DialogClose>
              <Button type="submit" size="sm" disabled={!canSave}>
                {busy ? <Spinner className="size-3.5" /> : null}
                {isEditing ? gt`Save changes` : gt`Create style`}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
