import { describe, expect, it } from "vite-plus/test";

import { applySelectionReplacement, computeLineDiff } from "./CanvasSelectionEdit";

describe("computeLineDiff", () => {
  it("reports unchanged lines with hasChanges=false when inputs match", () => {
    const text = "alpha\nbeta\ngamma";
    const result = computeLineDiff(text, text);

    expect(result.hasChanges).toBe(false);
    expect(result.addedCount).toBe(0);
    expect(result.removedCount).toBe(0);
    expect(result.unchangedCount).toBe(3);
    expect(result.lines).toEqual([
      { kind: "unchanged", text: "alpha", originalLine: 1, updatedLine: 1 },
      { kind: "unchanged", text: "beta", originalLine: 2, updatedLine: 2 },
      { kind: "unchanged", text: "gamma", originalLine: 3, updatedLine: 3 },
    ]);
  });

  it("computes multi-line additions, deletions, and replacements accurately", () => {
    const original = ["line 1", "line 2", "line 3", "line 4"].join("\n");
    const updated = ["line 1", "line 2 edited", "line 2.5 inserted", "line 4"].join("\n");

    const result = computeLineDiff(original, updated);

    expect(result.hasChanges).toBe(true);
    expect(result.unchangedCount).toBe(2);
    expect(result.removedCount).toBe(2);
    expect(result.addedCount).toBe(2);
    expect(result.lines).toEqual([
      { kind: "unchanged", text: "line 1", originalLine: 1, updatedLine: 1 },
      { kind: "removed", text: "line 2", originalLine: 2, updatedLine: null },
      { kind: "removed", text: "line 3", originalLine: 3, updatedLine: null },
      { kind: "added", text: "line 2 edited", originalLine: null, updatedLine: 2 },
      { kind: "added", text: "line 2.5 inserted", originalLine: null, updatedLine: 3 },
      { kind: "unchanged", text: "line 4", originalLine: 4, updatedLine: 4 },
    ]);
  });

  it("handles empty original or empty updated inputs and CRLF normalization", () => {
    const addedAll = computeLineDiff("", "first\r\nsecond");
    expect(addedAll.hasChanges).toBe(true);
    expect(addedAll.addedCount).toBe(2);
    expect(addedAll.removedCount).toBe(0);
    expect(addedAll.lines.map((l) => [l.kind, l.text, l.updatedLine])).toEqual([
      ["added", "first", 1],
      ["added", "second", 2],
    ]);

    const removedAll = computeLineDiff("one\ntwo", "");
    expect(removedAll.hasChanges).toBe(true);
    expect(removedAll.removedCount).toBe(2);
    expect(removedAll.addedCount).toBe(0);

    const bothEmpty = computeLineDiff("", "");
    expect(bothEmpty.hasChanges).toBe(false);
    expect(bothEmpty.lines).toEqual([]);
  });

  it("preserves interleaved unchanged lines inside a multi-hunk edit", () => {
    const original = ["a", "b", "c", "d", "e"].join("\n");
    const updated = ["a", "B", "c", "d", "E", "f"].join("\n");

    const result = computeLineDiff(original, updated);
    expect(result.unchangedCount).toBe(3);
    expect(result.removedCount).toBe(2);
    expect(result.addedCount).toBe(3);
    expect(result.lines.filter((l) => l.kind === "unchanged").map((l) => l.text)).toEqual([
      "a",
      "c",
      "d",
    ]);
  });
});

describe("applySelectionReplacement", () => {
  it("replaces a middle selection cleanly", () => {
    const full = "Hello brave world!";
    expect(applySelectionReplacement(full, 6, 11, "wonderful")).toBe("Hello wonderful world!");
  });

  it("replaces at start and end boundaries and supports pure insertion or deletion", () => {
    const full = "abcdef";
    expect(applySelectionReplacement(full, 0, 2, "XY")).toBe("XYcdef");
    expect(applySelectionReplacement(full, 4, 6, "ZW")).toBe("abcdZW");
    expect(applySelectionReplacement(full, 0, 0, "START-")).toBe("START-abcdef");
    expect(applySelectionReplacement(full, 6, 6, "-END")).toBe("abcdef-END");
    expect(applySelectionReplacement(full, 2, 4, "")).toBe("abef");
  });

  it("clamps out-of-range, negative, NaN, and inverted offsets safely", () => {
    const full = "hello world";
    expect(applySelectionReplacement(full, -10, 5, "hi")).toBe("hi world");
    expect(applySelectionReplacement(full, 6, 999, "there")).toBe("hello there");
    expect(applySelectionReplacement(full, 11, 6, "friend")).toBe("hello friend");
    expect(applySelectionReplacement(full, Number.NaN, 5, "yo")).toBe("yo world");
  });
});
