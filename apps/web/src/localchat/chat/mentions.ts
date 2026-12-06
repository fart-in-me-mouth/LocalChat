import { useEffect, useState } from "react";

import { lcFetch } from "../api";
import { usePlugins } from "../plugins";
import { listArtifacts } from "../space";
import { COMPOSER_MODES, PLUGIN_MENTIONS } from "./stores";

export interface MentionItem {
  readonly id: string;
  readonly type: "mention";
  readonly mention: "mode" | "plugin" | "source" | "artifact";
  /** What selecting it writes into the message; the server reads these tags by name. */
  readonly text: string;
  readonly label: string;
  readonly description: string;
}

interface Mentionable {
  readonly sources: ReadonlyArray<string>;
  readonly artifacts: ReadonlyArray<string>;
}

const NOTHING: Mentionable = { sources: [], artifacts: [] };

async function loadMentionable(threadId: string | null): Promise<Mentionable> {
  const sources = async () => {
    if (threadId === null) return [];
    const response = await lcFetch(
      `/api/localchat/sources/refs?threadId=${encodeURIComponent(threadId)}`,
    );
    if (!response.ok) return [];
    const body = (await response.json()) as { files: ReadonlyArray<{ fileName: string }> };
    return body.files.map((file) => file.fileName);
  };
  const artifacts = async () =>
    (await listArtifacts({ limit: 30 })).map((artifact) => artifact.title);
  const [sourceNames, artifactTitles] = await Promise.all([
    sources().catch(() => []),
    artifacts().catch(() => []),
  ]);
  return { sources: sourceNames, artifacts: artifactTitles };
}

/** `@` suggestions LocalChat adds: its modes, this chat's sources, and saved artifacts. */
export function useMentionItems(
  threadId: string | null,
  query: string | null,
  labels: {
    readonly mode: string;
    readonly source: string;
    readonly artifact: string;
    /** What a plugin tag says beside its name, by the plugin's state. */
    readonly pluginReady: string;
    readonly pluginSetup: string;
    readonly pluginOff: string;
  },
): ReadonlyArray<MentionItem> {
  const { plugins } = usePlugins();
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly value: Mentionable }>({
    key: "",
    value: NOTHING,
  });
  const open = query !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the mentionable sources and artifacts from the local server when the @ menu opens.
  useEffect(() => {
    if (!open) return;
    let current = true;
    void loadMentionable(threadId).then((value) => {
      if (current) setLoaded({ key: threadId ?? "", value });
    });
    return () => {
      current = false;
    };
  }, [open, threadId]);
  if (query === null) return [];
  const { sources, artifacts } = loaded.key === (threadId ?? "") ? loaded.value : NOTHING;
  const needle = query.trim().toLowerCase();
  const item = (
    mention: Exclude<MentionItem["mention"], "plugin">,
    prefix: string,
    name: string,
  ): MentionItem => ({
    id: `mention:${mention}:${name}`,
    type: "mention",
    mention,
    text: `@${prefix}${name}`,
    label: name,
    description: labels[mention],
  });
  const pluginTags = new Set<string>(PLUGIN_MENTIONS.map((entry) => entry.tag));
  return [
    // "Create image" is offered once, as the plugin tag that reports whether it is set up.
    ...COMPOSER_MODES.filter((mode) => !pluginTags.has(mode)).map((mode) => item("mode", "", mode)),
    ...PLUGIN_MENTIONS.map((entry): MentionItem => {
      const plugin = plugins.find((candidate) => candidate.id === entry.plugin);
      return {
        id: `mention:plugin:${entry.tag}`,
        type: "mention",
        mention: "plugin",
        text: `@${entry.tag}`,
        label: entry.tag,
        description:
          plugin?.status !== "ready"
            ? labels.pluginSetup
            : plugin.enabled
              ? labels.pluginReady
              : labels.pluginOff,
      };
    }),
    ...sources.map((name) => item("source", "Source:", name)),
    ...artifacts.map((title) => item("artifact", "Artifact:", title)),
  ].filter((entry) => needle.length === 0 || entry.label.toLowerCase().includes(needle));
}
