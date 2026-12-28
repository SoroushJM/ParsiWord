import { useLocale } from "./locale";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { Extension, Node, mergeAttributes } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import { ListItem } from "@tiptap/extension-list";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import {
  Plugin,
  PluginKey,
  type Transaction,
  type EditorState,
} from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { MathView, MermaidView } from "./RichPreview";
import { TikzView } from "./TikzPreview";
import { isTikzLanguage } from "./tikz-language";
import { replaceTikzSource } from "./tikz-edit";
import { errorMessages } from "./errors";
import { highlightCode } from "./code-highlight";
import { mathLanguage } from "./rich-content";
import { paragraphDirection, type Direction } from "./document-model";
import { canApplyMarkdown } from "./document-limits";
import { rawMarkdownLabel, type SourcePosition } from "./rich-editor-markdown";
import { changedBlock } from "./markdown-diff";
import type { TableMarks, RenderedDiffSide } from "./table-comparison";
import {
  browserImageUrl,
  markdownImage,
  type MarkdownImage,
} from "./markdown-image";
import { ImageResolverContext } from "./image-resource";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

function TikzCodeBlockView({ node, editor, getPos }: NodeViewProps) {
  const { t, dir } = useLocale();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(node.textContent);
  const [error, setError] = useState("");
  const openedSource = useRef(node.textContent);
  const sourceId = useId();
  const setOpen = (open: boolean) => {
    if (open) {
      openedSource.current = node.textContent;
      setDraft(node.textContent);
      setError("");
    }
    setEditing(open);
  };
  const confirm = () => {
    if (editor.isDestroyed || !editor.isEditable) return;
    const position = getPos();
    const transaction =
      typeof position === "number"
        ? replaceTikzSource(editor.state, position, draft, openedSource.current)
        : null;
    if (!transaction) {
      setError(t("کد این نمودار تغییر کرده است؛ پنجره را دوباره باز کن."));
      return;
    }
    const value = draft.replace(/\r\n?/g, "\n");
    if (value !== openedSource.current) {
      editor.view.dispatch(transaction);
      // The Markdown length filter can reject this transaction. Keep the draft
      // open in that case, rather than pretending its changes were accepted.
      if (editor.state.doc.nodeAt(position!)?.textContent !== value) {
        setError(t(errorMessages.FILE_TOO_LARGE));
        return;
      }
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
    setEditing(false);
  };
  return (
    <NodeViewWrapper
      className="rich-source-block rich-tikz-block"
      dir="ltr"
      contentEditable={false}
      data-language="tikz"
    >
      <TikzView source={node.textContent} />
      {/* Keep ProseMirror's content DOM stable while the drawing is displayed.
        All body edits are committed through the existing source ledger. */}
      <pre hidden aria-hidden="true">
        <NodeViewContent<"code"> as="code" />
      </pre>
      {editor.isEditable && (
        <Dialog open={editing} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button type="button" variant="ghost" size="sm">
              {t("ویرایش نمودار TikZ")}
            </Button>
          </DialogTrigger>
          <DialogContent dir={dir} className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("ویرایش نمودار TikZ")}</DialogTitle>
              <DialogDescription>
                {t(
                  "کد TikZ را ویرایش کن؛ پس از تأیید، تصویر و Markdown به‌روز می‌شوند.",
                )}
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Field data-invalid={!!error}>
                <FieldLabel htmlFor={sourceId}>{t("کد TikZ")}</FieldLabel>
                <Textarea
                  id={sourceId}
                  dir="ltr"
                  aria-label={t("کد TikZ")}
                  aria-invalid={!!error}
                  aria-describedby={error ? `${sourceId}-error` : undefined}
                  className="min-h-48 max-h-[60vh] border-[0.0625rem] font-mono"
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setError("");
                  }}
                />
                {error && (
                  <FieldError id={`${sourceId}-error`}>{error}</FieldError>
                )}
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" onClick={confirm}>
                  {t("تأیید")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditing(false)}
                >
                  {t("انصراف")}
                </Button>
              </div>
            </FieldGroup>
          </DialogContent>
        </Dialog>
      )}
    </NodeViewWrapper>
  );
}

