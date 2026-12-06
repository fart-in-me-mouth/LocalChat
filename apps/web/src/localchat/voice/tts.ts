import { useEffect, useId, useSyncExternalStore } from "react";

const TTS_SETTINGS_STORAGE_KEY = "localchat:tts-settings";
export const MIN_TTS_RATE = 0.75;
export const MAX_TTS_RATE = 2.0;
export const DEFAULT_TTS_RATE = 1.0;

export interface TtsSettings {
  readonly voiceUri: string | null;
  readonly rate: number;
}

export interface ReadAloudController {
  readonly supported: boolean;
  readonly speakingId: string | null;
  readonly isSpeaking: boolean;
  readonly speak: (id: string, markdown: string, onComplete?: () => void) => void;
  readonly stop: () => void;
  readonly voices: ReadonlyArray<SpeechSynthesisVoice>;
  readonly voiceUri: string | null;
  readonly rate: number;
  readonly setVoiceUri: (voiceUri: string | null) => void;
  readonly setRate: (rate: number) => void;
}

export function clampTtsRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_TTS_RATE;
  const clamped = Math.min(MAX_TTS_RATE, Math.max(MIN_TTS_RATE, rate));
  return Math.round(clamped * 100) / 100;
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed) && /(?:^|\|)\s*:?-{2,}:?\s*(?=\||$)/.test(trimmed);
}

function cleanTableRow(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") && !trimmed.endsWith("|")) return line;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim())
    .filter((cell) => cell.length > 0);
  return cells.join(", ");
}

/**
 * Converts Markdown assistant replies into natural plain text suited for SpeechSynthesis.
 */
