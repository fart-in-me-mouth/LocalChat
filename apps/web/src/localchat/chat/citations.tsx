import { useEffect } from "react";
import { create } from "zustand";

import { lcFetch } from "../api";
import { useLocalChatEvents } from "../events";
import { WebSourceCitationPill, WebSourcesDrawer } from "../plugins";
import { SourceCitationChip } from "../sources";
import { useWebSources } from "./stores";

interface SourceRef {
  readonly ref: string;
  readonly fileId: string;
  readonly fileName: string;
}

const useSourceRefs = create<{
  readonly byThread: Readonly<Record<string, ReadonlyArray<SourceRef>>>;
}>(() => ({ byThread: {} }));

async function loadSourceRefs(threadId: string) {
  try {
    const response = await lcFetch(
      `/api/localchat/sources/refs?threadId=${encodeURIComponent(threadId)}`,
    );
    if (!response.ok) return;
    const body = (await response.json()) as { files: ReadonlyArray<SourceRef> };
    useSourceRefs.setState((state) => ({
      byThread: { ...state.byThread, [threadId]: body.files },
    }));
  } catch {
    /* Citations stay plain chips until the server answers. */
  }
}

/** Keeps the `S#` numbering the server gave this chat's sources, so a chip can open its file. */
export function useSourceRefSync(threadId: string) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the chat's source numbering from the local server.
  useEffect(() => {
    void loadSourceRefs(threadId);
  }, [threadId]);
  useLocalChatEvents("sources", () => void loadSourceRefs(threadId));
}

const SOURCE_HREF = "#lc-source/";
const WEB_HREF = "#lc-web/";
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;
const SOURCE_CITATION = /\[(S\d+)(?:[,\s]+p\.?\s*(\d+)(?:\s*[-–]\s*\d+)?)?\](?!\()/g;
const WEB_CITATION = /\[(\d{1,2})\](?![(:])/g;

/** Turns `[S3 p.41]` (and `[1]`, when the chat has web results) into links the reply renders as chips. */
export function linkCitations(text: string, hasWebSources: boolean): string {
  if (!text.includes("[")) return text;
  return text
    .split(CODE)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      const sourced = part.replace(
        SOURCE_CITATION,
        (_match, ref: string, page: string | undefined) =>
          `[${ref}${page ? ` p.${page}` : ""}](${SOURCE_HREF}${ref}/${page ?? ""})`,
      );
      return hasWebSources
        ? sourced.replace(WEB_CITATION, (_match, n: string) => `[${n}](${WEB_HREF}${n})`)
        : sourced;
    })
    .join("");
}

export function useHasWebSources(threadId: string | undefined): boolean {
  return useWebSources((state) =>
    threadId === undefined ? false : (state.byThread[threadId]?.results.length ?? 0) > 0,
  );
}

export const isLocalChatCitationHref = (href: string) =>
  href.startsWith(SOURCE_HREF) || href.startsWith(WEB_HREF);

/** The chip for a link `linkCitations` wrote. */
export function LocalChatCitation(props: {
  readonly href: string;
  readonly threadId?: string | undefined;
}) {
  const refs = useSourceRefs((state) =>
    props.threadId === undefined ? undefined : state.byThread[props.threadId],
  );
  const web = useWebSources((state) =>
    props.threadId === undefined ? undefined : state.byThread[props.threadId],
  );
  if (props.href.startsWith(WEB_HREF)) {
    const index = Number(props.href.slice(WEB_HREF.length));
    const result = web?.results.find((entry) => entry.index === index);
    return (
      <WebSourceCitationPill
        index={index}
        title={result?.title}
        url={result?.url}
        domain={result?.domain}
      />
    );
  }
  const [ref = "", page = ""] = props.href.slice(SOURCE_HREF.length).split("/");
  const file = refs?.find((entry) => entry.ref === ref);
  return (
    <SourceCitationChip
      refTag={ref}
      page={page ? Number(page) : null}
      {...(file ? { fileId: file.fileId, fileName: file.fileName } : {})}
    />
  );
}

/** The "Sources" drawer under the latest answer, for the web results that grounded it. */
export function ThreadWebSources(props: { readonly threadId: string }) {
  const web = useWebSources((state) => state.byThread[props.threadId]);
  return web ? (
    <WebSourcesDrawer
      sources={web.results}
      query={web.query}
      provider={web.provider}
      warning={web.warning}
      className="mt-2"
    />
  ) : null;
}
