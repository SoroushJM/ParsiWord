import { type EditorHost, type DocumentComparison, editorHost } from "./host";
import { defaultSettings, type ExportSettings } from "./document-model";
import { normalizeSettings } from "./document-validation";
import { MAX_MARKDOWN_LENGTH } from "./document-limits";
import { type Draft, type Session, storeSession } from "./workspace-store";
import type { Binding, WorkspaceFiles } from "./workspace-files";
import { WorkspaceDocument } from "./workspace-document";

type Tab = {
  id: string;
  doc: WorkspaceDocument;
  host: EditorHost;
  panel: HTMLDivElement;
  other?: WorkspaceDocument;
  sample?: string;
  disk?: boolean;
};
export const title = (doc: WorkspaceDocument) =>
  doc.draft.file?.name || doc.draft.settings.title || "Markdown";
export const tabLabel = (t: Tab) =>
  t.host.comparison?.documents
    ? t.host.comparison.documents.original + " ↔ " + title(t.doc)
    : title(t.doc);
const abort = (e: unknown) =>
  e instanceof DOMException && e.name === "AbortError";
const id = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
export class WorkspaceController {
  tabs: Tab[] = [];
  active = "";
  selected = "";
  closed?: Draft;
  auto = true;
  problem = "";
  storageError = false;
  pending = false;
  private base = editorHost();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private accepting = Promise.resolve();
  constructor(
    public files: WorkspaceFiles,
    public fa: boolean,
    public refresh: () => void,
    session?: Session,
  ) {
    if (session?.tabs?.length) {
      this.auto = session.auto !== false;
      this.closed = session.closed;
      for (const draft of session.tabs)
        this.attach({ ...draft, settings: normalizeSettings(draft.settings) });
      for (const review of session.reviews ?? []) {
        const target = this.tabs.find((t) => t.id === review.target)?.doc;
        const source = this.tabs.find((t) => t.id === review.source)?.doc;
        if (target && (source || review.sample))
          this.compare(target, source, review.sample, review.disk, review.id);
      }
      const order = session.order;
      if (order)
        this.tabs.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      this.active =
        this.tabs.find((t) => t.id === session.active)?.id ?? this.tabs[0].id;
    } else {
      const initial = this.base.initial!;
      this.active = this.attach(
        this.draft(initial.markdown, initial.settings),
      ).id;
    }
  }
  tr(fa: string, en: string) {
    return this.fa ? fa : en;
  }
  get current() {
    return this.tabs.find((t) => t.id === this.active)!;
  }
  private draft(markdown: string, settings: ExportSettings): Draft {
    return {
      id: id(),
      markdown,
      settings,
      pinned: false,
      mode: "combined",
      scroll: 0,
    };
  }
  private attach(draft: Draft) {
    const doc = new WorkspaceDocument(
      draft,
      this.files,
      () => this.changed(),
      () => this.auto,
    );
    const host: EditorHost = {
      ...this.base,
      managedDraft: true,
      initial: {
        markdown: draft.markdown,
        settings: draft.settings,
        dirty: doc.dirty,
      },
      draftStatus: () => this.status(doc),
      documentChanged: (text, origin) => doc.edit(text, false, origin),
      subscribeDocument: doc.subscribe,
      compositionChanged: (state) => {
        doc.composing = state;
        doc.schedule();
      },
      settingsChanged: (settings) => {
        if (JSON.stringify(settings) === JSON.stringify(draft.settings)) return;
        draft.settings = { ...settings };
        host.initial!.settings = draft.settings;
        this.changed();
      },
      newDocument: () => this.create(),
      importDocument: (name, text) => this.create(text, name),
      chooseDocument:
        this.base.kind === "native" || "showOpenFilePicker" in window
          ? () => this.pick()
          : undefined,
      openSample: (name, text, compare) =>
        compare
          ? this.compare(doc, undefined, { name, text })
          : this.create(text, name),
      command: (name) => {
        if (name === "save") void this.save(doc);
        if (name === "undo" || name === "redo") doc.history(name === "redo");
      },
    };
    const tab = {
      doc,
      id: draft.id,
      host,
      panel: document.createElement("div"),
    };
    doc.subscribe((snapshot) => {
      host.initial!.markdown = snapshot.markdown;
      host.initial!.dirty = snapshot.dirty;
    });
    this.tabs.push(tab);
    return tab;
  }
  status(doc: WorkspaceDocument) {
    if (doc.conflict !== undefined) return this.tr("تداخل ویرایش", "Conflict");
    if (doc.issue)
      return this.tr("ذخیره در فایل انجام نشد", "File unavailable");
    if (this.storageError)
      return this.tr("خطای ذخیرهٔ پیش‌نویس", "Draft not saved");
    if (doc.writing || this.pending) return this.tr("در حال ذخیره…", "Saving…");
    if (!doc.draft.file) return this.tr("پیش‌نویس ذخیره شد", "Draft saved");
    return doc.dirty
      ? this.tr("فقط پیش‌نویس ذخیره شد", "Draft only")
      : this.tr("فایل ذخیره شد", "File saved");
  }
  private remember() {
    const tab = this.current;
    if (!tab || tab.host.comparison) return;
    tab.doc.draft.scroll = window.scrollY;
    const source = tab.panel.querySelector(
      "textarea.markdown-editor",
    ) as HTMLTextAreaElement | null;
    if (source)
      tab.doc.draft.selection = [source.selectionStart, source.selectionEnd];
  }
  changed() {
    this.pending = true;
    this.generation++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 420);
    this.refresh();
  }
  async flush() {
    clearTimeout(this.timer);
    this.remember();
    const generation = this.generation;
    const draft = this.current.doc.draft;
    const session: Session = {
      auto: this.auto,
      active: this.active,
      closed: this.closed,
      tabs: this.tabs
        .filter((t) => !t.host.comparison)
        .map((t) => ({ ...t.doc.draft })),
      order: this.tabs.map((t) => t.id),
      reviews: this.tabs
        .filter((t) => t.host.comparison)
        .map((t) => ({
          id: t.id,
          target: t.doc.draft.id,
          source: t.other?.draft.id,
          disk: t.disk,
          sample:
            t.sample !== undefined
              ? { name: t.host.comparison!.documents!.original, text: t.sample }
              : undefined,
        })),
    };
    try {
      this.base.persistDraft?.({
        markdown: draft.markdown,
        settings: draft.settings,
      });
    } catch {
      /* IndexedDB is authoritative for multi-document recovery. */
    }
    try {
      await storeSession(session);
      this.storageError = false;
    } catch {
      this.storageError = true;
    }
    if (generation === this.generation) this.pending = false;
    this.refresh();
  }
  start() {
    const check = () => {
      if (!document.hidden)
        for (const t of this.tabs) if (!t.host.comparison) void t.doc.check();
    };
    const hide = () => {
      if (document.hidden) void this.flush();
      else check();
    };
    const flush = () => void this.flush();
    const timer = setInterval(check, 2000);
    window.addEventListener("focus", check);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    const unhook = this.files.launches((f) => this.accept(f));
    for (const t of this.tabs) t.doc.resume();
    check();
    this.changed();
    return () => {
      clearTimeout(this.timer);
      clearInterval(timer);
      unhook();
      window.removeEventListener("focus", check);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
      for (const t of this.tabs) t.doc.dispose();
    };
  }
  activate(key: string) {
    if (!this.tabs.some((t) => t.id === key)) return;
    if (this.active !== key) this.remember();
    this.active = key;
    const tab = this.current;
    if (tab.host.comparison) {
      tab.host.initial = {
        markdown: tab.doc.draft.markdown,
        dirty: tab.doc.dirty,
        settings: tab.doc.draft.settings,
      };
      tab.host.comparison.other =
        tab.other?.draft.markdown ??
        (tab.disk ? (tab.doc.conflict ?? tab.doc.draft.base) : tab.sample) ??
        "";
    }
    this.problem = "";
    this.changed();
    void this.current.doc.check();
  }
  create(text = "", name = this.tr("یادداشت تازه", "New note")) {
    if (text.length > MAX_MARKDOWN_LENGTH) {
      this.failure(new RangeError());
      return;
    }
    const settings = {
      ...defaultSettings,
      title: name.replace(/\.(md|markdown|txt)$/i, "").slice(0, 90),
    };
    this.activate(this.attach(this.draft(text, settings)).id);
  }
  close(key: string, others = false) {
    const target = this.tabs.find((t) => t.id === key);
    if (!target) return;
    const closing = this.tabs.filter((t) =>
      others
        ? t !== target &&
          t.doc !== target.doc &&
          t.doc !== target.other &&
          !t.doc.draft.pinned
        : t === target,
    );
    const docs = closing.filter((t) => !t.host.comparison).map((t) => t.doc);
    if (docs.some((d) => d.writing || d.composing)) {
      this.problem = this.tr(
        "تا پایان ذخیره یا تایپ صبر کن.",
        "Wait for saving or typing to finish.",
      );
      this.refresh();
      return;
    }
    if (
      docs.some((d) => d.dirty && (d.draft.file || d.draft.markdown)) &&
      !window.confirm(
        this.tr(
          "زبانهٔ دارای تغییرات ذخیره‌نشده بسته شود؟ فقط آخرین زبانهٔ بسته‌شده قابل بازیابی است.",
          "Close unsaved tabs? Only the last closed document can be reopened.",
        ),
      )
    )
      return;
    this.remember();
    const index = this.tabs.indexOf(this.current);
    for (const doc of docs) {
      doc.dispose();
      this.closed = doc.draft;
      if (this.selected === doc.draft.id) this.selected = "";
    }
    this.tabs = this.tabs.filter(
      (t) =>
        !closing.includes(t) &&
        !docs.includes(t.doc) &&
        (!t.other || !docs.includes(t.other)),
    );
    if (!this.tabs.length) {
      this.create();
      return;
    }
    if (!this.current)
      this.activate(this.tabs[Math.min(index, this.tabs.length - 1)].id);
    this.changed();
  }
  async reopen() {
    const draft = this.closed;
    if (!draft) return;
    this.closed = undefined;
    if (draft.file) {
      const existing = await this.find(draft.file);
      if (existing) {
        if (draft.markdown === existing.doc.draft.markdown)
          return this.activate(existing.id);
        draft.file = undefined;
        draft.base = undefined;
      }
    }
    const tab = this.attach(draft);
    this.activate(tab.id);
    tab.doc.resume();
  }
  reorder(a: string, b: string) {
    const tab = this.tabs.find((t) => t.id === a),
      to = this.tabs.findIndex((t) => t.id === b);
    if (!tab || to < 0) return;
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    this.tabs.splice(to, 0, tab);
    this.sort();
  }
  sort() {
    this.tabs.sort(
      (a, b) =>
        Number(!b.host.comparison && b.doc.draft.pinned) -
        Number(!a.host.comparison && a.doc.draft.pinned),
    );
    this.changed();
  }
  setAuto(value: boolean) {
    this.auto = value;
    for (const t of this.tabs) t.doc.schedule();
    this.changed();
  }
  failure(error: unknown) {
    if (abort(error)) return;
    this.problem =
      error instanceof RangeError
        ? this.tr(
            "سند از حد ۵۰۰ هزار نویسه بزرگ‌تر است.",
            "Document exceeds 500,000 characters.",
          )
        : this.tr(
            "دسترسی به فایل ممکن نشد. مجوز فایل را بررسی کن.",
            "File unavailable. Check file permissions.",
          );
    this.refresh();
  }
  private async find(file: Binding) {
    for (const t of this.tabs)
      if (
        !t.host.comparison &&
        t.doc.draft.file &&
        (await this.files.same(t.doc.draft.file, file))
      )
        return t;
  }
  async pick() {
    try {
      const file = await this.files.pick();
      if (file) await this.accept(file);
    } catch (error) {
      this.failure(error);
    }
  }
  accept(file: Binding) {
    this.accepting = this.accepting
      .then(async () => {
        const tab = await this.find(file);
        if (tab) {
          tab.doc.draft.file = file;
          tab.doc.issue = undefined;
          this.activate(tab.id);
          tab.doc.schedule();
          return;
        }
        const text = await this.files.read(file);
        if (text.length > MAX_MARKDOWN_LENGTH) throw new RangeError();
        const draft = this.draft(text, {
          ...defaultSettings,
          title: file.name.replace(/\.(md|markdown|txt)$/i, "").slice(0, 90),
        });
        draft.file = file;
        draft.base = text;
        this.activate(this.attach(draft).id);
      })
      .catch((e) => this.failure(e));
    return this.accepting;
  }
  async save(doc: WorkspaceDocument, as = false) {
    try {
      if (doc.draft.file && !as) {
        if (doc.conflict !== undefined) return this.reviewDisk(doc);
        await doc.save(true);
        return;
      }
      const name =
        doc.draft.settings.title.replace(/[\\/:*?"<>|]/g, "_") + ".md";
      const file = await this.files.pick(name);
      if (!file) {
        if (this.base.kind === "web" && !("showSaveFilePicker" in window))
          this.files.download(name, doc.draft.markdown);
        return;
      }
      const existing = await this.find(file);
      if (existing) {
        if (existing.doc === doc && doc.conflict === undefined)
          return doc.save(true);
        this.problem = this.tr(
          "این فایل باز است. نام دیگری انتخاب کن.",
          "File already open. Choose another name.",
        );
        this.refresh();
        return;
      }
      await doc.save(true, false, file);
    } catch (e) {
      this.failure(e);
    }
  }
  reviewDisk(doc: WorkspaceDocument) {
    if (doc.conflict !== undefined)
      this.compare(
        doc,
        undefined,
        { name: this.tr("روی دیسک", "Disk"), text: doc.conflict },
        true,
      );
  }
  compare(
    doc: WorkspaceDocument,
    other?: WorkspaceDocument,
    sample?: { name: string; text: string },
    disk = false,
    restoreId?: string,
  ) {
    if (other === doc || (!other && !sample)) return;
    const existing = this.tabs.find(
      (t) =>
        t.doc === doc &&
        t.other === other &&
        t.host.comparison &&
        t.disk === disk &&
        (disk || t.sample === sample?.text),
    );
    if (existing) {
      if (!restoreId) this.activate(existing.id);
      return;
    }
    const parent = this.tabs.find((t) => t.id === doc.draft.id)!;
    const original = () =>
      other?.draft.markdown ??
      (disk ? (doc.conflict ?? doc.draft.base) : sample?.text) ??
      "";
    const pair = (): DocumentComparison => ({
      side: "modified",
      singleTab: true,
      staged: false,
      other: original(),
      documents: {
        original: other ? title(other) : sample!.name,
        modified: title(doc),
        canApplyOriginal: !!other,
      },
    });
    const navigation = new Set<(n: number) => void>();
    let last = doc;
    const host: EditorHost = {
      ...parent.host,
      initial: {
        markdown: doc.draft.markdown,
        settings: doc.draft.settings,
        dirty: doc.dirty,
      },
      comparison: pair(),
      subscribeComparison: (fn) =>
        other
          ? other.subscribe(() => fn(pair()))
          : disk
            ? doc.observeDisk(() => fn(pair()))
            : () => {},
      command: (name) => {
        if (name === "undo" || name === "redo") last.history(name === "redo");
        else parent.host.command?.(name);
      },
      documentChanged: (text) => {
        last = doc;
        doc.edit(text);
        doc.listeners.forEach((fn) => fn({ markdown: text, dirty: doc.dirty }));
      },
      applyModified: (before, after, expected) => {
        if (before === doc.draft.markdown && original() === expected) {
          last = doc;
          doc.edit(after, true);
        }
      },
      applyOriginal: (before, after, expected) => {
        if (
          other &&
          before === other.draft.markdown &&
          doc.draft.markdown === expected
        ) {
          last = other;
          other.edit(after, true);
        }
      },
      navigateComparison: (n) => navigation.forEach((fn) => fn(n)),
      subscribeComparisonNavigation: (fn) => {
        navigation.add(fn);
        return () => {
          navigation.delete(fn);
        };
      },
    };
    const tab = {
      id: restoreId ?? id(),
      host,
      doc,
      other,
      sample: sample?.text,
      disk,
      panel: document.createElement("div"),
    };
    this.tabs.push(tab);
    if (!restoreId) {
      this.selected = "";
      this.activate(tab.id);
    }
  }
}