export function cleanMarkdownForSpeech(markdown: string): string {
  if (!markdown) return "";

  let text = markdown.replace(/\r\n?/g, "\n");

  // 1. Replace fenced code blocks (closed and unclosed streaming blocks) with a short spoken placeholder.
  text = text.replace(
    /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)/g,
    "$1code snippet",
  );
  text = text.replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*$/g, "$1code snippet");

  // 2. Replace markdown images ![alt](url) -> alt, and links [label](url) -> label.
  text = text.replace(/!\[([^\]]*)\]\([^)\n]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)\n]*\)/g, "$1");
  // Reference-style links [label][ref] -> label (excluding numeric/source citations handled below).
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");

  // 3. Remove footnote definitions and inline citation chips such as [S1 p.2], [S1], [1], [1, 2], [^1].
  text = text.replace(/^[ \t]*\[\^[^\]]+\]:.*$/gm, "");
  text = text.replace(
    /\[(?:\^[^\]]+|S\d+(?:\s*p\.?\s*\d+(?:\s*[-–—]\s*\d+)?)?(?:\s*,\s*S\d+(?:\s*p\.?\s*\d+(?:\s*[-–—]\s*\d+)?)?)*|\d+(?:\s*[-–—,]\s*\d+)*)\]/gi,
    "",
  );

  // 4. Strip inline code backticks while preserving the code text.
  text = text.replace(/(`+)([^`\n]+?)\1/g, "$2");

  // 5. Strip simple HTML tags without touching math comparisons like `a < b`.
  text = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g, " ");

  // 6. Process line-level markdown structures: tables, rules, headings, blockquotes, list bullets.
  const processedLines: string[] = [];
  for (const rawLine of text.split("\n")) {
    let line = rawLine;
    // Drop horizontal rules and table header separator lines.
    if (/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) continue;
    if (isMarkdownTableSeparator(line)) continue;

    // Convert pipe-delimited markdown table rows into comma-separated spoken phrases.
    if (/^\s*\|.+\|\s*$/.test(line)) {
      line = cleanTableRow(line);
    }

    // Strip blockquotes, headings, task checkboxes, and unordered list bullets.
    line = line.replace(/^[ \t]*(?:>[ \t]?)+/, "");
    line = line.replace(/^[ \t]*#{1,6}[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "");
    line = line.replace(/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/, "");
    line = line.replace(/^[ \t]*[-*+][ \t]+/, "");

    // Strip emphasis & strikethrough markers while keeping snake_case identifiers intact.
    line = line.replace(/(\*\*\*|___)(?!\s)([^\n]+?)(?<!\s)\1/g, "$2");
    line = line.replace(/(\*\*|__|~~)(?!\s)([^\n]+?)(?<!\s)\1/g, "$2");
    line = line.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, "$1");
    line = line.replace(/(?<![\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, "$1");

    // Unescape common markdown backslash escapes.
    line = line.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");

    // Collapse inline whitespace and remove stray space before punctuation left by stripped citations.
    line = line
      .replace(/[ \t]+/g, " ")
      .replace(/\s+([,.;!?])/g, "$1")
      .trim();

    if (line.length > 0) processedLines.push(line);
  }

  return processedLines.join("\n").trim();
}

function splitLongSegment(segment: string, maxLen: number): string[] {
  const chunks: string[] = [];
  let remaining = segment.trim();

  while (remaining.length > maxLen) {
    const windowSlice = remaining.slice(0, maxLen + 1);

    // Prefer splitting at a natural clause boundary within the second half of the window.
    let splitAt = -1;
    const minBreak = Math.floor(maxLen * 0.4);
    const clauseSeparators = [", ", "; ", ": ", ` ${String.fromCharCode(0x2014)} `, " - "];
    for (const separator of clauseSeparators) {
      const idx = windowSlice.lastIndexOf(separator);
      if (idx >= minBreak) {
        splitAt = Math.max(splitAt, idx + separator.trimEnd().length);
      }
    }

    // Fall back to the last word boundary within maxLen.
    if (splitAt === -1) {
      const spaceIdx = windowSlice.lastIndexOf(" ");
      if (spaceIdx > 0) {
        splitAt = spaceIdx;
      }
    }

    // Hard character fallback when a single unbroken token exceeds maxLen.
    if (splitAt <= 0 || splitAt > maxLen) {
      splitAt = maxLen;
    }

    const head = remaining.slice(0, splitAt).trim();
    if (head.length > 0) chunks.push(head);
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

/**
 * Splits plain text into short speech-ready chunks on newlines and sentence boundaries,
 * enabling immediate first-sentence playback and clean barge-in cancellation.
 */
export function splitIntoSpeechChunks(text: string, maxLen = 220): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const limit = Math.max(1, Math.floor(Number.isFinite(maxLen) ? maxLen : 220));

  const chunks: string[] = [];
  const paragraphs = trimmed.split(/\r?\n+/);

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.replace(/[ \t]+/g, " ").trim();
    if (!paragraph) continue;

    // Split on sentence-ending punctuation followed by whitespace.
    const sentences = paragraph
      .split(/(?<=[.!?…]["')\]”’]?)\s+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    for (const sentence of sentences) {
      if (sentence.length <= limit) {
        chunks.push(sentence);
      } else {
        chunks.push(...splitLongSegment(sentence, limit));
      }
    }
  }

  return chunks;
}

function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof window.SpeechSynthesisUtterance !== "undefined"
  );
}

function readStoredSettings(): TtsSettings {
  if (typeof window === "undefined") {
    return { voiceUri: null, rate: DEFAULT_TTS_RATE };
  }
  try {
    const raw = window.localStorage.getItem(TTS_SETTINGS_STORAGE_KEY);
    if (!raw) return { voiceUri: null, rate: DEFAULT_TTS_RATE };
    const parsed = JSON.parse(raw) as { voiceUri?: unknown; rate?: unknown } | null;
    const voiceUri =
      typeof parsed?.voiceUri === "string" && parsed.voiceUri.length > 0 ? parsed.voiceUri : null;
    const rate = typeof parsed?.rate === "number" ? clampTtsRate(parsed.rate) : DEFAULT_TTS_RATE;
    return { voiceUri, rate };
  } catch {
    return { voiceUri: null, rate: DEFAULT_TTS_RATE };
  }
}

function writeStoredSettings(settings: TtsSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TTS_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

interface TtsEngineSnapshot {
  readonly supported: boolean;
  readonly speakingId: string | null;
  readonly voices: ReadonlyArray<SpeechSynthesisVoice>;
  readonly settings: TtsSettings;
}

class SharedTtsEngine {
  private snapshot: TtsEngineSnapshot;
  private readonly listeners = new Set<() => void>();
  private token = 0;
  private activeOwner: string | null = null;
  private voicesBound = false;

  constructor() {
    const supported = isSpeechSynthesisSupported();
    this.snapshot = {
      supported,
      speakingId: null,
      voices: supported ? this.readVoicesSafe() : [],
      settings: readStoredSettings(),
    };
    this.bindVoicesListener();
  }

  private readVoicesSafe(): ReadonlyArray<SpeechSynthesisVoice> {
    if (!isSpeechSynthesisSupported()) return [];
    try {
      return window.speechSynthesis.getVoices();
    } catch {
      return [];
    }
  }

  private bindVoicesListener(): void {
    if (this.voicesBound || !isSpeechSynthesisSupported()) return;
    this.voicesBound = true;
    const handleVoicesChanged = () => {
      const voices = this.readVoicesSafe();
      this.publish({ ...this.snapshot, voices });
    };
    try {
      window.speechSynthesis.addEventListener("voiceschanged", handleVoicesChanged);
    } catch {
      // Fallback for older implementations exposing only onvoiceschanged.
      window.speechSynthesis.onvoiceschanged = handleVoicesChanged;
    }
  }

  private publish(next: TtsEngineSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.snapshot.supported && this.snapshot.voices.length === 0) {
      const voices = this.readVoicesSafe();
      if (voices.length > 0) {
        this.snapshot = { ...this.snapshot, voices };
      }
    }
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): TtsEngineSnapshot => this.snapshot;

  setVoiceUri(voiceUri: string | null): void {
    const normalized = voiceUri && voiceUri.length > 0 ? voiceUri : null;
    if (this.snapshot.settings.voiceUri === normalized) return;
    const settings: TtsSettings = { ...this.snapshot.settings, voiceUri: normalized };
    writeStoredSettings(settings);
    this.publish({ ...this.snapshot, settings });
  }

  setRate(rate: number): void {
    const clamped = clampTtsRate(rate);
    if (this.snapshot.settings.rate === clamped) return;
    const settings: TtsSettings = { ...this.snapshot.settings, rate: clamped };
    writeStoredSettings(settings);
    this.publish({ ...this.snapshot, settings });
  }

  stop(ownerFilter?: string): void {
    if (ownerFilter !== undefined && this.activeOwner !== ownerFilter) return;
    this.token += 1;
    this.activeOwner = null;
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore platform SpeechSynthesis cancel failures.
      }
    }
    if (this.snapshot.speakingId !== null) {
      this.publish({ ...this.snapshot, speakingId: null });
    }
  }

  speak(ownerId: string, id: string, markdown: string, onComplete?: () => void): void {
    this.stop();
    if (!isSpeechSynthesisSupported()) {
      onComplete?.();
      return;
    }

    const cleaned = cleanMarkdownForSpeech(markdown);
    const chunks = splitIntoSpeechChunks(cleaned);
    if (chunks.length === 0) {
      onComplete?.();
      return;
    }

    const runToken = ++this.token;
    this.activeOwner = ownerId;
    this.publish({ ...this.snapshot, speakingId: id });

    const speakChunkAt = (index: number) => {
      if (this.token !== runToken) return;
      const chunk = chunks[index];
      if (!chunk) {
        this.activeOwner = null;
        this.publish({ ...this.snapshot, speakingId: null });
        onComplete?.();
        return;
      }

      try {
        const utterance = new window.SpeechSynthesisUtterance(chunk);
        const { voiceUri, rate } = this.snapshot.settings;
        utterance.rate = clampTtsRate(rate);
        if (voiceUri) {
          const voice =
            this.snapshot.voices.find((candidate) => candidate.voiceURI === voiceUri) ??
            this.readVoicesSafe().find((candidate) => candidate.voiceURI === voiceUri);
          if (voice) utterance.voice = voice;
        }
        utterance.onend = () => {
          if (this.token !== runToken) return;
          speakChunkAt(index + 1);
        };
        utterance.onerror = (event) => {
          if (this.token !== runToken) return;
          if (event.error === "canceled" || event.error === "interrupted") return;
          this.activeOwner = null;
          this.publish({ ...this.snapshot, speakingId: null });
          onComplete?.();
        };
        window.speechSynthesis.speak(utterance);
      } catch {
        if (this.token !== runToken) return;
        this.activeOwner = null;
        this.publish({ ...this.snapshot, speakingId: null });
        onComplete?.();
      }
    };

    speakChunkAt(0);
  }
}