function CodeBlockView(props: NodeViewProps) {
  const { node, editor } = props;
  const { t } = useLocale();
  const language = String(node.attrs.language || "");
  const diagram = language.toLowerCase() === "mermaid";
  const math = mathLanguage(language);
  const source = node.textContent;
  const code = useMemo(
    () => highlightCode(source, language),
    [source, language],
  );
  if (isTikzLanguage(language, source)) return <TikzCodeBlockView {...props} />;
  return (
    <NodeViewWrapper
      className={diagram || math ? "rich-source-block" : "code-block"}
      dir="ltr"
      data-language={code.language || ""}
    >
      {diagram || math ? (
        <>
          <div contentEditable={false}>
            {diagram ? (
              <MermaidView source={node.textContent} />
            ) : (
              <MathView source={node.textContent} display />
            )}
          </div>
          {editor.isEditable && (
            <details className="rich-source-details">
              <summary contentEditable={false}>
                {diagram ? t("ویرایش نمودار") : t("ویرایش فرمول")}
              </summary>
              <pre>
                <NodeViewContent<"code"> as="code" />
              </pre>
            </details>
          )}
        </>
      ) : (
        <>
          <figcaption contentEditable={false}>{code.label}</figcaption>
          <pre>
            <NodeViewContent<"code"> as="code" />
          </pre>
        </>
      )}
    </NodeViewWrapper>
  );
}

export const RichCodeBlock = CodeBlock.extend({
  addAttributes() {
    return { ...this.parent?.(), meta: { default: null, rendered: false } };
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
  addProseMirrorPlugins() {
    const key = new PluginKey<DecorationSet>("richCodeHighlight");
    const syntax = (node: ProseMirrorNode, pos: number) => {
      if (
        node.type.name !== "codeBlock" ||
        mathLanguage(node.attrs.language) ||
        isTikzLanguage(node.attrs.language, node.textContent) ||
        String(node.attrs.language).toLowerCase() === "mermaid"
      )
        return [];
      const decorations: Decoration[] = [];
      let offset = pos + 1;
      highlightCode(node.textContent, node.attrs.language).lines.forEach(
        (line, index) => {
          if (index) offset++;
          for (const token of line) {
            if (token.scope && token.text.length)
              decorations.push(
                Decoration.inline(offset, offset + token.text.length, {
                  "data-scope": token.scope,
                  style: `${token.bold ? "font-weight:700;" : ""}${token.italic ? "font-style:italic;" : ""}`,
                }),
              );
            offset += token.text.length;
          }
        },
      );
      return decorations;
    };
    return [
      ...(this.parent?.() || []),
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name === "codeBlock") {
                for (const decoration of syntax(node, pos))
                  decorations.push(decoration);
                return false;
              }
            });
            return DecorationSet.create(state.doc, decorations);
          },
          apply: (transaction, previous, oldState, newState) => {
            if (!transaction.docChanged) return previous;
            let next = previous.map(transaction.mapping, transaction.doc);
            const ranges: { from: number; to: number }[] = [];
            transaction.mapping.maps.forEach((map, index) => {
              const rest = transaction.mapping.slice(index + 1);
              map.forEach((_oldStart, _oldEnd, from, to) =>
                ranges.push({ from: rest.map(from, -1), to: rest.map(to, 1) }),
              );
            });
            if (!ranges.length) {
              const from = oldState.doc.content.findDiffStart(
                newState.doc.content,
              );
              const to = oldState.doc.content.findDiffEnd(newState.doc.content);
              if (from !== null) ranges.push({ from, to: to?.b ?? from });
            }
            const visited = new Set<number>();
            for (const range of ranges) {
              transaction.doc.nodesBetween(
                Math.max(0, range.from - 1),
                Math.min(transaction.doc.content.size, range.to + 1),
                (node, pos) => {
                  if (!node.isTextblock) return;
                  if (visited.has(pos)) return false;
                  visited.add(pos);
                  next = next.remove(next.find(pos, pos + node.nodeSize));
                  next = next.add(transaction.doc, syntax(node, pos));
                  return false;
                },
              );
            }
            return next;
          },
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});

