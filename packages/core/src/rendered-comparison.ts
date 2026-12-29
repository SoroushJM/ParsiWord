import type { JSONContent } from "@tiptap/core";
import {
  inlineChangeSpans,
  inlineParts,
  type ComparisonPart,
} from "./comparison-inline";
import {
  compareMarkdown,
  type ChangeSpan,
  type ChangePosition,
  type MarkdownDiff,
} from "./markdown-diff";
import {
  alignItems,
  compareTable,
  headerKey,
  tablesOf,
  type Parsed,
  type TableMarks,
} from "./table-comparison";

export type ReviewPart = ComparisonPart & {
  table?: { document: JSONContent; marks: TableMarks; previous: string };
};
const shift = (point: ChangePosition, base: ChangePosition) => ({
  original: point.original + base.original,
  modified: point.modified + base.modified,
});
function append(
  target: ChangeSpan[],
  spans: ChangeSpan[],
  base: ChangePosition,
) {
  for (const span of spans)
    target.push({
      ...span,
      start: shift(span.start, base),
      end: shift(span.end, base),
    });
}

// Matched tables have their own row-level review. Keep line-based navigation
// and block-based inline grouping unchanged in the gaps between tables.
export function renderedComparison(
  before: string,
  after: string,
  documents: { original: Parsed; modified: Parsed },
  diff: MarkdownDiff,
  review: boolean,
) {
  const original = tablesOf(documents.original),
    modified = tablesOf(documents.modified);
  const oldTables = new Map<number, TableMarks>(),
    newTables = new Map<number, TableMarks>();
  const hunks: ChangeSpan[] = [],
    groups: ChangeSpan[] = [],
    parts: ReviewPart[] = [];
  let base = { original: 0, modified: 0 },
    oldBlock = 0,
    newBlock = 0;
  let deleted = 0,
    inserted = 0;
  function gap(end: ChangePosition, i: number, j: number) {
    const l = before.slice(base.original, end.original),
      r = after.slice(base.modified, end.modified);
    if (l !== r) {
      const section =
        base.original === 0 &&
        base.modified === 0 &&
        end.original === before.length &&
        end.modified === after.length
          ? diff
          : compareMarkdown(l, r);
      append(hunks, section.hunks, base);
      deleted += section.original.count;
      inserted += section.modified.count;
    }
    if (!review) return;
    const units = (
      doc: Parsed,
      text: string,
      from: number,
      to: number,
      start: number,
      stop: number,
    ) =>
      doc.positions
        .slice(from, to)
        .map((position, index) =>
          text.slice(
            index ? position.start : start,
            from + index + 1 < to
              ? doc.positions[from + index + 1].start
              : stop,
          ),
        );
    const section = inlineParts(
      units(
        documents.original,
        before,
        oldBlock,
        i,
        base.original,
        end.original,
      ),
      units(
        documents.modified,
        after,
        newBlock,
        j,
        base.modified,
        end.modified,
      ),
    );
    for (const part of section)
      parts.push({
        ...part,
        change: part.change < 0 ? -1 : part.change + groups.length,
      });
    append(groups, inlineChangeSpans(section), base);
  }
  for (const { a, b } of alignItems(
    original.map(headerKey),
    modified.map(headerKey),
  )) {
    if (a === undefined || b === undefined) continue;
    const old = original[a],
      next = modified[b];
    gap({ original: old.start, modified: next.start }, old.block, next.block);
    const table = compareTable(old, next);
    oldTables.set(a, { rows: table.original, offset: hunks.length });
    newTables.set(b, { rows: table.modified, offset: hunks.length });
    if (review)
      parts.push({
        kind: "same",
        text: after.slice(next.start, next.end),
        change: -1,
        table: {
          document: table.document,
          marks: { rows: table.inline, offset: groups.length },
          previous: before.slice(old.start, old.end),
        },
      });
    for (const group of table.groups) {
      hunks.push(group);
      if (review) groups.push(group);
    }
    // Both sides have a header position even for a one-sided column
    // insertion. Count only revisions with a visible change at that stop.
    for (const row of table.original)
      if (row.change !== undefined && (row.kind || row.cells.some(Boolean)))
        deleted++;
    for (const row of table.modified)
      if (row.change !== undefined && (row.kind || row.cells.some(Boolean)))
        inserted++;
    oldBlock = old.block + 1;
    newBlock = next.block + 1;
    base = { original: old.end, modified: next.end };
  }
  gap(
    { original: before.length, modified: after.length },
    documents.original.positions.length,
    documents.modified.positions.length,
  );
  return {
    documents,
    parts,
    groups,
    hunks,
    original: { ...diff.original, tables: oldTables, count: deleted },
    modified: { ...diff.modified, tables: newTables, count: inserted },
  };
}