let sharedEngine: SharedTtsEngine | null = null;
function getSharedTtsEngine(): SharedTtsEngine {
  if (sharedEngine === null) {
    sharedEngine = new SharedTtsEngine();
  }
  return sharedEngine;
}

/**
 * React hook wrapping `window.speechSynthesis` with persisted voice/rate settings,
 * chunked sentence playback, and automatic cancellation on stop, unmount, or new speech.
 */
export function useReadAloud(): ReadAloudController {
  const ownerId = useId();
  const engine = getSharedTtsEngine();
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancels any active speech started by this hook when its component unmounts.
  useEffect(() => {
    return () => {
      engine.stop(ownerId);
    };
  }, [engine, ownerId]);

  const speak = (id: string, markdown: string, onComplete?: () => void) => {
    engine.speak(ownerId, id, markdown, onComplete);
  };

  const stop = () => {
    engine.stop();
  };

  const setVoiceUri = (voiceUri: string | null) => {
    engine.setVoiceUri(voiceUri);
  };

  const setRate = (rate: number) => {
    engine.setRate(rate);
  };

  return {
    supported: snapshot.supported,
    speakingId: snapshot.speakingId,
    isSpeaking: snapshot.speakingId !== null,
    speak,
    stop,
    voices: snapshot.voices,
    voiceUri: snapshot.settings.voiceUri,
    rate: snapshot.settings.rate,
    setVoiceUri,
    setRate,
  };
}
