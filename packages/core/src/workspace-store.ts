import type { Binding } from "./workspace-files";
import type { ExportSettings } from "./document-model";
import type { DocumentViewMode } from "./host";

export interface Draft {
  id: string;
  markdown: string;
  settings: ExportSettings;
  file?: Binding;
  base?: string;
  pinned: boolean;
  mode: DocumentViewMode;
  scroll: number;
  selection?: [number, number];
}
export type Review = {
  id: string;
  target: string;
  source?: string;
  sample?: { name: string; text: string };
  disk?: boolean;
};
export type Session = {
  active: string;
  auto: boolean;
  tabs: Draft[];
  closed?: Draft;
  reviews?: Review[];
  order?: string[];
};
let database: Promise<IDBDatabase> | undefined;
function connect() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("parsiword-workspace", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("session");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  }));
}
export async function restoreSession(): Promise<Session | undefined> {
  const db = await connect();
  return new Promise((resolve, reject) => {
    const request = db
      .transaction("session")
      .objectStore("session")
      .get("current");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
// Structured clone preserves file handles. Commit tab order, snapshots and bindings together.
export async function storeSession(value: Session) {
  const db = await connect();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction("session", "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore("session").put(value, "current");
  });
}
