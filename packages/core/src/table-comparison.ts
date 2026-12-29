import type { JSONContent } from "@tiptap/core";
import { diffArrays } from "diff";
import {
  wordTokens,
  type ChangeSpan,
  type DiffRange,
  type DiffSide,
} from "./markdown-diff";
import type { parseRichMarkdown } from "./rich-editor-markdown";

type Kind = "insert" | "delete";
type Word = DiffRange & { kind: Kind };
type Cell = { kind?: Kind | "mixed"; words?: Word[]; alignment?: string };
export type RowMarks = {
  source?: DiffRange;
  change?: number;
  kind?: Kind;
  cells: (Cell | undefined)[];
};
export type TableMarks = {
  rows: RowMarks[];
  offset: number;
};
export type RenderedDiffSide = Pick<DiffSide, "ranges" | "kind"> & {
  tables?: ReadonlyMap<number, TableMarks>;
  current?: number;
};
export type Parsed = ReturnType<typeof parseRichMarkdown>;
export type Table = DiffRange & {
  block: number;
  rows: JSONContent[][];
  positions: DiffRange[];
};
export function tablesOf(parsed: Parsed): Table[] {
  const tables: Table[] = [];
  parsed.document.content?.forEach((node, block) => {
    if (node.type !== "table") return;
    const positions = parsed.root.children![block].children!.map(
      ({ position }) => ({
        start: position!.start.offset!,
        end: position!.end.offset!,
      }),
    );
    tables.push({
      ...parsed.positions[block],
      block,
      rows: node.content!.map((row) => row.content!),
      positions,
    });
  });
  return tables;
}

// Pair replacements only between stable anchors. An insertion must not shift
// the identity of every following column or row.
type Pair = { a?: number; b?: number };
export function alignItems(before: string[], after: string[]): Pair[] {
  const result: Pair[] = [];
  let a = 0,
    b = 0;
  function gap(endA: number, endB: number) {
    while (a < endA || b < endB)
      result.push({
        a: a < endA ? a++ : undefined,
        b: b < endB ? b++ : undefined,
      });
  }
  const changes = diffArrays(before, after, {
    maxEditLength: 1024,
    timeout: 20,
  });
  if (!changes) {
    while (a < before.length && before[a] === after[b])
      result.push({ a: a++, b: b++ });
    let tail = 0;
    while (
      before.length - tail > a &&
      after.length - tail > b &&
      before[before.length - tail - 1] === after[after.length - tail - 1]
    )
      tail++;
    gap(before.length - tail, after.length - tail);
    while (a < before.length) result.push({ a: a++, b: b++ });
    return result;
  }
  let endA = 0,
    endB = 0;
  for (const change of changes) {
    if (change.removed) endA += change.count;
    else if (change.added) endB += change.count;
    else {
      gap(endA, endB);
      for (let i = 0; i < change.count; i++) result.push({ a: a++, b: b++ });
      endA = a;
      endB = b;
    }
  }
  gap(endA, endB);
  return result;
}

const contentOf = (cell: JSONContent) => cell.content?.[0]?.content ?? [];
const styleOf = (node: JSONContent) =>
  JSON.stringify([
    node.type,
    node.attrs?.image ?? node.attrs?.source,
    node.marks
      ?.map((mark) =>
        JSON.stringify([
          mark.type,
          mark.attrs?.href,
          mark.attrs?.title ?? null,
        ]),
      )
      .sort() ?? [],
  ]);
function signature(cell: JSONContent) {
  const runs: [string, string][] = [];
  for (const node of contentOf(cell)) {
    const style = styleOf(node),
      last = runs[runs.length - 1];
    if (node.text && last?.[0] === style) last[1] += node.text;
    else runs.push([style, node.text ?? ""]);
  }
  return JSON.stringify(runs);
}
export const headerKey = (table: Table) =>
  JSON.stringify(table.rows[0].map(signature));

function tokens(cell: JSONContent) {
  return contentOf(cell).flatMap((node) => {
    const style = styleOf(node);
    return node.text
      ? wordTokens(node.text).map((text) => ({
          node: { ...node, text },
          style,
        }))
      : [{ node, style }];
  });
}
const size = (node: JSONContent) => node.text?.length ?? 1;
const paragraph = (cell: JSONContent, content: JSONContent[]): JSONContent => ({
  ...cell,
  content: [{ type: "paragraph", content }],
});

