import { useState } from "react";
import { T, useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";

import { useVisibleThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { errorMessage, libraryRequest } from "./localChatLibraryApi";

interface Transcript {
  title: string;
  messages: {
    role: string;
    text: string;
    instance: string | null;
    model: string | null;
  }[];
}

function transcriptToMarkdown(record: Transcript, assistantLabel: string, userLabel: string) {
  return (
    "# " +
    record.title +
    "\n\n" +
    record.messages
      .map(
        (message) =>
          "## " +
          (message.role === "assistant"
            ? [message.instance, message.model].filter(Boolean).join(" · ") || assistantLabel
            : userLabel) +
          "\n\n" +
          message.text,
      )
      .join("\n\n")
  );
}

function downloadMarkdown(fileName: string, markdown: string) {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function DataControlsSettingsPanel() {
  const gt = useGT();
  const navigate = useNavigate();
  const chats = useVisibleThreadShells();
  const [chatId, setChatId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function exportChat() {
    const chat = chats.find((candidate) => candidate.id === chatId);
    if (!chat) return;
    setError("");
    setBusy(true);
    try {
      const record = await libraryRequest<Transcript>(
        { action: "transcript", id: chat.id },
        "Chat unavailable. Save temporary chats before exporting.",
      );
      const name = chat.title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "chat";
      downloadMarkdown(`${name}.md`, transcriptToMarkdown(record, gt`Assistant`, gt`You`));
    } catch (e) {
      setError(errorMessage(e, gt`Could not export this chat.`));
    }
    setBusy(false);
  }

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Chats`}>
        <SettingsRow
          title={gt`Archived chats`}
          description={gt`Restore or permanently delete chats you archived.`}
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/archived" })}
            >
              <T>Manage</T>
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection
        title={gt`Export`}
        description={gt`Download a chat as a Markdown file, including which model wrote each reply.`}
      >
        <div className="flex flex-wrap items-center gap-2 p-4">
          <select
            aria-label={gt`Chat to export`}
            className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/24"
            value={chatId}
            onChange={(event) => setChatId(event.currentTarget.value)}
          >
            <option value="">{gt`Choose a chat`}</option>
            {chats.map((chat) => (
              <option key={chat.id} value={chat.id}>
                {chat.title}
              </option>
            ))}
          </select>
          <Button size="sm" disabled={!chatId || busy} onClick={() => void exportChat()}>
            <T>Export as Markdown</T>
          </Button>
        </div>
        {error ? (
          <p role="alert" className="px-4 pb-4 text-sm text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
