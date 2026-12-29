import type { Binding, WorkspaceFiles } from "./workspace-files";
import type { Draft } from "./workspace-store";
import type { DocumentSnapshot } from "./host";
import { MAX_MARKDOWN_LENGTH } from "./document-limits";

export type Problem = "access" | "size" | "write" | "duplicate";
export class WorkspaceDocument {
  listeners = new Set<(s: DocumentSnapshot) => void>();
  conflict?: string;
  issue?: Problem;
  writing = false;
  composing = false;
  private timer?: ReturnType<typeof setTimeout>;
  private reading = false;
  private revision = 0;
  private past: string[] = [];
  private future: string[] = [];
  private last = 0;
  private origin = "";
  private active = true;
  constructor(
    public draft: Draft,
    private files: WorkspaceFiles,
    private changed: () => void,
    private automatic: () => boolean,
  ) {}
  get dirty() {
    return this.draft.base !== this.draft.markdown;
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  private diskListeners = new Set<() => void>();
  observeDisk = (listener: () => void) => {
    this.diskListeners.add(listener);
    return () => {
      this.diskListeners.delete(listener);
    };
  };
  private notifyDisk() {
    for (const fn of this.diskListeners) fn();
  }
  private publish() {
    for (const listener of this.listeners)
      listener({ markdown: this.draft.markdown, dirty: this.dirty });
  }
  subscribe = (listener: (s: DocumentSnapshot) => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private record(text: string) {
    this.past.push(text);
    if (
      this.past.length >
      Math.min(100, Math.max(4, Math.floor(4000000 / Math.max(1, text.length))))
    )
      this.past.shift();
  }
  edit(text: string, step = false, origin = "") {
    if (text === this.draft.markdown) return;
    if (
      text.length > MAX_MARKDOWN_LENGTH &&
      text.length >= this.draft.markdown.length
    ) {
      this.issue = "size";
      this.changed();
      return;
    }
    const now = Date.now();
    if (
      step ||
      this.origin !== origin ||
      now - this.last > 600 ||
      !this.past.length
    )
      this.record(this.draft.markdown);
    this.origin = origin;
    this.last = step ? 0 : now;
    this.future = [];
    this.update(text);
    if (step) this.publish();
  }
  history(redo: boolean) {
    const next = (redo ? this.future : this.past).pop();
    if (next === undefined) return;
    if (redo) this.record(this.draft.markdown);
    else this.future.push(this.draft.markdown);
    this.last = 0;
    this.update(next);
    this.publish();
  }
  private update(text: string) {
    this.revision++;
    this.draft.markdown = text;
    if (this.issue === "size" && text.length <= MAX_MARKDOWN_LENGTH)
      this.issue = undefined;
    this.schedule();
    this.changed();
  }
  schedule() {
    clearTimeout(this.timer);
    if (
      this.active &&
      this.automatic() &&
      this.dirty &&
      this.draft.file &&
      !this.writing &&
      !this.composing &&
      !this.issue &&
      this.conflict === undefined
    )
      this.timer = setTimeout(() => void this.save(), 700);
  }
  dispose() {
    this.active = false;
    clearTimeout(this.timer);
  }
  resume() {
    this.active = true;
    this.schedule();
  }
  private async read(file: Binding) {
    const text = await this.files.read(file);
    if (text.length > MAX_MARKDOWN_LENGTH) throw new RangeError();
    return text;
  }
  private load(text: string) {
    this.issue = undefined;
    this.conflict = undefined;
    this.draft.base = text;
    this.last = 0;
    this.past = [];
    this.future = [];
    this.update(text);
    this.publish();
    this.notifyDisk();
  }
  useDisk() {
    if (this.conflict !== undefined) this.load(this.conflict);
  }
  async check() {
    const { file } = this.draft;
    if (!file || this.writing || this.reading || this.composing || !this.active)
      return;
    const version = this.revision;
    this.reading = true;
    try {
      const disk = await this.read(file);
      if (
        this.writing ||
        this.draft.file !== file ||
        version !== this.revision ||
        this.composing ||
        !this.active
      )
        return;
      if (disk === this.draft.markdown) {
        if (this.dirty || this.conflict !== undefined || this.issue) {
          this.draft.base = disk;
          this.conflict = undefined;
          this.issue = undefined;
          this.changed();
          this.notifyDisk();
        }
      } else if (disk !== this.draft.base) {
        if (!this.dirty) this.load(disk);
        else if (disk !== this.conflict) {
          this.conflict = disk;
          this.schedule();
          this.changed();
          this.notifyDisk();
        }
      } else if (this.conflict !== undefined) {
        this.conflict = undefined;
        this.schedule();
        this.changed();
        this.notifyDisk();
      }
    } catch (error) {
      if (!this.issue && version === this.revision) {
        this.issue = error instanceof RangeError ? "size" : "access";
        this.changed();
      }
    } finally {
      this.reading = false;
    }
  }
  // Recheck the version *after* permissions are granted, including explicit conflict resolution.
  async save(manual = false, overwrite = false, destination?: Binding) {
    const file = destination ?? this.draft.file;
    if (!file || this.writing || this.composing || !this.active) return;
    if (!destination && !overwrite && this.conflict !== undefined) return;
    const expected = overwrite ? this.conflict : this.draft.base;
    clearTimeout(this.timer);
    this.writing = true;
    this.revision++;
    this.changed();
    try {
      if (manual) await this.files.authorize(file);
      if (!destination) {
        const disk = await this.read(file);
        if (disk !== expected && disk !== this.draft.markdown) {
          if (!this.dirty) this.load(disk);
          else this.conflict = disk;
          return;
        }
      }
      if (!this.active || this.composing || (!manual && !this.automatic()))
        return;
      if (!destination && !this.dirty && !overwrite) {
        this.issue = undefined;
        return;
      }
      const text = this.draft.markdown;
      await this.files.write(file, text);
      this.draft.file = file;
      this.draft.base = text;
      this.conflict = undefined;
      this.issue = undefined;
    } catch (error) {
      this.issue =
        error instanceof RangeError
          ? "size"
          : error instanceof DOMException && error.name === "NotAllowedError"
            ? "access"
            : "write";
    } finally {
      this.writing = false;
      this.revision++;
      this.changed();
      this.notifyDisk();
      this.schedule();
    }
  }
}
