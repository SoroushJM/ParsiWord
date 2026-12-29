import { applyChange } from "./apply-change";
import { describe, expect, it } from "vitest";
import { parseRichMarkdown } from "./rich-editor-markdown";
import { compareMarkdown, changeIndexAt } from "./markdown-diff";
import { renderedComparison } from "./rendered-comparison";

const table = (
  body: string,
  header = "| Method | Expected failures |",
  separator = "| --- | --- |",
) => [header, separator, body].join("\n");
function compare(before: string, after: string) {
  return renderedComparison(
    before,
    after,
    { original: parseRichMarkdown(before), modified: parseRichMarkdown(after) },
    compareMarkdown(before, after),
    true,
  );
}
describe("Rendered Git table comparison", () => {
  it("transfers table alignment and inserted rows without dropping the surrounding Markdown", () => {
    const old = table("| first | سلام |\n| second | سلام |");
    for (const text of [
      old.replace("---", ":---:"),
      old.replace("| second", "| middle | ۲ |\n| second"),
      old + "\n| third | ۳ |",
    ]) {
      const a = "top\n\n" + old + "\n\ntail",
        b = "top\n\n" + text + "\n\ntail";
      const result = compare(a, b);
      const [span] = result.groups;
      expect(applyChange(a, b, span, "original")).toBe(b);
      expect(applyChange(a, b, span, "modified")).toBe(a);
    }
  });
  it("isolates changed mixed-language words and preserves inline code", () => {
    const old = table(
      "| GET `file` | متن قبلی با `404` |\n| POST | unchanged |",
    );
    const result = compare(old, old.replace("قبلی", "جدید"));
    const rows = result.modified.tables.get(0)!.rows;
    expect(rows.map((row) => row.change)).toEqual([undefined, 0, undefined]);
    expect(rows[1].cells[0]).toBeUndefined();
    expect(rows[1].cells[1]?.words).toEqual([
      { start: 4, end: 8, kind: "insert" },
    ]);
    const inline = result.parts[0].table!;
    const content =
      inline.document.content![0].content![1].content![1].content![0].content!;
    expect(content.map((n) => n.text).join("")).toBe("متن قبلی جدید با 404");
    expect(content[content.length - 1]?.marks?.[0].type).toBe("code");
    expect(inline.marks.rows[1].cells[1]?.words?.map((x) => x.kind)).toEqual([
      "delete",
      "insert",
    ]);
  });
  it("keeps multiword replacements and an adjacent inserted row distinct", () => {
    const old = table("| A | Tenant selection |\n| B | next |");
    const result = compare(
      old,
      old.replace("| A | Tenant selection", "| X | new |\n| A | Android only"),
    );
    const review = result.parts[0].table!;
    expect(review.marks.rows[1].kind).toBe("insert");
    expect(review.marks.rows[2].cells[0]).toBeUndefined();
    expect(
      review.document
        .content![0].content![2].content![1].content![0].content!.map(
          (n) => n.text,
        )
        .join(""),
    ).toBe("Tenant selection Android only");
  });
  it("hides spelling-only changes in both rendered views", () => {
    const old = table("| A | **bold** &amp; B |");
    const next = old
      .replace("**bold**", "__bold__")
      .replace(" A ", "  A    ")
      .replace("---", "------")
      .replace("&amp;", "&");
    const result = compare(old, next);
    expect(result.hunks).toHaveLength(0);
    expect(result.groups).toHaveLength(0);
    expect(result.modified.count).toBe(0);
    expect(result.parts).toHaveLength(1);
    expect(compareMarkdown(old, next).hunks.length).toBeGreaterThan(0);
  });
  it("recognizes link destination, styling and escaped pipes", () => {
    const old = table("| A | [link](https://a.test) |\n| a\\|b | text |");
    const result = compare(
      old,
      old.replace("a.test", "b.test").replace("text", "**text**"),
    );
    const rows = result.original.tables.get(0)!.rows;
    expect(rows[1].cells[1]?.words).toHaveLength(1);
    expect(rows[2].cells[0]).toBeUndefined();
    expect(rows[2].cells[1]?.words).toHaveLength(1);
    expect(result.groups).toHaveLength(2);
  });
  it("counts a new or removed column once, independently of other cell edits", () => {
    const lines = Array.from(
      { length: 100 },
      (_, i) => "| " + i + " | Value |",
    );
    const old = table(lines.join("\n"));
    const next = table(
      lines.map((row) => row.replace(" | Value", " | X | Value")).join("\n"),
      "| Method | Added | Expected failures |",
      "| --- | --- | --- |",
    );
    for (const result of [compare(old, next), compare(next, old)]) {
      expect(result.groups).toHaveLength(1);
      expect(result.original.count + result.modified.count).toBe(1);
      expect(result.hunks).toEqual(result.groups);
      const review = result.parts[0].table!;
      expect(
        review.marks.rows.every(
          (row) => row.cells[1]?.kind && !row.cells[0] && !row.cells[2],
        ),
      ).toBe(true);
    }
    expect(
      compare(old, next.replace("Value", "Different")).groups,
    ).toHaveLength(2);
  });
  it("keeps unchanged tables apart from whole-table additions and removals", () => {
    const one = table("| A | 1 |");
    const two = table("| B | 2 |", "| Other | Table |");
    for (const result of [
      compare(one, two + "\n\n" + one),
      compare(two + "\n\n" + one, one),
    ]) {
      expect(result.groups).toHaveLength(1);
      expect(result.parts[0].text.trim()).toBe(two);
      expect(
        result.parts[1].table?.marks.rows.every(
          (row) => row.change === undefined,
        ),
      ).toBe(true);
    }
  });
  it("limits alignment and name changes to the header", () => {
    const old = table("| GET | 404 |");
    const result = compare(
      old,
      old.replace("failures", "errors").replace("---", ":---:"),
    );
    const rows = result.modified.tables.get(0)!.rows;
    expect(rows[0].cells[0]).toEqual({ alignment: "center" });
    expect(rows[0].cells[1]?.words?.[0]).toEqual({
      kind: "insert",
      start: 9,
      end: 15,
    });
    expect(rows[1].cells).toHaveLength(0);
    expect(result.hunks).toHaveLength(1);
  });
  it("does not tint rows displaced by a move or insertion", () => {
    const lines = ["| A | 1 |", "| B | 2 |", "| C | 3 |", "| D | 4 |"];
    const result = compare(
      table(lines.join("\n")),
      table([lines[3], ...lines.slice(0, 3)].join("\n")),
    );
    expect(result.parts[0].table!.marks.rows.map((row) => row.kind)).toEqual([
      undefined,
      "insert",
      undefined,
      undefined,
      undefined,
      "delete",
    ]);
    expect(result.groups).toHaveLength(2);
    expect(
      compare(
        table(lines.join("\n")),
        table(lines.slice(1).join("\n")),
      ).original.tables.get(0)!.rows[1].kind,
    ).toBe("delete");
  });
  it("retains neighboring prose changes and distinct stops in consecutive rows", () => {
    const old =
      "Old\n\n" + table("| A | 10 |\n| B | 20 |\n| C | 30 |") + "\n\nLast";
    const next = old
      .replace("Old", "New")
      .replace("10", "15")
      .replace("20", "25")
      .replace("Last", "End");
    const result = compare(old, next);
    expect(result.hunks).toHaveLength(4);
    expect(result.groups).toHaveLength(4);
    expect(result.hunks[2].start.modified).toBe(next.indexOf("| B"));
    expect(result.parts.find((part) => part.table)?.table?.marks.offset).toBe(
      1,
    );
    result.groups.forEach((g, i) =>
      expect(changeIndexAt(result.hunks, g.start)).toBe(i),
    );
  });
  it("handles empty cells, ragged rows, and bounds expensive word comparisons", () => {
    const old = table("| A |   |\n| B | text | extra |");
    const next = old
      .replace("   ", " value ")
      .replace("extra", "x".repeat(11000));
    const result = compare(old, next);
    const rows = result.modified.tables.get(0)!.rows;
    expect(rows[1].cells[1]?.kind).toBe("insert");
    expect(rows[2].cells[2]).toEqual({ kind: "insert", words: [] });
    expect(
      result.parts[0].table!.document.content![0].content![2].content,
    ).toHaveLength(3);
  });
});