// Positions are relative to the paragraph in a cell. ProseMirror counts
// Unicode text in UTF-16 units and inline atoms as one position each.
function compareCell(
  old: JSONContent,
  next: JSONContent,
  budget: { remaining: number },
) {
  const original: Word[] = [],
    modified: Word[] = [],
    inline: Word[] = [],
    content: JSONContent[] = [];
  const left = contentOf(old),
    right = contentOf(next);
  const cost = [...left, ...right].reduce((n, item) => n + size(item), 0);
  const parts =
    cost <= 10000 && cost <= budget.remaining
      ? diffArrays(tokens(old), tokens(next), {
          comparator: (x, y) =>
            x.style === y.style && x.node.text === y.node.text,
          timeout: 5,
          maxEditLength: 256,
        })
      : undefined;
  budget.remaining -= Math.min(cost, budget.remaining);
  let a = 0,
    b = 0,
    pos = 0;
  function append(nodes: JSONContent[], kind?: Kind) {
    const length = nodes.reduce((n, node) => n + size(node), 0);
    if (!length) return;
    if (kind === "delete") original.push({ kind, start: a, end: a + length });
    if (kind === "insert") modified.push({ kind, start: b, end: b + length });
    if (kind !== "insert") a += length;
    if (kind !== "delete") b += length;
    if (kind) inline.push({ kind, start: pos, end: pos + length });
    for (const node of nodes) content.push(node);
    pos += length;
  }
  function replacement(removed: JSONContent[], added: JSONContent[]) {
    append(removed, "delete");
    // A real separator in the read-only review also keeps adjacent numbers
    // distinct when copied or spoken. It consumes no source positions.
    if (removed.length && added.length) {
      content.push({ type: "text", text: " " });
      pos++;
    }
    append(added, "insert");
  }
  if (parts) {
    let removed: JSONContent[] = [],
      added: JSONContent[] = [];
    for (const [i, part] of parts.entries()) {
      const nodes = part.value.map((item) => item.node);
      if (part.removed) removed.push(...nodes);
      else if (part.added) added.push(...nodes);
      // Avoid alternating red/green words when the only shared token
      // between two replacements is the space separating their words.
      else if (
        removed.length &&
        added.length &&
        parts[i + 1]?.removed &&
        parts[i + 2]?.added &&
        nodes.every((n) => n.text && /^\s+$/.test(n.text))
      ) {
        removed.push(...nodes);
        added.push(...nodes);
      } else {
        replacement(removed, added);
        removed = [];
        added = [];
        append(nodes);
      }
    }
    replacement(removed, added);
  } else {
    replacement(left, right);
  }
  return {
    original: parts ? original : [],
    modified: parts ? modified : [],
    inline,
    cell: paragraph(next, content),
  };
}

