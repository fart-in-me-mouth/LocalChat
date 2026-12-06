import { useEffect, useEffectEvent, useState } from "react";
import { T, useGT } from "gt-react";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { ResponseStylePicker } from "~/localchat/polish";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  errorMessage,
  libraryRequest,
  type LibraryAction,
  type LibrarySnapshot,
} from "./localChatLibraryApi";

const MAX_TEXT_LENGTH = 12000;

export function PersonalizationSettingsPanel() {
  const gt = useGT();
  const [data, setData] = useState<LibrarySnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [instructionsSaved, setInstructionsSaved] = useState(false);
  const [newMemory, setNewMemory] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editingText, setEditingText] = useState("");

  const reportLoadFailure = useEffectEvent((e: unknown) => {
    setError(errorMessage(e, gt`Memory is unavailable right now.`));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the memory snapshot from the local server once when the page opens.
  useEffect(() => {
    let cancelled = false;
    libraryRequest({ action: "list" })
      .then((snapshot) => {
        if (cancelled) return;
        setData(snapshot);
        setInstructions(snapshot.settings.instructions);
      })
      .catch((e: unknown) => {
        if (!cancelled) reportLoadFailure(e);
      });
    return () => {
      cancelled = true;
    };
    // The snapshot is loaded once; later changes come back from each action.
  }, []);

  async function act(action: LibraryAction): Promise<LibrarySnapshot | null> {
    setError("");
    setBusy(true);
    try {
      const next = await libraryRequest(action);
      setData(next);
      setBusy(false);
      return next;
    } catch (e) {
      setError(errorMessage(e, gt`Memory is unavailable right now.`));
      setBusy(false);
      return null;
    }
  }

  const memories = data?.entries.filter((entry) => entry.scope === "") ?? [];
  const instructionsDirty = data !== null && instructions !== data.settings.instructions;

  async function forgetAll() {
    if (
      !window.confirm(
        gt`Forget all ${{ count: memories.length }} saved memories? This cannot be undone.`,
      )
    )
      return;
    setError("");
    setBusy(true);
    try {
      let next: LibrarySnapshot | null = null;
      for (const entry of memories) next = await libraryRequest({ action: "remove", id: entry.id });
      if (next) setData(next);
    } catch (e) {
      setError(errorMessage(e, gt`Memory is unavailable right now.`));
    }
    setBusy(false);
  }

  return (
    <SettingsPageContainer>
      {error ? (
        <p role="alert" className="px-3 text-sm text-destructive-foreground sm:px-4">
          {error}
        </p>
      ) : null}

      <SettingsSection
        title={gt`Custom instructions`}
        description={gt`Tell every model how you want it to respond. These apply to all chats and stay in this app, not in your AI accounts.`}
      >
        <div className="flex flex-col gap-3 p-4">
          <Textarea
            aria-label={gt`Custom instructions`}
            rows={5}
            maxLength={MAX_TEXT_LENGTH}
            disabled={data === null || busy}
            placeholder={gt`For example: keep answers short and use plain language.`}
            value={instructions}
            onChange={(event) => {
              setInstructions(event.currentTarget.value);
              setInstructionsSaved(false);
            }}
          />
          <div className="flex items-center justify-end gap-3">
            {instructionsSaved && !instructionsDirty ? (
              <span role="status" className="text-xs text-muted-foreground">
                <T>Saved</T>
              </span>
            ) : null}
            <Button
              size="sm"
              disabled={busy || !instructionsDirty}
              onClick={() =>
                void act({ action: "preferences", mode: "instructions", text: instructions }).then(
                  (next) => {
                    if (next) setInstructionsSaved(true);
                  },
                )
              }
            >
              <T>Save instructions</T>
            </Button>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        title={gt`Response style`}
        description={gt`How replies are written in every chat. You can also switch styles from the composer.`}
      >
        <div className="p-4">
          <ResponseStylePicker variant="settings" />
        </div>
      </SettingsSection>

      <SettingsSection
        title={gt`Memory`}
        description={gt`Let chats draw on what you have told Local Chat before.`}
      >
        <SettingsRow
          title={gt`Reference saved memories`}
          description={gt`Include the memories you saved when answering.`}
          control={
            <Switch
              aria-label={gt`Reference saved memories`}
              checked={!!data?.settings.saved}
              disabled={data === null || busy}
              onCheckedChange={(checked) =>
                void act({ action: "preferences", mode: "saved", flag: checked })
              }
            />
          }
        />
        <SettingsRow
          title={gt`Reference chat history`}
          description={gt`Let a chat look at relevant parts of your past chats.`}
          control={
            <Switch
              aria-label={gt`Reference chat history`}
              checked={!!data?.settings.history}
              disabled={data === null || busy}
              onCheckedChange={(checked) =>
                void act({ action: "preferences", mode: "history", flag: checked })
              }
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title={gt`Saved memories`}
        headerAction={
          memories.length > 0 ? (
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={busy}
              onClick={() => void forgetAll()}
            >
              <Trash2Icon />
              <T>Delete all</T>
            </Button>
          ) : null
        }
      >
        <div className="flex flex-col gap-2 p-4">
          <Textarea
            aria-label={gt`New memory`}
            rows={2}
            maxLength={MAX_TEXT_LENGTH}
            disabled={data === null || busy}
            placeholder={gt`Add something for Local Chat to remember`}
            value={newMemory}
            onChange={(event) => setNewMemory(event.currentTarget.value)}
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !newMemory.trim()}
              onClick={() =>
                void act({
                  action: "add",
                  id: "",
                  text: newMemory,
                  scope: "",
                  mode: "memory",
                }).then((next) => {
                  if (next) setNewMemory("");
                })
              }
            >
              <PlusIcon />
              <T>Add memory</T>
            </Button>
          </div>
        </div>
        {memories.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            {data === null ? gt`Loading…` : gt`Nothing saved yet.`}
          </p>
        ) : (
          memories.map((entry) =>
            editingId === entry.id ? (
              <div key={entry.id} className="flex flex-col gap-2 p-4">
                <Textarea
                  aria-label={gt`Edit memory`}
                  rows={3}
                  maxLength={MAX_TEXT_LENGTH}
                  value={editingText}
                  onChange={(event) => setEditingText(event.currentTarget.value)}
                />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditingId("")}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy || !editingText.trim()}
                    onClick={() =>
                      void act({
                        action: "edit",
                        id: entry.id,
                        text: editingText,
                        scope: "",
                        mode: "memory",
                      }).then((next) => {
                        if (next) setEditingId("");
                      })
                    }
                  >
                    <T>Save changes</T>
                  </Button>
                </div>
              </div>
            ) : (
              <div key={entry.id} className="flex items-start gap-3 px-4 py-3">
                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">
                  {entry.body}
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`Edit memory`}
                    disabled={busy}
                    onClick={() => {
                      setEditingId(entry.id);
                      setEditingText(entry.body);
                    }}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost-destructive"
                    aria-label={gt`Forget memory`}
                    disabled={busy}
                    onClick={() => void act({ action: "remove", id: entry.id })}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              </div>
            ),
          )
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
