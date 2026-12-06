import { describe, expect, it } from "vite-plus/test";

import {
  clampTtsRate,
  cleanMarkdownForSpeech,
  DEFAULT_TTS_RATE,
  MAX_TTS_RATE,
  MIN_TTS_RATE,
  splitIntoSpeechChunks,
} from "./tts";

describe("cleanMarkdownForSpeech", () => {
  it("replaces fenced code blocks with 'code snippet' while preserving surrounding prose", () => {
    const md = [
      "Here is how to greet someone:",
      "```ts",
      "export function greet(name: string) {",
      "  return `Hello, ${name}`;",
      "}",
      "```",
      "That returns a string.",
    ].join("\n");

    expect(cleanMarkdownForSpeech(md)).toBe(
      "Here is how to greet someone:\ncode snippet\nThat returns a string.",
    );
  });

  it("handles tilde fences and unclosed streaming fences cleanly", () => {
    const tilde = "Intro\n~~~python\nprint('hi')\n~~~\nOutro";
    expect(cleanMarkdownForSpeech(tilde)).toBe("Intro\ncode snippet\nOutro");

    const streaming = "Working on it:\n```js\nconst a = 1;\nconst b = 2;";
    expect(cleanMarkdownForSpeech(streaming)).toBe("Working on it:\ncode snippet");
  });

  it("strips inline backticks, converts links and images, and removes citation chips", () => {
    const md =
      "Check the [LocalChat docs](https://example.com/docs) for `useReadAloud` details [S1 p.2] and benchmarks [1] [2, 3]. ![Diagram](https://example.com/a.png)";
    expect(cleanMarkdownForSpeech(md)).toBe(
      "Check the LocalChat docs for useReadAloud details and benchmarks. Diagram",
    );
  });

  it("removes headings, blockquotes, bullets, task checkboxes, emphasis, and horizontal rules while preserving snake_case", () => {
    const md = [
      "# Main Heading",
      "## Sub-Heading ##",
      "",
      "> A **bold** and *italic* quote with ~~old~~ text and `snake_case_name` plus raw_snake_id.",
      "",
      "---",
      "",
      "- [x] Finished _item_ one",
      "- ***Important*** bullet two",
    ].join("\n");

    expect(cleanMarkdownForSpeech(md)).toBe(
      [
        "Main Heading",
        "Sub-Heading",
        "A bold and italic quote with old text and snake_case_name plus raw_snake_id.",
        "Finished item one",
        "Important bullet two",
      ].join("\n"),
    );
  });

  it("converts markdown tables into natural comma-separated lines and drops separator rows", () => {
    const md = [
      "| Feature | Status | Notes |",
      "| --- | :---: | ---: |",
      "| Voice | **Ready** | Local STT [S2 p.4] |",
      "| Canvas | Beta | Inline diff |",
    ].join("\n");

    expect(cleanMarkdownForSpeech(md)).toBe(
      ["Feature, Status, Notes", "Voice, Ready, Local STT", "Canvas, Beta, Inline diff"].join("\n"),
    );
  });

  it("collapses extra whitespace and returns empty string for blank input", () => {
    expect(cleanMarkdownForSpeech("   \n\n\t  ")).toBe("");
    expect(cleanMarkdownForSpeech("Hello    world   [1] .")).toBe("Hello world.");
  });
});

describe("splitIntoSpeechChunks", () => {
  it("splits text on sentence boundaries and newlines", () => {
    const text = "First sentence. Second sentence! Is there a third?\nNew paragraph here.";
    expect(splitIntoSpeechChunks(text)).toEqual([
      "First sentence.",
      "Second sentence!",
      "Is there a third?",
      "New paragraph here.",
    ]);
  });

  it("returns empty array for empty or whitespace input", () => {
    expect(splitIntoSpeechChunks("")).toEqual([]);
    expect(splitIntoSpeechChunks("   \n\t  ")).toEqual([]);
  });

  it("splits long sentences at clause or word boundaries within maxLen", () => {
    const longSentence =
      "When running local voice mode, the microphone stream captures audio through the Web Audio analyser, detects a natural pause after speaking, and sends the transcript cleanly without waiting forever.";
    const chunks = splitIntoSpeechChunks(longSentence, 70);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(70);
      expect(chunk.length).toBeGreaterThan(0);
    }
    expect(chunks.join(" ")).toBe(longSentence);
  });

  it("falls back to character slicing when a single token exceeds maxLen", () => {
    const token = "a".repeat(125);
    const chunks = splitIntoSpeechChunks(token, 50);
    expect(chunks).toEqual(["a".repeat(50), "a".repeat(50), "a".repeat(25)]);
  });
});

describe("clampTtsRate", () => {
  it("clamps rates into supported bounds and handles non-finite numbers", () => {
    expect(clampTtsRate(0.1)).toBe(MIN_TTS_RATE);
    expect(clampTtsRate(5.5)).toBe(MAX_TTS_RATE);
    expect(clampTtsRate(1.25)).toBe(1.25);
    expect(clampTtsRate(Number.NaN)).toBe(DEFAULT_TTS_RATE);
  });
});
