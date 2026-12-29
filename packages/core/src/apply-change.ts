import { replaceDisplayedRange } from "./source-offsets";
import type { ChangeSpan } from "./markdown-diff";

// Diff coordinates count LF as one character. Preserve untouched bytes in the target,
// including mixed line endings, and only adapt the inserted fragment to its EOL.
export function applyChange(
  original: string,
  modified: string,
  span: ChangeSpan,
  to: "original" | "modified",
) {
  const from = to === "modified" ? "original" : "modified";
  const input = { original, modified };
  const lf = (s: string) => s.replace(/\r\n?/g, "\n");
  const source = lf(input[from]),
    target = lf(input[to]);
  let a = span.start[from],
    b = span.end[from],
    c = span.start[to],
    d = span.end[to];
  if (span.leadingBreak === from) a--;
  if (span.leadingBreak === to) c--;
  if (span.tablePart === "header") {
    // Alignment belongs to the separator line following the header.
    const separatorEnd = (text: string, offset: number) => {
      const end = text.indexOf("\n", offset + 1);
      return end < 0 ? text.length : end;
    };
    b = separatorEnd(source, b);
    d = separatorEnd(target, d);
  }
  if (span.tablePart === "row") {
    if (a === b && c !== d) {
      if (a === 0 || source[a - 1] === "\n") d += Number(target[d] === "\n");
      else if (target[c - 1] === "\n") c--;
    } else if (c === d && a !== b) {
      if (c === 0 || target[c - 1] === "\n") b += Number(source[b] === "\n");
      else if (source[a - 1] === "\n") a--;
    }
  }
  return replaceDisplayedRange(input[to], c, d, source.slice(a, b));
}
