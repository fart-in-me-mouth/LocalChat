import { describe, expect, it } from "vite-plus/test";

import {
  findLatestArtifactFence,
  inferArtifactKind,
  isPreviewableLanguage,
  parseArtifactFences,
  parseFenceHeader,
} from "./artifactFence";

describe("artifactFence", () => {
  it("maps languages and explicit kinds accurately", () => {
    expect(inferArtifactKind("html")).toBe("site");
    expect(inferArtifactKind("html", "game")).toBe("game");
    expect(inferArtifactKind("svg")).toBe("image");
    expect(inferArtifactKind("mermaid")).toBe("diagram");
    expect(inferArtifactKind("csv")).toBe("sheet");
    expect(inferArtifactKind("tsv")).toBe("sheet");
    expect(inferArtifactKind("md")).toBe("page");
    expect(inferArtifactKind("markdown")).toBe("page");
    expect(inferArtifactKind("slides")).toBe("slides");
    expect(inferArtifactKind("typescript")).toBe("code");
    expect(inferArtifactKind("python", "invalid-kind")).toBe("code");

    expect(isPreviewableLanguage("html")).toBe(true);
    expect(isPreviewableLanguage("svg")).toBe(true);
    expect(isPreviewableLanguage("mermaid")).toBe(true);
    expect(isPreviewableLanguage("typescript")).toBe(false);
  });

  it("parses closed explicit artifact fences with quoted attributes", () => {
    const markdown = [
      "Here is a playable game:",
      '```html artifact title="Space Invaders" kind="game" id="invaders"',
      "<!doctype html>",
      "<html><body><canvas></canvas></body></html>",
      "```",
      "Done!",
    ].join("\n");

    const fences = parseArtifactFences(markdown);
    expect(fences).toHaveLength(1);
    expect(fences[0]).toMatchObject({
      id: "invaders",
      kind: "game",
      title: "Space Invaders",
      language: "html",
      explicitArtifact: true,
      streaming: false,
      previewable: true,
      startLine: 1,
      endLine: 4,
    });
    expect(fences[0]?.content).toContain("<canvas></canvas>");
  });

  it("parses streaming unclosed artifact fences", () => {
    const markdown = [
      '```slides artifact title="Q4 Roadmap"',
      "# Q4 Roadmap",
      "---",
      "## Milestones",
    ].join("\n");

    const fences = parseArtifactFences(markdown);
    expect(fences).toHaveLength(1);
    expect(fences[0]).toMatchObject({
      kind: "slides",
      title: "Q4 Roadmap",
      language: "slides",
      explicitArtifact: true,
      streaming: true,
      previewable: true,
    });
    expect(fences[0]?.content).toBe("# Q4 Roadmap\n---\n## Milestones");
  });

  it("recognizes plain previewable html, svg, and mermaid fences while skipping non-previewable plain code", () => {
    const markdown = [
      "```ts",
      "const ignored = true;",
      "```",
      "",
      "```svg",
      '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
      "```",
      "",
      "```mermaid",
      "flowchart TD",
      "  A --> B",
      "```",
      "",
      "```html",
      "<h1>Live Card</h1>",
    ].join("\n");

    const fences = parseArtifactFences(markdown);
    expect(fences).toHaveLength(3);
    expect(fences[0]).toMatchObject({
      kind: "image",
      language: "svg",
      explicitArtifact: false,
      streaming: false,
    });
    expect(fences[1]).toMatchObject({
      kind: "diagram",
      language: "mermaid",
      explicitArtifact: false,
      streaming: false,
    });
    expect(fences[2]).toMatchObject({
      kind: "site",
      language: "html",
      explicitArtifact: false,
      streaming: true,
    });

    const explicitOnly = parseArtifactFences(markdown, { includePlainPreviewable: false });
    expect(explicitOnly).toHaveLength(0);
    expect(findLatestArtifactFence(markdown)?.language).toBe("html");
  });

  it("supports single quotes, unquoted attrs, and attribute-first info strings", () => {
    const header = parseFenceHeader("artifact title='Daily Notes' kind=page md id=notes-1");
    expect(header).toMatchObject({
      language: "md",
      isArtifact: true,
      kind: "page",
      title: "Daily Notes",
      id: "notes-1",
    });
  });
});
