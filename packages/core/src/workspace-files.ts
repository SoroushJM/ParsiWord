/** Only the platform adapter holds browser handles and native paths. */
export type Binding = {
  name: string;
  handle?: FileSystemFileHandle;
  path?: string;
};
export interface WorkspaceFiles {
  pick(saveAs?: string): Promise<Binding | null>;
  same(a: Binding, b: Binding): Promise<boolean>;
  read(file: Binding): Promise<string>;
  authorize(file: Binding): Promise<void>;
  write(file: Binding, text: string): Promise<void>;
  launches(accept: (file: Binding) => Promise<void>): () => void;
  download(name: string, text: string): void;
}