export function compareTable(before: Table, after: Table) {
  const original: RowMarks[] = before.positions.map((source) => ({
    source,
    cells: [],
  }));
  const modified: RowMarks[] = after.positions.map((source) => ({
    source,
    cells: [],
  }));
  const inline: RowMarks[] = [];
  const rows: JSONContent[] = [];
  const groups: ChangeSpan[] = [];
  const budget = { remaining: 100000 };
  const left = before.rows.map((row) => row.map(signature));
  const right = after.rows.map((row) => row.map(signature));
  const columns = alignItems(left[0], right[0]);
  const common = columns.filter(
    ({ a, b }) => a !== undefined && b !== undefined,
  );
  const keys = (rows: string[][], side: "a" | "b") =>
    rows
      .slice(1)
      .map((row) => JSON.stringify(common.map((column) => row[column[side]!])));
  // A unique first shared column (e.g. an API route) can still identify
  // an edited row next to an insertion. Repeated labels need full rows.
  const identifiers = (rows: string[][], index: number) =>
    rows.slice(1).map((row) => row[index]);
  const oldIds = identifiers(left, common[0]?.a ?? 0),
    newIds = identifiers(right, common[0]?.b ?? 0);
  const unique = (ids: string[]) => new Set(ids).size === ids.length;
  const body =
    common.length > 1 && unique(oldIds) && unique(newIds)
      ? alignItems(oldIds, newIds)
      : alignItems(keys(left, "a"), keys(right, "b"));
  let oldRow = 0,
    newRow = 0;
  for (const pair of [{ a: 0, b: 0 }, ...body]) {
    const a = pair.a === undefined ? undefined : oldRow++;
    const b = pair.b === undefined ? undefined : newRow++;
    const old = a === undefined ? undefined : before.rows[a];
    const next = b === undefined ? undefined : after.rows[b];
    const oldMarks = a === undefined ? undefined : original[a];
    const newMarks = b === undefined ? undefined : modified[b];
    const merged: RowMarks = { cells: [] };
    const cells: JSONContent[] = [];
    const header = a === 0;
    let changed = false;
    if (!old || !next) {
      changed = true;
      merged.kind = old ? "delete" : "insert";
      (oldMarks ?? newMarks)!.kind = merged.kind;
    }
    const add = (
      i: number | undefined,
      j: number | undefined,
      structural: boolean,
    ) => {
      const x = i === undefined ? undefined : old?.[i];
      const y = j === undefined ? undefined : next?.[j];
      if (!x && !y) {
        // Keep a gap for the opposite revision's column in the review only.
        if (structural)
          cells.push({
            type: header ? "tableHeader" : "tableCell",
            content: [{ type: "paragraph" }],
          });
        return;
      }
      const k = cells.length;
      cells.push((y ?? x)!);
      if (!old || !next) return;
      if (!x || !y) {
        const mark: Cell = { kind: x ? "delete" : "insert" };
        if (x) oldMarks!.cells[i!] = mark;
        if (y) newMarks!.cells[j!] = mark;
        merged.cells[k] = mark;
        if (header || !structural) changed = true;
        return;
      }
      if (left[a!][i!] !== right[b!][j!]) {
        changed = true;
        const diff = compareCell(x, y, budget);
        oldMarks!.cells[i!] = { kind: "delete", words: diff.original };
        newMarks!.cells[j!] = { kind: "insert", words: diff.modified };
        merged.cells[k] = { kind: "mixed", words: diff.inline };
        cells[k] = diff.cell;
      }
      if (header && x.attrs?.align !== y.attrs?.align) {
        changed = true;
        const alignment = (cell: JSONContent) => cell.attrs?.align ?? "auto";
        (oldMarks!.cells[i!] ??= {}).alignment = alignment(x);
        (newMarks!.cells[j!] ??= {}).alignment = alignment(y);
        (merged.cells[k] ??= {}).alignment = alignment(y);
      }
    };
    for (const column of columns) {
      // Stop at the actual width of a short row, even with a very wide header.
      if (
        column.a !== undefined &&
        column.b !== undefined &&
        column.a >= (old?.length ?? 0) &&
        column.b >= (next?.length ?? 0)
      )
        break;
      add(column.a, column.b, column.a === undefined || column.b === undefined);
    }
    // Ragged Markdown rows may contain more cells than their headers.
    for (
      let n = 0;
      n <
      Math.max(
        (old?.length ?? 0) - left[0].length,
        (next?.length ?? 0) - right[0].length,
      );
      n++
    )
      add(left[0].length + n, right[0].length + n, false);
    if (changed) {
      const index = groups.length;
      if (oldMarks) oldMarks.change = index;
      if (newMarks) newMarks.change = index;
      merged.change = index;
      const l = oldMarks?.source,
        r = newMarks?.source;
      const start = {
        original: l?.start ?? before.positions[oldRow]?.start ?? before.end,
        modified: r?.start ?? after.positions[newRow]?.start ?? after.end,
      };
      groups.push({
        tablePart: header
          ? columns.length !== common.length
            ? "columns"
            : "header"
          : "row",
        start,
        end: {
          original: l?.end ?? start.original,
          modified: r?.end ?? start.modified,
        },
      });
    }
    inline.push(merged);
    rows.push({ type: "tableRow", content: cells });
  }
  const document: JSONContent = {
    type: "doc",
    content: [{ type: "table", content: rows }],
  };
  return { original, modified, inline, document, groups };
}
