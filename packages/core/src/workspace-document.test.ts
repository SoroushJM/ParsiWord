import { describe, expect, it, vi } from "vitest";
import { WorkspaceDocument } from "./workspace-document";
import { applyChange } from "./apply-change";
import { compareMarkdown } from "./markdown-diff";
import { defaultSettings } from "./document-model";
import type { WorkspaceFiles } from "./workspace-files";

function setup() {
  let disk = "base";
  const files: WorkspaceFiles = {
    pick: async () => null,
    authorize: async () => {},
    same: async () => true,
    read: async () => disk,
    write: async (_, text) => {
      disk = text;
    },
    launches: () => () => {},
    download: () => {},
  };
  const doc = new WorkspaceDocument(
    {
      id: "1",
      pinned: false,
      file: { name: "a" },
      mode: "combined",
      settings: defaultSettings,
      scroll: 0,
      markdown: disk,
      base: disk,
    },
    files,
    () => {},
    () => true,
  );
  return { doc, files, disk: () => disk, set: (next: string) => (disk = next) };
}
describe("disk version checks", () => {
  it("reloads clean text and blocks stale overwrites including during confirmation", async () => {
    const { doc, set, disk } = setup();
    set("fresh");
    await doc.check();
    expect(doc.draft.markdown).toBe("fresh");
    doc.edit("local");
    set("other");
    await doc.save();
    expect(doc.conflict).toBe("other");
    set("");
    await doc.save(true, true);
    expect(doc.conflict).toBe("");
    expect(disk()).toBe("");
    await doc.save(true, true);
    expect(disk()).toBe("local");
    expect(doc.dirty).toBe(false);
  });
  it("keeps local edits across failed writes and composing", async () => {
    const { doc, files, disk } = setup();
    doc.composing = true;
    doc.edit("draft");
    await doc.save();
    expect(disk()).toBe("base");
    doc.composing = false;
    files.write = async () => {
      throw new Error();
    };
    await doc.save();
    expect(doc.issue).toBe("write");
    expect(doc.dirty).toBe(true);
    expect(doc.draft.markdown).toBe("draft");
  });
  it("queues a second save for edits arriving mid-write", async () => {
    vi.useFakeTimers();
    try {
      const { doc, files, disk } = setup(),
        write = files.write;
      files.write = async (f, text) => {
        if (text === "1") doc.edit("2");
        await write(f, text);
      };
      doc.edit("1");
      await doc.save();
      expect(doc.dirty).toBe(true);
      await vi.advanceTimersByTimeAsync(800);
      expect(disk()).toBe("2");
      expect(doc.dirty).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("apply exactly one hunk", () => {
  for (const [a, b] of [
    ["a\nx\n\nb", "a\n\nb"],
    ["a", "a\nb"],
    ["a", "a\n"],
    ["a\n", "a\n\nb"],
    ["a\nb", "a\nx\nb"],
    ["a\nx\nz", "a\nb\nz"],
    ["a", ""],
    ["", "b"],
    ["a\n\nb", "a\nb"],
    ["a\r\nb", "a\r\nx"],
  ]) {
    it(JSON.stringify([a, b]), () => {
      const [change] = compareMarkdown(a, b).hunks;
      expect(applyChange(a, b, change, "modified")).toBe(a);
      expect(applyChange(a, b, change, "original")).toBe(b);
    });
  }
});