function MathNodeView({ node, updateAttributes, editor }: NodeViewProps) {
  const { t, dir } = useLocale();
  const [editing, setEditing] = useState(false);
  const sourceId = useId();
  const display = node.type.name === "mathBlock";
  const Tag = display ? "div" : "span";
  if (!editor.isEditable)
    return (
      <NodeViewWrapper as={Tag} contentEditable={false}>
        <MathView source={String(node.attrs.source)} display={display} />
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper
      as={Tag}
      className={display ? "rich-math-block" : "rich-math-inline"}
      contentEditable={false}
    >
      {display && <MathView source={String(node.attrs.source)} display />}
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rich-math-button h-auto max-w-full"
            aria-label={t("ویرایش فرمول")}
          >
            {display ? (
              t("ویرایش فرمول")
            ) : (
              <MathView source={String(node.attrs.source)} />
            )}
          </Button>
        </DialogTrigger>
        <DialogContent dir={dir}>
          <DialogHeader>
            <DialogTitle>{t("ویرایش فرمول")}</DialogTitle>
            <DialogDescription>
              {t(
                "متن LaTeX را تغییر بده؛ فرمول و Markdown هم‌زمان به‌روز می‌شوند.",
              )}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={sourceId}>{t("متن فرمول LaTeX")}</FieldLabel>
              {display ? (
                <Textarea
                  id={sourceId}
                  dir="ltr"
                  aria-label={t("متن فرمول LaTeX")}
                  value={String(node.attrs.source)}
                  onChange={(event) =>
                    updateAttributes({ source: event.target.value })
                  }
                />
              ) : (
                <Input
                  id={sourceId}
                  dir="ltr"
                  aria-label={t("متن فرمول LaTeX")}
                  value={String(node.attrs.source)}
                  onChange={(event) =>
                    updateAttributes({ source: event.target.value })
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      setEditing(false);
                    }
                  }}
                />
              )}
            </Field>
            <Button type="button" onClick={() => setEditing(false)}>
              {t("تأیید")}
            </Button>
          </FieldGroup>
        </DialogContent>
      </Dialog>
    </NodeViewWrapper>
  );
}

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ source: { default: "" } }),
  parseHTML: () => [{ tag: "span[data-math-source]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "span",
    mergeAttributes(HTMLAttributes, {
      "data-math-source": HTMLAttributes.source,
    }),
  ],
  addNodeView() {
    return ReactNodeViewRenderer(MathNodeView);
  },
});
export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,
  addAttributes: () => ({ source: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-math-source]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, {
      "data-math-source": HTMLAttributes.source,
    }),
  ],
  addNodeView() {
    return ReactNodeViewRenderer(MathNodeView);
  },
});

type ImageOptions = {
  resolveImage?: (source: string) => Promise<string | null>;
  describeImage: (source: string) => MarkdownImage | null;
};

function MarkdownImageView({
  image,
  resolveImage,
}: {
  image: MarkdownImage;
  resolveImage?: ImageOptions["resolveImage"];
}) {
  const { t } = useLocale();
  const contextResolver = useContext(ImageResolverContext);
  const resolver = contextResolver ?? resolveImage;
  const [state, setState] = useState<{
    source: string;
    url: string | null;
    failed?: boolean;
  }>({ source: "", url: null });
  useEffect(() => {
    let active = true;
    const resolved = resolver
      ? Promise.resolve().then(() => resolver(image.url))
      : Promise.resolve(browserImageUrl(image.url));
    void resolved
      .then((url) => {
        if (active) setState({ source: image.url, url, failed: !url });
      })
      .catch(() => {
        if (active) setState({ source: image.url, url: null, failed: true });
      });
    return () => {
      active = false;
    };
  }, [image.url, resolver]);
  if (state.source === image.url && state.url && !state.failed)
    return (
      <img
        src={state.url}
        alt={image.alt}
        title={image.title || undefined}
        referrerPolicy="no-referrer"
        onLoad={(event) => {
          const element = event.currentTarget;
          // A viewBox-only SVG has an aspect ratio but no intrinsic CSS width. A
          // percentage max-width inside the inline atom otherwise resolves to zero.
          // Use the decoded image's natural width, bounded by the surrounding panel.
          const rootSize =
            parseFloat(getComputedStyle(document.documentElement).fontSize) ||
            16;
          element.style.inlineSize = `${element.naturalWidth / rootSize}rem`;
        }}
        onError={() => setState((previous) => ({ ...previous, failed: true }))}
      />
    );
  const fallback = image.alt || t("تصویر");
  return (
    <span className="rich-image-fallback" role="img" aria-label={fallback}>
      {fallback}
      {state.source === image.url && state.failed && (
        <span> — {t("تصویر بارگذاری نشد")}</span>
      )}
    </span>
  );
}

