import { describe, expect, it } from "vitest";
import {
  type DirectionSpan,
  paragraphBaseDirection,
  wordDirectionSpans,
} from "./word-direction";
import { catalogPairs } from "../../../tests/fixtures/rtl-stress";
import pairs from "../../../tests/fixtures/unicode/bracket-pairs.json";

function at(spans: DirectionSpan[], index: number) {
  return spans.find((s) => s.start <= index && s.end > index)?.direction;
}

describe("all Unicode 18 bidi bracket pairs plus ASCII angles and common quotes", () => {
  it("includes the full Unicode fixture and seven additional pairs", () => {
    expect(pairs).toHaveLength(65);
    expect(new Set(catalogPairs.map((p) => p.open + p.close)).size).toBe(72);
  });
  // Check recognition for every pair. The direction rules below are shared
  // by Unicode brackets, fallback pairs and quotes.
  it.each(catalogPairs)(
    "treats $code as neutral punctuation and binds both ends to the enclosed phrase",
    ({ open, close }) => {
      const latin = open + "React version 19" + close;
      expect(paragraphBaseDirection(open + "متن فارسی" + close)).toBe("rtl");
      expect(paragraphBaseDirection(latin)).toBe("ltr");

      const text = `پیش ${latin} پس`;
      const spans = wordDirectionSpans(text, "rtl");
      const runs = spans.map((s) => [s.direction, text.slice(s.start, s.end)]);
      expect(runs).toEqual([
        ["rtl", "پیش "],
        ["ltr", latin],
        ["rtl", " پس"],
      ]);

      const cell = open + "React و فارسی" + close;
      const mixed = wordDirectionSpans(cell, "ltr");
      expect(at(mixed, 0)).toBe("ltr");
      expect(at(mixed, cell.length - close.length)).toBe("ltr");
      expect(mixed.some((s) => s.startRtlEmbedding || s.endRtlEmbedding)).toBe(
        false,
      );
    },
  );
  it.each([
    ["rtl", "(توضیح فارسی ۱۲۳)", "rtl"],
    ["ltr", "⹢توضیح فارسی ۱۲۳⹣", "rtl"],
    ["ltr", "〈React version 19〉", "ltr"],
    ["rtl", "«React و TypeScript»", "rtl"],
    ["ltr", "«React و TypeScript»", "ltr"],
    ["rtl", "'توضیح React 19'", "rtl"],
    ["ltr", "'توضیح React 19'", "rtl"],
  ] as const)("%s places both ends of %s in %s", (base, phrase, dir) => {
    const text = `پیش ${phrase} پس`;
    const start = "پیش ".length;
    const spans = wordDirectionSpans(text, base);
    expect(at(spans, start)).toBe(dir);
    expect(at(spans, start + phrase.length - 1)).toBe(dir);
    expect(spans.map((s) => text.slice(s.start, s.end)).join("")).toBe(text);
    for (const span of spans) {
      const value = text.slice(span.start, span.end);
      if (span.direction === "rtl") expect(value).not.toMatch(/[A-Za-z]/u);
      else expect(value).not.toMatch(/[آ-ی]/u);
    }
  });
  it("matches S09 across a line break without introducing embeddings", () => {
    const text = "متن <React\n(version 19)> تمام شد.";
    const spans = wordDirectionSpans(text, "rtl");
    for (const char of ["<", ">", "(", ")"])
      expect(at(spans, text.indexOf(char))).toBe("ltr");
    expect(spans.some((s) => s.startRtlEmbedding || s.endRtlEmbedding)).toBe(
      false,
    );
  });
  it("keeps an inner quote from breaking the enclosing bracket pair", () => {
    const text = 'متن {React "stable" (version 19)} پایان';
    const spans = wordDirectionSpans(text, "rtl");
    for (const char of ["{", "}", "(", ")"])
      expect(at(spans, text.indexOf(char))).toBe("ltr");
  });
  it("does not let a comparison sign poison an enclosing pair", () => {
    const text = "متن {x < y} و [a > b] پایان";
    const spans = wordDirectionSpans(text, "rtl");
    for (const char of ["{", "}", "[", "]"])
      expect(at(spans, text.indexOf(char))).toBe("ltr");
  });
  it("matches canonically equivalent angle brackets without normalizing source text", () => {
    const text = "متن 〈React〉 و 〈TypeScript〉 پایان";
    const spans = wordDirectionSpans(text, "rtl");
    expect(spans.map((s) => text.slice(s.start, s.end)).join("")).toBe(text);
    for (const char of ["〈", "〉", "〈", "〉"])
      expect(at(spans, text.indexOf(char))).toBe("ltr");
  });
  it("preserves unmatched and crossed delimiters without dropping or replacing characters", () => {
    for (const text of [
      "متن ([React)] پایان",
      "متن <React پایان",
      "متن } React { فارسی",
      'متن "don\'t" و «نقل‌قول»',
    ]) {
      const spans = wordDirectionSpans(text, "rtl");
      expect(spans.map((s) => text.slice(s.start, s.end)).join("")).toBe(text);
    }
  });
  it("processes 4,000 nested pairs and preserves astral characters at span boundaries", () => {
    const text = `متن ${"(".repeat(4000)}React 🙂 𝑥${")".repeat(4000)} پایان`;
    const spans = wordDirectionSpans(text, "rtl");
    expect(spans.map((s) => text.slice(s.start, s.end)).join("")).toBe(text);
    for (const span of spans) {
      expect(text.charCodeAt(span.start)).not.toBe(0xde42);
      expect(text.charCodeAt(span.start)).not.toBe(0xdc65);
    }
  });
  it("bounds the full nested Persian phrase inside English with one balanced embedding", () => {
    const text = "Read [مرحلهٔ اول (React 19)] then continue.";
    const spans = wordDirectionSpans(text, "ltr");
    expect(
      spans.filter((s) => s.startRtlEmbedding).map((s) => s.start),
    ).toEqual([text.indexOf("[")]);
    expect(spans.filter((s) => s.endRtlEmbedding).map((s) => s.end)).toEqual([
      text.indexOf("]") + 1,
    ]);
    expect(spans.map((s) => text.slice(s.start, s.end)).join("")).toBe(text);
  });
  it("does not overflow embedding depth for 4,000 nested RTL groups", () => {
    const text =
      "Read " + "[".repeat(4000) + "مرحله React" + "]".repeat(4000) + " next.";
    const spans = wordDirectionSpans(text, "ltr");
    expect(spans.filter((s) => s.startRtlEmbedding)).toHaveLength(1);
    expect(spans.filter((s) => s.endRtlEmbedding)).toHaveLength(1);
  });
  it("respects existing explicit direction scopes", () => {
    const spans = wordDirectionSpans(
      "Read \u202b[مرحله (React 19)]\u202c next.",
      "ltr",
    );
    expect(spans.some((s) => s.startRtlEmbedding || s.endRtlEmbedding)).toBe(
      false,
    );
  });
});
