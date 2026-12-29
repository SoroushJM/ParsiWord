import { minimalChange } from "./document-sync";

// Native textarea offsets use LF; Markdown provenance retains the original EOL.
export function canonicalOffset(text: string, offset: number) {
  if (!text.includes("\r")) return offset;
  let native = 0,
    at = 0;
  while (at < text.length && native < offset) {
    at += text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1;
    native++;
  }
  return at;
}
export function textareaOffset(text: string, offset: number) {
  return text.includes("\r")
    ? text.slice(0, offset).replace(/\r\n?/g, "\n").length
    : offset;
}

export function replaceDisplayedRange(
  raw: string,
  start: number,
  end: number,
  text: string,
) {
  const eol = raw.match(/\r\n?|\n/)?.[0] ?? "\n";
  return (
    raw.slice(0, canonicalOffset(raw, start)) +
    text.replace(/\n/g, eol) +
    raw.slice(canonicalOffset(raw, end))
  );
}

// Reconstruct only the changed range. Replacing every LF also rewrites unrelated mixed-EOL lines.
export function sourceInput(raw: string, displayed: string, input: string) {
  if (raw === displayed) return input;
  const change = minimalChange(displayed, input);
  return change
    ? replaceDisplayedRange(raw, change.start, change.end, change.text)
    : raw;
}