function RawNodeView({
  node,
  updateAttributes,
  editor,
  extension,
}: NodeViewProps) {
  const { t, dir } = useLocale();
  const [editing, setEditing] = useState(false);
  const sourceId = useId();
  const inline = node.type.name === "rawInline";
  const source = String(node.attrs.source || "");
  const imageOptions = extension.options as ImageOptions;
  const image = useMemo(
    () => (inline ? imageOptions.describeImage(source) : null),
    [source, inline, node.attrs.image, imageOptions],
  );
  const label = useMemo(() => rawMarkdownLabel(source), [source]);
  const content = image ? (
    <MarkdownImageView image={image} resolveImage={imageOptions.resolveImage} />
  ) : (
    label
  );
  if (!editor.isEditable)
    return (
      <NodeViewWrapper
        as={inline ? "span" : "div"}
        className={image ? "rich-markdown-image" : undefined}
        contentEditable={false}
      >
        {content}
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper
      as={inline ? "span" : "div"}
      className={
        image
          ? "rich-raw-inline rich-markdown-image"
          : inline
            ? "rich-raw-inline"
            : "rich-raw-block"
      }
      contentEditable={false}
    >
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto max-w-full whitespace-normal"
            aria-label={t(image ? "ویرایش تصویر" : "ویرایش نشانه‌گذاری")}
          >
            {content}
          </Button>
        </DialogTrigger>
        <DialogContent dir={dir}>
          <DialogHeader>
            <DialogTitle>{t("ویرایش نشانه‌گذاری")}</DialogTitle>
            <DialogDescription>
              {t("نشانه‌گذاری این بخش در Markdown حفظ می‌شود.")}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={sourceId}>
                {t("نشانه‌گذاری Markdown")}
              </FieldLabel>
              <Textarea
                id={sourceId}
                aria-label={t("نشانه‌گذاری Markdown")}
                value={String(node.attrs.source)}
                onChange={(event) =>
                  updateAttributes({ source: event.target.value })
                }
              />
            </Field>
            <Button type="button" onClick={() => setEditing(false)}>
              {t("تأیید")}
            </Button>
          </FieldGroup>
        </DialogContent>
      </Dialog>
    </NodeViewWrapper>
  );
}
export const RawInline = Node.create<ImageOptions>({
  name: "rawInline",
  group: "inline",
  inline: true,
  atom: true,
  addOptions: () => ({ describeImage: (source) => markdownImage(source) }),
  addAttributes: () => ({
    source: { default: "" },
    label: { default: "" },
    image: { default: null, rendered: false },
  }),
  parseHTML: () => [{ tag: "span[data-raw-markdown]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "span",
    { "data-raw-markdown": "", ...HTMLAttributes },
  ],
  addNodeView() {
    return ReactNodeViewRenderer(RawNodeView);
  },
});
export const RawBlock = Node.create({
  name: "rawBlock",
  group: "block",
  atom: true,
  addAttributes: () => ({ source: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-raw-markdown]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    { "data-raw-markdown": "", ...HTMLAttributes },
  ],
  addNodeView() {
    return ReactNodeViewRenderer(RawNodeView);
  },
});

export const RichListItem = ListItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      checked: {
        default: null,
        renderHTML: (attrs) =>
          attrs.checked === null
            ? {}
            : { "data-checked": String(attrs.checked) },
      },
    };
  },
});

export const ReferenceMetadata = Extension.create<{
  refresh: (state: EditorState) => Transaction | null;
}>({
  name: "referenceMetadata",
  addOptions: () => ({ refresh: () => null }),
  addGlobalAttributes: () => [
    {
      types: ["link"],
      attributes: { reference: { default: null, rendered: false } },
    },
  ],
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _old, state) =>
          transactions.some((transaction) => transaction.docChanged) &&
          !transactions.some((transaction) =>
            transaction.getMeta("richSourceDerived"),
          )
            ? this.options.refresh(state)
            : null,
      }),
    ];
  },
});

export const MarkdownLengthLimit = Extension.create<{
  snapshot: (
    transaction: Transaction,
    state: EditorState,
  ) => { previous: string; next: string };
  onRejected: (code: "FILE_TOO_LARGE") => void;
}>({
  name: "markdownLengthLimit",
  addOptions: () => ({
    snapshot: (transaction) => ({
      previous: transaction.before.textContent,
      next: transaction.doc.textContent,
    }),
    onRejected: () => {},
  }),
  addProseMirrorPlugins() {
    return [
      new Plugin({
        filterTransaction: (transaction, state) =>
          !transaction.docChanged ||
          // External Markdown has already passed the raw-character limit.
          transaction.getMeta("preventUpdate") === true ||
          (() => {
            const { previous, next } = this.options.snapshot(
              transaction,
              state,
            );
            const allowed = canApplyMarkdown(previous, next);
            if (!allowed) this.options.onRejected("FILE_TOO_LARGE");
            return allowed;
          })(),
      }),
    ];
  },
});

