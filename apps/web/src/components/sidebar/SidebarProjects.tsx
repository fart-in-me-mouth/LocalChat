import { useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ProjectIconBadge, useProjectMeta } from "~/localchat/sources";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import type { LibraryFolder } from "./useLibraryFolders";

export function sidebarLibraryFolderRowId(folderId: string) {
  return `folder:lc:${folderId}`;
}

/** A small muted section label such as "Pinned", "Projects" or "Chats". */
export function SidebarSectionLabel(props: { label: string; action?: ReactNode }) {
  return (
    <li
      data-thread-selection-safe
      className="mt-3 flex h-7 list-none items-center justify-between px-2.5 first:mt-0"
    >
      <span className="text-xs font-medium text-muted-foreground">{props.label}</span>
      {props.action}
    </li>
  );
}

function InlineNameInput(props: {
  initial?: string;
  placeholder: string;
  ariaLabel: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  className?: string;
}) {
  const [value, setValue] = useState(props.initial ?? "");
  const finish = (commit: boolean) => {
    const trimmed = value.trim();
    if (commit && trimmed.length > 0 && trimmed !== props.initial) props.onCommit(trimmed);
    else props.onCancel();
  };
  return (
    <input
      autoFocus
      value={value}
      maxLength={100}
      placeholder={props.placeholder}
      aria-label={props.ariaLabel}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          setValue(props.initial ?? "");
          props.onCancel();
        }
      }}
      style={{ fontSize: 13.5 }}
      className={cn(
        "h-7 min-w-0 flex-1 rounded-md bg-background px-2 text-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground",
        props.className,
      )}
    />
  );
}

/** The "Projects" label with its new-project button; an inline field appears under it. */
export const SidebarProjectsHeader = memo(function SidebarProjectsHeader(props: {
  onCreate: (title: string) => void;
}) {
  const gt = useGT();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <SidebarSectionLabel
        label={gt({ context: "sidebar section" })`Projects`}
        action={
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`New project`}
                onClick={() => setCreating(true)}
                className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
            label={gt`New project`}
            side="bottom"
          >
            <PlusIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        }
      />
      {creating ? (
        <li data-thread-selection-safe className="flex list-none items-center px-1.5 py-0.5">
          <InlineNameInput
            placeholder={gt`Project name`}
            ariaLabel={gt`Project name`}
            onCommit={(title) => {
              setCreating(false);
              props.onCreate(title);
            }}
            onCancel={() => setCreating(false)}
          />
        </li>
      ) : null}
    </>
  );
});

/** A collapsible project row. Its chats follow as sibling rows naming it as their parent. */
export const SidebarLibraryFolderHeader = memo(function SidebarLibraryFolderHeader(props: {
  folder: LibraryFolder;
  level: number;
  expanded: boolean;
  onToggle: (folderId: string) => void;
  onRename: (folder: LibraryFolder, title: string) => void;
  onDelete: (folder: LibraryFolder) => void;
}) {
  const gt = useGT();
  const { folder, expanded } = props;
  const [renaming, setRenaming] = useState(false);
  const { meta } = useProjectMeta(folder.id);
  const rowId = sidebarLibraryFolderRowId(folder.id);
  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative list-none"
      style={{ paddingInlineStart: props.level * 12 }}
    >
      {renaming ? (
        <div className="flex px-1.5 py-0.5">
          <InlineNameInput
            initial={folder.title}
            placeholder={gt`Project name`}
            ariaLabel={gt`Project name`}
            onCommit={(title) => {
              setRenaming(false);
              props.onRename(folder, title);
            }}
            onCancel={() => setRenaming(false)}
          />
        </div>
      ) : (
        <>
          <div className="flex h-8 items-center rounded-lg hover:bg-sidebar-row-hover">
            <Link
              to="/project/$folderId"
              params={{ folderId: folder.id }}
              data-sidebar-row={rowId}
              style={{ fontSize: 13.5 }}
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg ps-2.5 text-left text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ProjectIconBadge icon={meta.icon} color={meta.color} size="sm" />
              <span className="min-w-0 flex-1 truncate">{folder.title}</span>
            </Link>
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={expanded ? gt`Hide chats` : gt`Show chats`}
              onClick={() => props.onToggle(folder.id)}
              className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ChevronRightIcon
                aria-hidden
                className={cn("size-3 transition-transform", expanded && "rotate-90")}
              />
            </button>
          </div>
          <span className="absolute inset-y-0 right-7 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Project options`}
                    className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                <EllipsisIcon aria-hidden className="size-4" />
              </MenuTrigger>
              <MenuPopup align="start">
                <MenuItem onClick={() => setRenaming(true)}>
                  <MenuItemLabel>{gt`Rename project`}</MenuItemLabel>
                </MenuItem>
                <MenuItem variant="destructive" onClick={() => props.onDelete(folder)}>
                  <MenuItemLabel>{gt`Delete project (keeps chats)`}</MenuItemLabel>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </span>
        </>
      )}
    </li>
  );
});
