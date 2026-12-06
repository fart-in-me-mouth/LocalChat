import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BarChart3Icon,
  Columns3Icon,
  FileSearchIcon,
  FolderIcon,
  Gamepad2Icon,
  GlobeIcon,
  ImageIcon,
  LibraryBigIcon,
  LinkIcon,
  MessageCircleDashedIcon,
  PaperclipIcon,
  PencilLineIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import type { DraftId } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import { ComparePicker } from "~/localchat/chat/ComparePicker";
import { type ComposerMode, useComposerModes } from "~/localchat/chat/stores";
import { usePlugins } from "~/localchat/plugins";
import { AddWebPageDialog } from "~/localchat/sources";
import { SketchModal } from "~/localchat/space";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useTemporaryChat } from "./useTemporaryChat";

function Row(props: { icon: ReactNode; label: string; description: string; active?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-3 text-sm">
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
        {props.icon}
      </span>
      <span className="min-w-0 truncate">
        <span className={cn("font-medium text-foreground", props.active && "text-primary")}>
          {props.label}
        </span>
        <span className="ml-2 text-muted-foreground text-xs">{props.description}</span>
      </span>
    </span>
  );
}

const NO_MODES: ReadonlyArray<ComposerMode> = [];

export function ComposerPlusMenu({
  draftId,
  canAttach,
  onOpenPicker,
  modeKey,
  environmentId,
  threadId,
  projectId,
  sourceScope,
  getPrompt,
  onPromptSent,
  onAttachFiles,
  onInsertText,
}: {
  readonly draftId: DraftId | null;
  readonly canAttach: boolean;
  readonly onOpenPicker: () => void;
  /** Names this composer's sticky modes; the send path reads them under the same key. */
  readonly modeKey: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  /** Where "Add web page" files the page: the chat's project, or the chat itself. */
  readonly sourceScope: string | null;
  readonly getPrompt: () => string;
  readonly onPromptSent: () => void;
  readonly onAttachFiles: (files: File[]) => void;
  readonly onInsertText: (text: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const temporary = useTemporaryChat(draftId);
  const modes = useComposerModes((state) => state.byKey[modeKey] ?? NO_MODES);
  const toggleMode = useComposerModes((state) => state.toggle);
  const { plugins } = usePlugins();
  const [dialog, setDialog] = useState<"web-page" | "sketch" | "compare" | null>(null);
  const imagePlugin = plugins.find((plugin) => plugin.id === "image-gen");
  const imageReady = imagePlugin?.enabled === true && imagePlugin.status === "ready";
  const webSearchPlugin = plugins.find((plugin) => plugin.id === "web-search");
  const webSearchEnabled = webSearchPlugin === undefined ? true : webSearchPlugin.enabled === true;
  const visibleModes = webSearchEnabled ? modes : modes.filter((mode) => mode !== "Web search");
  const modeLabels: Record<ComposerMode, string> = {
    "Web search": gt`Web search`,
    "Deep research": gt`Deep research`,
    Data: gt`Data`,
    "Game Studio": gt`Game Studio`,
    "Create image": gt`Create image`,
  };
  const modeIcons: Record<ComposerMode, ReactNode> = {
    "Web search": <GlobeIcon />,
    "Deep research": <FileSearchIcon />,
    Data: <BarChart3Icon />,
    "Game Studio": <Gamepad2Icon />,
    "Create image": <ImageIcon />,
  };
  const modeRow = (mode: ComposerMode, icon: ReactNode, label: string, description: string) => (
    <MenuItem className="min-h-9" onClick={() => toggleMode(modeKey, mode)}>
      <Row
        icon={icon}
        label={label}
        description={modes.includes(mode) ? gt`On for this chat` : description}
        active={modes.includes(mode)}
      />
    </MenuItem>
  );
  return (
    <>
      <Menu>
        <MenuTrigger
          aria-label={gt`Add files and more`}
          render={
            <button
              type="button"
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-accent"
            />
          }
        >
          <PlusIcon className="size-[18px]" />
        </MenuTrigger>
        <MenuPopup
          side="top"
          align="start"
          sideOffset={10}
          className="min-w-80"
          {...composerFloatingLayerProps}
        >
          {canAttach ? (
            <MenuItem className="min-h-9" onClick={onOpenPicker}>
              <Row
                icon={<PaperclipIcon />}
                label={gt`Add photos & files`}
                description={gt`Upload from computer`}
              />
            </MenuItem>
          ) : null}
          <MenuItem
            className="min-h-9"
            onClick={() => window.dispatchEvent(new Event("localchat:library"))}
          >
            <Row
              icon={<LibraryBigIcon />}
              label={gt`Add from library`}
              description={gt`Reuse a saved file`}
            />
          </MenuItem>
          {sourceScope !== null ? (
            <MenuItem className="min-h-9" onClick={() => setDialog("web-page")}>
              <Row
                icon={<LinkIcon />}
                label={gt`Add web page`}
                description={gt`Read a link as a source`}
              />
            </MenuItem>
          ) : null}
          {canAttach ? (
            <MenuItem className="min-h-9" onClick={() => setDialog("sketch")}>
              <Row
                icon={<PencilLineIcon />}
                label={gt`Sketch`}
                description={gt`Draw and attach it`}
              />
            </MenuItem>
          ) : null}
          <MenuSeparator />
          {webSearchEnabled ? (
            modeRow("Web search", <GlobeIcon />, gt`Web search`, gt`Use the web when needed`)
          ) : (
            <MenuItem className="min-h-9" onClick={() => void navigate({ to: "/plugins" })}>
              <Row icon={<GlobeIcon />} label={gt`Web search`} description={gt`Off in Plugins`} />
            </MenuItem>
          )}
          {modeRow(
            "Deep research",
            <FileSearchIcon />,
            gt`Deep research`,
            gt`A cited, multi-step report`,
          )}
          {modeRow("Data", <BarChart3Icon />, gt`Data`, gt`Analyze a spreadsheet or CSV`)}
          {modeRow("Game Studio", <Gamepad2Icon />, gt`Game Studio`, gt`Build a playable game`)}
          {threadId !== null ? (
            <MenuItem className="min-h-9" onClick={() => setDialog("compare")}>
              <Row
                icon={<Columns3Icon />}
                label={gt`Compare models`}
                description={gt`Ask two or three at once`}
              />
            </MenuItem>
          ) : null}
          {imageReady ? (
            modeRow("Create image", <ImageIcon />, gt`Create image`, gt`Describe what to draw`)
          ) : (
            <MenuItem className="min-h-9" onClick={() => void navigate({ to: "/plugins" })}>
              <Row icon={<ImageIcon />} label={gt`Create image`} description={gt`Set up`} />
            </MenuItem>
          )}
          <MenuSeparator />
          {draftId ? (
            <MenuItem
              className="min-h-9"
              onClick={() => openCommandPalette({ open: "add-project", draftId })}
            >
              <Row
                icon={<FolderIcon />}
                label={gt`Work in a project`}
                description={gt`Start a chat in a project`}
              />
            </MenuItem>
          ) : null}
          {draftId && temporary.available ? (
            <MenuItem className="min-h-9" onClick={() => void temporary.toggle()}>
              <Row
                icon={<MessageCircleDashedIcon />}
                label={gt`Temporary chat`}
                description={temporary.isTemporary ? gt`On` : gt`Not saved to history or memory`}
                active={temporary.isTemporary}
              />
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {visibleModes.map((mode) => (
        <button
          key={mode}
          type="button"
          aria-label={gt`Turn off ${modeLabels[mode]}`}
          onClick={() => toggleMode(modeKey, mode)}
          className="group/mode inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-primary/10 pr-2 pl-2.5 font-medium text-primary text-xs outline-none transition-colors hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-3.5"
        >
          {modeIcons[mode]}
          <span className="@max-[30rem]/composer-surface:hidden">{modeLabels[mode]}</span>
          <XIcon className="opacity-60 group-hover/mode:opacity-100" />
        </button>
      ))}
      {sourceScope !== null ? (
        <AddWebPageDialog
          open={dialog === "web-page"}
          onOpenChange={(open) => setDialog(open ? "web-page" : null)}
          scope={sourceScope}
          onAdded={(file) => onInsertText(`@Source:${file.name} `)}
        />
      ) : null}
      <SketchModal
        open={dialog === "sketch"}
        onOpenChange={(open) => setDialog(open ? "sketch" : null)}
        onAttach={(file) => onAttachFiles([file])}
      />
      {threadId !== null ? (
        <ComparePicker
          open={dialog === "compare"}
          onOpenChange={(open) => setDialog(open ? "compare" : null)}
          environmentId={environmentId}
          threadId={threadId}
          projectId={projectId}
          isDraft={draftId !== null}
          getPrompt={getPrompt}
          onStarted={onPromptSent}
        />
      ) : null}
    </>
  );
}
