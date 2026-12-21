import { describe, expect, it } from "vitest";
import {
  inlineChangeSpans,
  inlineParts,
  sourceUnits,
} from "./comparison-inline";
import { changeIndexAt, compareMarkdown } from "./markdown-diff";

describe("unified comparison review", () => {
  it("maps adjacent edited paragraphs to one group without losing the following change", () => {
    const before = ["اول\r\n\r\n", "دوم\r\n\r\n", "ثابت 😀\r\n\r\n", "آخر"];
    const after = ["الف بلند\r\n\r\n", "ب\r\n\r\n", before[2], "پ"];
    const { hunks } = compareMarkdown(before.join(""), after.join(""));
    const groups = inlineChangeSpans(inlineParts(before, after));
    expect(hunks.map((h) => changeIndexAt(groups, h.start))).toEqual([0, 0, 1]);
    expect(groups.map((g) => changeIndexAt(hunks, g.start))).toEqual([0, 2]);
    expect(groups[1].start).toEqual(hunks[2].start);
  });

  it("matches the changed lines inside a whole rendered block in both directions", () => {
    const before = ["پیش\n\n", "- a\n- b\n- c\n- d\n\n", "همان\n\n", "دور"];
    const after = [before[0], "- a\n- B\n- c\n- D\n\n", before[2], "پایان"];
    const { hunks } = compareMarkdown(before.join(""), after.join(""));
    const groups = inlineChangeSpans(inlineParts(before, after));
    expect(hunks.map((h) => changeIndexAt(groups, h.start))).toEqual([0, 0, 1]);
    expect(groups.map((g) => changeIndexAt(hunks, g.start))).toEqual([0, 2]);
  });

  it("pairs a deletion and a later insertion even when the other side is empty", () => {
    const before = "شروع\nحذف\nثابت\n";
    const after = "شروع\nثابت\nاضافه\n";
    const { hunks } = compareMarkdown(before, after);
    const groups = inlineChangeSpans(
      inlineParts(sourceUnits(before), sourceUnits(after)),
    );
    expect(groups).toEqual(hunks);
    expect(groups.map((g) => changeIndexAt(hunks, g.start))).toEqual([0, 1]);
    expect(changeIndexAt([], null)).toBe(0);
  });

  it("keeps unchanged text once and orders deletions before insertions", () => {
    const parts = inlineParts(
      sourceUnits("اول\nقدیمی\nآخر\n"),
      sourceUnits("اول\nجدید\nآخر\n"),
    );
    expect(parts.map((part) => [part.kind, part.text])).toEqual([
      ["same", "اول\n"],
      ["delete", "قدیمی\n"],
      ["insert", "جدید\n"],
      ["same", "آخر\n"],
    ]);
    expect(parts.filter((part) => part.change === 0)).toHaveLength(2);
  });
  it("can reconstruct both inputs without introducing review text in either draft", () => {
    for (const [before, after] of [
      ["", "new"],
      ["old", ""],
      ["a\n\nb", "a\nb\n"],
      ["😀\nفارسی", "😀\nعربی"],
    ]) {
      const parts = inlineParts(sourceUnits(before), sourceUnits(after));
      expect(
        parts
          .filter((part) => part.kind !== "insert")
          .map((part) => part.text)
          .join(""),
      ).toBe(before);
      expect(
        parts
          .filter((part) => part.kind !== "delete")
          .map((part) => part.text)
          .join(""),
      ).toBe(after);
    }
  });
  it("preserves final-newline changes and bounds pathological comparisons", () => {
    expect(
      inlineParts(sourceUnits("a"), sourceUnits("a\n")).map(
        (part) => part.kind,
      ),
    ).toEqual(["delete", "insert"]);
    expect(
      inlineParts(
        ["same\n", "old\n", "end"],
        ["same\n", "new\n", "end"],
        0,
      ).map((part) => part.kind),
    ).toEqual(["same", "delete", "insert", "same"]);
  });
});
