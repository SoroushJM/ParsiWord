import { isTauri } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeFile } from "@tauri-apps/plugin-fs";
import type { WorkspaceFiles, Binding } from "@parsiword/core/ui";
import { saveMarkdown } from "./files";

type Picker = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
  }) => Promise<FileSystemFileHandle>;
  showOpenFilePicker?: (options: {
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle[]>;
  launchQueue?: {
    setConsumer(
      callback: (params: { files?: FileSystemHandle[] }) => void,
    ): void;
  };
};
const browser = globalThis as unknown as Picker;
const bind = (handle: FileSystemFileHandle): Binding => ({
  name: handle.name,
  handle,
});
export const workspaceFiles: WorkspaceFiles = {
  async pick(saveAs) {
    if (isTauri()) {
      const filters = [
        // Android's MIME map may not define a mapping for either Markdown suffix.
        {
          name: "Markdown",
          extensions: /Android/i.test(navigator.userAgent)
            ? ["text/markdown", "text/plain"]
            : ["md", "markdown", "txt"],
        },
      ];
      const path =
        saveAs !== undefined
          ? await save({ defaultPath: saveAs, filters })
          : await open({
              multiple: false,
              directory: false,
              fileAccessMode: "scoped",
              filters,
            });
      if (!path) return null;
      const name = path.replace(/\\/g, "/").split("/").pop() || "Document.md";
      try {
        return { path, name: decodeURIComponent(name) };
      } catch {
        return { path, name };
      }
    }
    if (saveAs !== undefined) {
      if (!browser.showSaveFilePicker) return null;
      return bind(await browser.showSaveFilePicker({ suggestedName: saveAs }));
    }
    if (!browser.showOpenFilePicker) return null;
    const [file] = await browser.showOpenFilePicker({
      types: [
        {
          description: "Markdown",
          accept: { "text/plain": [".md", ".markdown", ".txt"] },
        },
      ],
    });
    return file ? bind(file) : null;
  },
  async same(a, b) {
    if (a.handle && b.handle) return a.handle.isSameEntry(b.handle);
    return !!a.path && a.path === b.path;
  },
  async authorize(file) {
    if (!file.handle) return;
    const h = file.handle as FileSystemFileHandle & {
      requestPermission?: (p: { mode: string }) => Promise<string>;
    };
    if (
      h.requestPermission &&
      (await h.requestPermission({ mode: "readwrite" })) !== "granted"
    )
      throw new DOMException("Permission denied", "NotAllowedError");
  },
  async read(file) {
    if (file.handle) {
      const f = await file.handle.getFile();
      if (f.size > 2000000) throw new RangeError();
      return f.text();
    }
    if (!file.path || !isTauri()) throw new Error("Missing file");
    return readTextFile(file.path);
  },
  async write(file, text) {
    if (file.handle) {
      const stream = await file.handle.createWritable();
      try {
        await stream.write(text);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
      }
    } else if (file.path && isTauri())
      await writeFile(file.path, new TextEncoder().encode(text));
    else throw new Error("Missing file");
  },
  launches(accept) {
    if (!browser.launchQueue || isTauri()) return () => {};
    let queue = Promise.resolve();
    browser.launchQueue.setConsumer(({ files }) => {
      for (const file of files ?? [])
        if (file.kind === "file" && /\.(md|markdown)$/i.test(file.name))
          queue = queue
            .then(() => accept(bind(file as FileSystemFileHandle)))
            .catch(console.error);
    });
    return () => browser.launchQueue?.setConsumer(() => {});
  },
  download(name, text) {
    void saveMarkdown(text, name);
  },
};
