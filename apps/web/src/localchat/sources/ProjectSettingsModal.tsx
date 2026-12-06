import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LockIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { updateProjectMeta, type ProjectMeta, type ProjectSpaceAccess } from "./api";
import { ProjectIconPicker } from "./ProjectIconPicker";

interface ProjectSettingsModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly scope: string;
  readonly initialTitle: string;
  readonly initialMeta: ProjectMeta;
  readonly onSaved?: (next: { readonly title: string; readonly meta: ProjectMeta }) => void;
}

export function ProjectSettingsModal({
  open,
  onOpenChange,
  scope,
  initialTitle,
  initialMeta,
  onSaved,
}: ProjectSettingsModalProps) {
  const gt = useGT();
  const navigate = useNavigate();

  const [title, setTitle] = useState(initialTitle);
  const [icon, setIcon] = useState(initialMeta.icon || "Folder");
  const [color, setColor] = useState(initialMeta.color || "blue");
  const [instructions, setInstructions] = useState(initialMeta.instructions);
  const [isolated, setIsolated] = useState(initialMeta.isolated);
  const [spaceAccess, setSpaceAccess] = useState<ProjectSpaceAccess>(
    initialMeta.isolated ? "own" : initialMeta.spaceAccess,
  );
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setTitle(initialTitle);
      setIcon(initialMeta.icon || "Folder");
      setColor(initialMeta.color || "blue");
      setInstructions(initialMeta.instructions);
      setIsolated(initialMeta.isolated);
      setSpaceAccess(initialMeta.isolated ? "own" : initialMeta.spaceAccess);
      setError(null);
    }
    onOpenChange(nextOpen);
  };

  const memoryMode = isolated ? "project-only" : "default";
  const effectiveSpaceAccess: ProjectSpaceAccess = isolated ? "own" : spaceAccess;

  const handleSave = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(gt`Enter a project name.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await updateProjectMeta({
        scope,
        title: trimmedTitle,
        icon,
        color,
        instructions,
        isolated,
        spaceAccess: effectiveSpaceAccess,
      });
      window.dispatchEvent(new Event("localchat:folders-changed"));
      onSaved?.({ title: trimmedTitle, meta: saved });
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not save project settings.`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProject = async () => {
    setDeleting(true);
    setError(null);
    try {
      const response = await fetch("/api/localchat/library", {
        method: "POST",
        headers: { "X-Local-Chat": "library", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deleteFolder", id: scope, mode: "keepChats" }),
      });
      if (!response.ok) {
        let message = gt`Could not delete project.`;
        try {
          const body = (await response.json()) as { readonly error?: unknown };
          if (typeof body.error === "string" && body.error.trim().length > 0) {
            message = body.error;
          }
        } catch {
          // Ignore non-JSON failure bodies.
        }
        setError(message);
        setConfirmDeleteOpen(false);
        return;
      }
      window.dispatchEvent(new Event("localchat:folders-changed"));
      setConfirmDeleteOpen(false);
      onOpenChange(false);
      await navigate({ to: "/" });
    } catch {
      setError(gt`Could not delete project.`);
      setConfirmDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{gt`Project settings`}</DialogTitle>
            <DialogDescription>
              {gt`Customize this project's appearance, instructions, and privacy boundaries.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-2">
              <Label htmlFor="lc-project-name">{gt`Project name`}</Label>
              <div className="flex items-center gap-3">
                <ProjectIconPicker
                  icon={icon}
                  color={color}
                  onChange={(next) => {
                    setIcon(next.icon);
                    setColor(next.color);
                  }}
                />
                <Input
                  id="lc-project-name"
                  value={title}
                  maxLength={100}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={gt`Project name`}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="lc-project-instructions">{gt`Instructions`}</Label>
              <Textarea
                id="lc-project-instructions"
                rows={4}
                value={instructions}
                maxLength={12000}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder={gt`Set context and customize how models respond in this project.`}
              />
              <p className="text-muted-foreground text-xs">
                {gt`Applied to every chat in this project. Project instructions take precedence over personal instructions.`}
              </p>
            </div>

            <div className="space-y-2">
              <Label>{gt`Memory`}</Label>
              <Select
                value={memoryMode}
                onValueChange={(value) => {
                  const nextIsolated = value === "project-only";
                  setIsolated(nextIsolated);
                  if (nextIsolated) setSpaceAccess("own");
                }}
              >
                <SelectTrigger aria-label={gt`Memory mode`}>
                  <SelectValue>
                    {memoryMode === "project-only" ? gt`Project-only` : gt`Default`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="default">{gt`Default`}</SelectItem>
                  <SelectItem value="project-only">{gt`Project-only`}</SelectItem>
                </SelectPopup>
              </Select>
              <p className="text-muted-foreground text-xs">
                {isolated
                  ? gt`Chats in this project can only access memory and sources inside this project. Nothing outside this project is read, and network tools stay off.`
                  : gt`Chats in this project can reference your saved personal memory alongside this project's sources.`}
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{gt`Space access`}</Label>
                {isolated ? (
                  <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
                    <LockIcon aria-hidden className="size-3" />
                    {gt`Locked by Project-only memory`}
                  </span>
                ) : null}
              </div>
              <Select
                value={effectiveSpaceAccess}
                disabled={isolated}
                onValueChange={(value) => {
                  if (value === "own" || value === "all") setSpaceAccess(value);
                }}
              >
                <SelectTrigger aria-label={gt`Space access`}>
                  <SelectValue>
                    {effectiveSpaceAccess === "all" ? gt`All spaces` : gt`Disabled / Project only`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="all">{gt`All spaces`}</SelectItem>
                  <SelectItem value="own">{gt`Disabled / Project only`}</SelectItem>
                </SelectPopup>
              </Select>
              <p className="text-muted-foreground text-xs">
                {effectiveSpaceAccess === "all"
                  ? gt`Allow chats in this project to read shared Space artifacts in addition to project files.`
                  : gt`Restrict artifact access strictly to items created within this project.`}
              </p>
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive-foreground text-sm"
              >
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter className="items-center sm:justify-between">
            <Button
              type="button"
              variant="destructive"
              size="sm-pill"
              disabled={saving || deleting}
              onClick={() => setConfirmDeleteOpen(true)}
            >
              <Trash2Icon aria-hidden className="size-3.5" />
              {gt`Delete project`}
            </Button>
            <div className="flex items-center gap-2">
              <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
                {gt`Cancel`}
              </DialogClose>
              <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
                {saving ? gt`Saving…` : gt`Save`}
              </Button>
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Delete project?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {initialMeta.isolated
                ? gt`Turn off Project-only memory and save before deleting this project. Existing chats will remain in your library.`
                : gt`This removes the project folder while keeping all of your chats in the library.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" disabled={deleting} />}>
              {gt`Cancel`}
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting || initialMeta.isolated}
              onClick={() => void handleDeleteProject()}
            >
              {deleting ? gt`Deleting…` : gt`Delete project`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