function decorateTable(
  decorations: Decoration[],
  table: ProseMirrorNode,
  pos: number,
  marks: TableMarks,
  current?: number,
) {
  table.forEach((row, rowOffset, i) => {
    const mark = marks.rows[i];
    if (!mark) return;
    const start = pos + 1 + rowOffset;
    const attrs: Record<string, string> = {};
    if (mark.source) {
      attrs["data-row-start"] = String(mark.source.start);
      attrs["data-row-end"] = String(mark.source.end);
    }
    if (mark.change !== undefined) {
      const index = marks.offset + mark.change;
      attrs["data-inline-change"] = String(index);
      if (index === current) attrs["data-current-row"] = "true";
    }
    if (mark.kind) attrs["data-diff"] = mark.kind;
    if (Object.keys(attrs).length)
      decorations.push(Decoration.node(start, start + row.nodeSize, attrs));
    row.forEach((cell, offset, j) => {
      const change = mark.cells[j];
      if (!change) return;
      const from = start + 1 + offset;
      const attr: Record<string, string> = {};
      if (change.kind) attr["data-diff"] = change.kind;
      if (change.alignment) attr["data-diff-align"] = change.alignment;
      decorations.push(Decoration.node(from, from + cell.nodeSize, attr));
      for (const word of change.words ?? []) {
        if (word.end > (cell.firstChild?.content.size ?? 0)) continue;
        decorations.push(
          Decoration.inline(from + 2 + word.start, from + 2 + word.end, {
            "data-diff-word": word.kind,
          }),
        );
      }
    });
  });
}

export function sourceAnnotations(
  getPositions: (doc: ProseMirrorNode) => SourcePosition[],
  getDirection: () => Direction,
  getDiff: () => RenderedDiffSide | undefined = () => undefined,
) {
  let previousPositions: SourcePosition[] | undefined;
  let previousDoc: ProseMirrorNode | undefined;
  let previousDirection: Direction | undefined;
  let previousDiff: RenderedDiffSide | undefined;
  let cached = DecorationSet.empty;
  const directions = new WeakMap<
    ProseMirrorNode,
    { mode: Direction; direction: string }
  >();
  return Extension.create({
    name: "sourceAnnotations",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            decorations(state) {
              const positions = getPositions(state.doc);
              const direction = getDirection();
              const diff = getDiff();
              if (
                positions === previousPositions &&
                state.doc === previousDoc &&
                direction === previousDirection &&
                diff === previousDiff
              )
                return cached;
              const end = positions[positions.length - 1]?.end || 0;
              const decorations: Decoration[] = [];
              let index = 0,
                tableIndex = 0;
              state.doc.forEach((node, pos) => {
                const span = positions[index++];
                const table =
                  node.type.name === "table"
                    ? diff?.tables?.get(tableIndex++)
                    : undefined;
                if (table)
                  decorateTable(decorations, node, pos, table, diff?.current);
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, {
                    "data-source-start": String(span?.start ?? end),
                    "data-source-end": String(span?.end ?? end),
                    "data-diff": table
                      ? ""
                      : (changedBlock(
                          diff,
                          span?.start ?? end,
                          span?.end ?? end,
                        ) ?? ""),
                  }),
                );
              });
              state.doc.descendants((node, pos, parent) => {
                // List padding belongs to the list container, while the marker follows
                // its list item. Both must resolve direction from the same content.
                if (
                  ![
                    "paragraph",
                    "heading",
                    "bulletList",
                    "orderedList",
                    "listItem",
                    "tableCell",
                    "tableHeader",
                  ].includes(node.type.name)
                )
                  return;
                // Markers stay on the container's side even when an individual item
                // starts in another language. Its paragraph still has its own dir.
                const directionNode =
                  node.type.name === "listItem" && parent ? parent : node;
                let entry = directions.get(directionNode);
                if (!entry || entry.mode !== direction) {
                  entry = {
                    mode: direction,
                    direction: paragraphDirection(
                      directionNode.textContent,
                      direction,
                    ),
                  };
                  directions.set(directionNode, entry);
                }
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, {
                    dir: entry.direction,
                  }),
                );
              });
              previousDoc = state.doc;
              previousPositions = positions;
              previousDirection = direction;
              previousDiff = diff;
              cached = DecorationSet.create(state.doc, decorations);
              return cached;
            },
          },
        }),
      ];
    },
  });
}
