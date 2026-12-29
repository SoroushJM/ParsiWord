import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  minimalChange,
  rebaseText,
  canApplyMarkdown,
  MAX_MARKDOWN_LENGTH,
  normalizeSettings,
  isRecord,
  isClientMessage,
  isAppearanceSettings,
  defaultAppearance,
  externalLinkUrl,
  PendingDocument,
  ParsiWordError,
  getErrorCode,
  type SyncSnapshot,
  type DocumentViewMode,
  type DocumentComparison,
} from "@parsiword/core/host";

const viewType = "parsiword.markdown";
const comparisonViewType = `${viewType}.diff`;
const markdownEditorPattern =
  "*.{md,markdown,mdown,mkd,mkdn,mdwn,markdn,mdtxt,mdtext}";
type Session = {
  document: vscode.TextDocument;
  panel: vscode.WebviewPanel;
  ready: boolean;
  client: string;
  journal: PendingDocument;
  comparison?: DocumentComparison;
  original?: vscode.TextDocument;
  comparisonSide?: "original" | "modified";
};
type GitRepository = {
  rootUri: vscode.Uri;
  state: {
    indexChanges: { uri: vscode.Uri; originalUri?: vscode.Uri }[];
    workingTreeChanges: { uri: vscode.Uri; originalUri?: vscode.Uri }[];
  };
};
type GitApi = {
  getRepository(uri: vscode.Uri): GitRepository | null;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
};

export function activate(context: vscode.ExtensionContext) {
  const sessions = new Set<Session>();
  const storedAppearance = () => {
    const value = vscode.workspace
      .getConfiguration("parsiword")
      .get("appearance");
    return isAppearanceSettings(value) ? value : defaultAppearance();
  };
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("parsiword.appearance"))
        for (const session of sessions)
          if (session.ready)
            void session.panel.webview.postMessage({
              type: "appearance",
              appearance: storedAppearance(),
            });
    }),
  );
  const applying = new Set<string>();
  const queues = new Map<string, Promise<void>>();
  const comparisonRequests = new Map<string, vscode.Uri>();
  let selectedForComparison: vscode.Uri | undefined;
  const sampleScheme = "parsiword-sample";
  const samples = new Map<string, string>();
  const selectForComparison = (uri?: vscode.Uri) => {
    selectedForComparison = uri;
    return vscode.commands.executeCommand(
      "setContext",
      "parsiword.selectedCompare",
      !!uri,
    );
  };
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(sampleScheme, {
      provideTextDocumentContent(uri) {
        return samples.get(uri.toString());
      },
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === sampleScheme) samples.delete(doc.uri.toString());
      if (
        doc.isUntitled &&
        doc.uri.toString() === selectedForComparison?.toString()
      )
        void selectForComparison(undefined);
    }),
  );
  const promotingTabs = new Set<vscode.Tab>();
  const promotingComparisons = new Set<string>();
  const isComparisonTab = (tab: vscode.Tab) =>
    tab.input instanceof vscode.TabInputCustom &&
    tab.input.viewType === comparisonViewType;
  const ownsComparisonTab = (
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
  ) => {
    const tab = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === panel.viewColumn,
    )?.activeTab;
    return (
      tab?.input instanceof vscode.TabInputCustom &&
      tab.input.viewType === comparisonViewType &&
      tab.input.uri.toString() === document.uri.toString()
    );
  };
  let active: Session | undefined;
  let focused: Session | undefined;
  const current = (uri?: vscode.Uri) =>
    uri ??
    (active?.panel.active
      ? active.document.uri
      : vscode.window.activeTextEditor?.document.uri) ??
    active?.document.uri;
  const lineEnding = (document: vscode.TextDocument) =>
    document.eol === vscode.EndOfLine.CRLF
      ? ("\r\n" as const)
      : ("\n" as const);
  const readOnly = (document: Pick<vscode.TextDocument, "uri">) =>
    !["file", "untitled"].includes(document.uri.scheme);
  const localUri = (uri: vscode.Uri): vscode.Uri | undefined => {
    if (uri.scheme === "file") return uri;
    if (uri.scheme === "git") {
      try {
        const path = JSON.parse(uri.query).path;
        if (typeof path === "string") return vscode.Uri.file(path);
      } catch {
        /* Invalid revision has no local image base. */
      }
    }
    return undefined;
  };
  const imageRoots = (session: Pick<Session, "document" | "original">) => {
    const documents = [session.document.uri, session.original?.uri]
      .filter((uri): uri is vscode.Uri => !!uri)
      .map(localUri)
      .filter((uri): uri is vscode.Uri => !!uri);
    return [
      ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri),
      ...documents.map((uri) => vscode.Uri.file(dirname(uri.fsPath))),
    ];
  };
  const configureResources = (session: Session) => {
    session.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(context.extensionUri, "dist/webview"),
        ...imageRoots(session),
      ],
    };
  };
  const imageResource = async (
    session: Session,
    source: string,
    baseUri?: string,
  ): Promise<vscode.Uri | string | null> => {
    if (source !== source.trim() || /[\u0000-\u001f\u007f]/.test(source))
      return null;
    if (
      baseUri &&
      baseUri !== session.document.uri.toString() &&
      baseUri !== session.original?.uri.toString()
    )
      return null;
    const base = localUri(
      baseUri && session.original && baseUri === session.original.uri.toString()
        ? session.original.uri
        : session.document.uri,
    );
    let uri: vscode.Uri;
    try {
      if (isAbsolute(source)) uri = vscode.Uri.file(source);
      else if (/^https:/i.test(source)) {
        const remote = new URL(source);
        return remote.username || remote.password ? null : remote.toString();
      } else if (
        /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(source)
      )
        return source;
      else if (/^[a-z][a-z\d+.-]*:/i.test(source))
        uri = vscode.Uri.parse(source, true);
      else {
        if (!base) return null;
        uri = vscode.Uri.parse(
          new URL(source, base.toString()).toString(),
          true,
        );
      }
      if (uri.scheme !== "file") return null;
      if (
        !imageRoots(session).some((root) => {
          if (root.scheme !== "file") return false;
          const path = relative(root.fsPath, uri.fsPath);
          return (
            path === "" ||
            (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
          );
        })
      )
        return null;
      const stat = await vscode.workspace.fs.stat(
        uri.with({ query: "", fragment: "" }),
      );
      if (!(stat.type & vscode.FileType.File)) return null;
      return uri.with({ query: "", fragment: "" });
    } catch {
      return null;
    }
  };
  const imageUri = async (
    session: Session,
    source: string,
    baseUri?: string,
  ): Promise<string | null> => {
    const resource = await imageResource(session, source, baseUri);
    return typeof resource === "string" || resource === null
      ? resource
      : session.panel.webview.asWebviewUri(resource).toString();
  };
  const imageBytes = async (
    session: Session,
    source: string,
    baseUri?: string,
  ): Promise<{ bytes: number[]; mimeType?: string }> => {
    const resource = await imageResource(session, source, baseUri);
    if (!resource) throw new ParsiWordError("IMAGE_EXPORT_FAILED");
    const limit = 8 * 1024 * 1024;
    if (typeof resource !== "string") {
      const stat = await vscode.workspace.fs.stat(resource);
      if (stat.size > limit) throw new ParsiWordError("IMAGE_EXPORT_TOO_LARGE");
      const bytes = await vscode.workspace.fs.readFile(resource);
      if (bytes.byteLength > limit)
        throw new ParsiWordError("IMAGE_EXPORT_TOO_LARGE");
      return { bytes: Array.from(bytes) };
    }
    // Online images are read by the extension, then decoded locally in the
    // webview. No proxy server, authentication cookie or webview CSP exception.
    let url = new URL(resource);
    const signal = AbortSignal.timeout(25_000);
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (url.protocol !== "https:" || url.username || url.password)
        throw new ParsiWordError("IMAGE_EXPORT_FAILED");
      const response = await fetch(url, {
        redirect: "manual",
        credentials: "omit",
        signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location || redirects === 3)
          throw new ParsiWordError("IMAGE_EXPORT_FAILED");
        url = new URL(location, url);
        continue;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new ParsiWordError("IMAGE_EXPORT_FAILED");
      }
      if (Number(response.headers.get("content-length") || 0) > limit) {
        await response.body.cancel();
        throw new ParsiWordError("IMAGE_EXPORT_TOO_LARGE");
      }
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > limit)
            throw new ParsiWordError("IMAGE_EXPORT_TOO_LARGE");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return {
        bytes: Array.from(bytes),
        mimeType: response.headers.get("content-type")?.split(";")[0],
      };
    }
    throw new ParsiWordError("IMAGE_EXPORT_FAILED");
  };
  const gitRef = (uri: vscode.Uri): string | undefined => {
    if (uri.scheme !== "git") return;
    try {
      const ref = JSON.parse(uri.query).ref;
      return typeof ref === "string" ? ref : undefined;
    } catch {
      return;
    }
  };
  const shortRef = (uri: vscode.Uri) => {
    const ref = gitRef(uri);
    return ref
      ? ref.replace(/^([a-f\d]{8})[a-f\d]+/i, "$1")
      : basename(uri.path);
  };
  const isStagedPair = (original: vscode.Uri, modified: vscode.Uri) =>
    gitRef(original) === "HEAD" && gitRef(modified) === "~";
  const revisionLabels = (original: vscode.Uri, modified: vscode.Uri) =>
    readOnly({ uri: modified }) && !isStagedPair(original, modified)
      ? { original: shortRef(original), modified: shortRef(modified) }
      : undefined;
  const documentLabels = (original: vscode.Uri, modified: vscode.Uri) => {
    const name =
      basename(original.path) === basename(modified.path)
        ? (uri: vscode.Uri) => vscode.workspace.asRelativePath(uri, true)
        : (uri: vscode.Uri) => basename(uri.path);
    return { original: name(original), modified: name(modified) };
  };
  const comparisonTitle = (original: vscode.Uri, modified: vscode.Uri) => {
    if (original.scheme !== "git") {
      const labels = documentLabels(original, modified);
      return labels.original + " ↔ " + labels.modified;
    }
    return `${basename(modified.path)} (${
      revisionLabels(original, modified)
        ? `${shortRef(original)} ↔ ${shortRef(modified)}`
        : isStagedPair(original, modified)
          ? "Staged Diff"
          : "Working Tree Diff"
    })`;
  };
  const legacyPair = (
    panes: Session[],
    tab: vscode.Tab,
  ): [Session, Session] | undefined => {
    // Stable VS Code reports a legacy custom-editor diff as an unknown tab
    // input. Require exactly two panes in that tab's group; ordinary editors
    // and the explicitly requested native TextDiff must never be promoted.
    if (tab.input !== undefined || panes.length !== 2) return;
    const [first, second] = panes;
    for (const [original, modified] of [
      [first, second],
      [second, first],
    ] as const) {
      if (
        original.document.uri.scheme === "git" &&
        (modified.document.uri.scheme === "file" ||
          isStagedPair(original.document.uri, modified.document.uri))
      )
        return [original, modified];
    }
    // Git Timeline supplies "file (old hash) ↔ file (new hash)". Both URIs
    // are read-only Git revisions, so neither scheme nor resolve order tells
    // us which is original. Match the two refs in the tab title instead of
    // guessing from asynchronous webview creation or sorting commit hashes.
    const refs = [...tab.label.matchAll(/\(([a-f\d]{7,40}(?:\^)?)\)/gi)].map(
      (match) => match[1].toLowerCase(),
    );
    if (refs.length !== 2 || refs[0] === refs[1]) return;
    const matches = (session: Session, label: string) => {
      const ref = gitRef(session.document.uri)?.toLowerCase();
      return (
        !!ref &&
        ref.endsWith("^") === label.endsWith("^") &&
        ref.replace(/\^$/, "").startsWith(label.replace(/\^$/, ""))
      );
    };
    const original = panes.find((pane) => matches(pane, refs[0]));
    const modified = panes.find((pane) => matches(pane, refs[1]));
    return original && modified && original !== modified
      ? [original, modified]
      : undefined;
  };
  // Native browser inputs use LF. Keep that UI representation stable while
  // applying minimal edits and exporting with the TextDocument's actual EOL.
  const snapshot = (document: vscode.TextDocument): SyncSnapshot => ({
    text: document.getText().replace(/\r\n/g, "\n"),
    version: document.version,
    dirty: document.isDirty,
    eol: lineEnding(document),
  });
  // One ordinary CustomTextEditor owns the modified TextDocument and its native
  // history. Both comparison panes live inside that one webview, so closing or
  // moving the tab moves the comparison as a whole. No proposed diff API or
  // hidden native editor is needed to route Undo to the real document.
  const openComparison = async (
    original: vscode.Uri,
    modified: vscode.Uri,
    column = vscode.window.tabGroups.activeTabGroup.viewColumn,
    legacyTab?: vscode.Tab,
  ) => {
    // Opening a replacement can activate its tab before the legacy panes are
    // disposed. Deduplicate that automatic promotion by destination as well
    // as Tab identity; an explicit user command must still run normally.
    const promotionKey = JSON.stringify([modified.toString(), column]);
    if (
      legacyTab &&
      (isComparisonTab(legacyTab) ||
        promotingTabs.has(legacyTab) ||
        promotingComparisons.has(promotionKey))
    )
      return;
    if (legacyTab) {
      promotingTabs.add(legacyTab);
      promotingComparisons.add(promotionKey);
    }
    try {
      const originalDocument =
        await vscode.workspace.openTextDocument(original);
      if (!readOnly(originalDocument)) {
        await preserveAll(originalDocument);
        if (originalDocument.getText().length > MAX_MARKDOWN_LENGTH)
          throw new ParsiWordError("FILE_TOO_LARGE");
      }
      comparisonRequests.set(modified.toString(), original);
      await context.workspaceState.update(
        `comparison:${modified.toString()}`,
        original.toString(),
      );
      await vscode.commands.executeCommand(
        "vscode.openWith",
        modified,
        comparisonViewType,
        { viewColumn: column, preview: false },
      );
      for (const session of sessions)
        if (
          session.document.uri.toString() === modified.toString() &&
          session.original &&
          session.panel.viewColumn === column
        ) {
          session.original = originalDocument;
          session.panel.title = comparisonTitle(original, modified);
          configureResources(session);
        }
      // VS Code can retain a Tab object while replacing its input. Never
      // close the new comparison if it inherited the legacy tab's identity.
      if (
        legacyTab &&
        !isComparisonTab(legacyTab) &&
        vscode.window.tabGroups.all.some((group) =>
          group.tabs.includes(legacyTab),
        )
      )
        await vscode.window.tabGroups.close(legacyTab, true);
    } finally {
      if (comparisonRequests.get(modified.toString()) === original)
        comparisonRequests.delete(modified.toString());
      if (legacyTab) {
        promotingTabs.delete(legacyTab);
        promotingComparisons.delete(promotionKey);
      }
      scheduleComparisons();
    }
  };
  let comparisonTimer: ReturnType<typeof setTimeout> | undefined;
  const comparisonFor = (session: Session): DocumentComparison | undefined =>
    session.original
      ? {
          side: "modified",
          other: snapshot(session.original).text,
          staged: readOnly(session.document),
          singleTab: true,
          originalUri: session.original.uri.toString(),
          documents:
            session.original.uri.scheme !== "git"
              ? {
                  ...documentLabels(session.original.uri, session.document.uri),
                  canApplyOriginal:
                    !readOnly(session.original) &&
                    session.original !== session.document,
                }
              : undefined,
          revisionLabels: revisionLabels(
            session.original.uri,
            session.document.uri,
          ),
        }
      : undefined;
  const refreshComparisons = () => {
    const visible = [...sessions].filter((session) => session.panel.visible);
    for (const group of vscode.window.tabGroups.all) {
      const tab = group.activeTab;
      if (!tab || isComparisonTab(tab) || promotingTabs.has(tab)) continue;
      const pair = legacyPair(
        visible.filter(
          (session) =>
            !session.original && session.panel.viewColumn === group.viewColumn,
        ),
        tab,
      );
      if (pair) {
        void openComparison(
          pair[0].document.uri,
          pair[1].document.uri,
          group.viewColumn,
          tab,
        ).catch((error) => {
          void vscode.window.showErrorMessage(`ParsiWord: ${String(error)}`);
        });
        return;
      }
    }
    for (const session of sessions) {
      const next = comparisonFor(session);
      if (JSON.stringify(next) !== JSON.stringify(session.comparison)) {
        session.comparison = next;
        if (session.ready)
          void session.panel.webview.postMessage({
            type: "comparison",
            comparison: next ?? null,
          });
      }
    }
  };
  const scheduleComparisons = () => {
    clearTimeout(comparisonTimer);
    comparisonTimer = setTimeout(refreshComparisons, 60);
  };
  const publish = (
    document: vscode.TextDocument,
    extra: Partial<SyncSnapshot> = {},
  ) => {
    for (const session of sessions)
      if (session.document === document && session.ready) {
        void session.panel.webview.postMessage({
          type: "document",
          snapshot: { ...snapshot(document), ...extra },
        });
      }
    scheduleComparisons();
  };
  const enqueue = (
    document: vscode.TextDocument,
    operation: () => Promise<void>,
  ) => {
    const key = document.uri.toString();
    const task = (queues.get(key) ?? Promise.resolve()).then(operation);
    const safe = task.catch((error) => {
      void vscode.window.showErrorMessage(`ParsiWord: ${String(error)}`);
    });
    queues.set(key, safe);
    void safe.finally(() => {
      if (queues.get(key) === safe) queues.delete(key);
    });
    return task;
  };
  const applyText = async (document: vscode.TextDocument, next: string) => {
    if (readOnly(document)) throw new ParsiWordError("INVALID_HOST_REQUEST");
    if (
      !canApplyMarkdown(document.getText(), next) &&
      next !== document.getText()
    )
      throw new ParsiWordError("FILE_TOO_LARGE");
    const edit = minimalChange(document.getText(), next);
    if (!edit) return;
    const change = new vscode.WorkspaceEdit();
    change.replace(
      document.uri,
      new vscode.Range(
        document.positionAt(edit.start),
        document.positionAt(edit.end),
      ),
      edit.text,
    );
    applying.add(document.uri.toString());
    try {
      if (!(await vscode.workspace.applyEdit(change)))
        throw Error("The document is read-only or could not be updated.");
    } finally {
      applying.delete(document.uri.toString());
    }
  };
  const recover = async (text: string) => {
    const recovered = await vscode.workspace.openTextDocument({
      language: "markdown",
      content: text,
    });
    await vscode.window.showTextDocument(recovered, vscode.ViewColumn.Beside);
    void vscode.window.showWarningMessage(
      "ParsiWord preserved your concurrent edit in this unsaved recovery document. Review it before merging.",
    );
  };
  const preserve = async (session: Session, disposing = false) => {
    await enqueue(session.document, async () => {
      if (!session.journal.pending) return;
      const text = session.journal.draft;
      try {
        const current = snapshot(session.document).text;
        // Closing/reopening a dirty custom editor may first revert its native
        // model. Replaying only the pending patch there would lose its applied
        // predecessor, so recover the complete local draft instead.
        if (disposing && current !== session.journal.baseline)
          throw new ParsiWordError("DOCUMENT_CONFLICT");
        const next = session.journal
          .against(current)
          .replace(/\r\n|\n/g, lineEnding(session.document));
        await applyText(session.document, next);
        session.journal.clear();
        publish(session.document);
      } catch {
        session.journal.clear();
        await recover(text);
      }
    });
  };
  const preserveAll = async (document: vscode.TextDocument) => {
    for (const session of sessions)
      if (session.document === document) await preserve(session);
    await queues.get(document.uri.toString());
  };
  const open = async (uri?: vscode.Uri) => {
    const resource = current(uri);
    if (resource) {
      const document = await vscode.workspace.openTextDocument(resource);
      if (document.languageId === "plaintext")
        await vscode.languages.setTextDocumentLanguage(document, "markdown");
      await vscode.commands.executeCommand(
        "vscode.openWith",
        resource,
        viewType,
      );
    }
  };
  // VS Code routes native Undo to the document that owns the active tab.
  // Reuse the first document's existing editor (including a native text tab).
  const revealOriginal = async (document: vscode.TextDocument) => {
    for (const session of sessions)
      if (session.document === document && !session.original) {
        session.panel.reveal(session.panel.viewColumn, false);
        return;
      }
    for (const group of vscode.window.tabGroups.all)
      if (
        group.tabs.some(
          ({ input }) =>
            input instanceof vscode.TabInputText &&
            input.uri.toString() === document.uri.toString(),
        )
      ) {
        await vscode.window.showTextDocument(document, {
          viewColumn: group.viewColumn,
          preview: false,
        });
        return;
      }
    await open(document.uri);
  };
  const chooseMarkdownEditor = async () => {
    const fa =
      vscode.workspace
        .getConfiguration("parsiword")
        .get<string>("language", "fa") === "fa";
    const pick = await vscode.window.showQuickPick(
      [
        { label: "ParsiWord Source + Result", editor: viewType },
        { label: "VS Code Text Editor", editor: "default" },
      ],
      {
        placeHolder: fa
          ? "ویرایشگر پیش‌فرض Markdown برای Search و Explorer"
          : "Default Markdown editor for Search and Explorer",
      },
    );
    if (!pick) return;
    const workbench = vscode.workspace.getConfiguration("workbench");
    const associations =
      workbench.inspect<Record<string, string>>("editorAssociations")
        ?.globalValue ?? {};
    if (associations[markdownEditorPattern] === pick.editor) return;
    await workbench.update(
      "editorAssociations",
      { ...associations, [markdownEditorPattern]: pick.editor },
      vscode.ConfigurationTarget.Global,
    );
  };
  const source = async (uri?: vscode.Uri) => {
    const resource = current(uri);
    if (resource)
      await vscode.commands.executeCommand(
        "vscode.openWith",
        resource,
        "default",
        { viewColumn: vscode.ViewColumn.Beside },
      );
  };
  const nativePreview = async (uri?: vscode.Uri) => {
    const resource = current(uri);
    if (resource)
      await vscode.commands.executeCommand(
        "markdown.showPreviewToSide",
        resource,
      );
  };
  const nativeComparison = async (
    original: vscode.Uri,
    modified: vscode.Uri,
    column = vscode.window.tabGroups.activeTabGroup.viewColumn,
  ) => {
    // Explicitly bypass Markdown's custom diff association for this request.
    // Keep the actual revision URIs and native TextDocument (including dirty text).
    const document = await vscode.workspace.openTextDocument(modified);
    await preserveAll(document);
    // VS Code's command converter accepts a boolean override (as used by its
    // Git extension), then resolves it to the built-in text editor association.
    await vscode.commands.executeCommand(
      "vscode.diff",
      original,
      modified,
      `${basename(modified.path)} · VS Code Diff`,
      { viewColumn: column, preview: false, override: false },
    );
  };
  const gitDiff = async (staged: boolean, uri?: vscode.Uri, native = false) => {
    let resource = current(uri);
    if (resource?.scheme === "git") {
      try {
        resource = vscode.Uri.file(JSON.parse(resource.query).path);
      } catch {
        /* Invalid revision URI is rejected below. */
      }
    }
    if (!resource || resource.scheme !== "file")
      throw Error("Open a saved Markdown file in a Git repository first.");
    const extension = vscode.extensions.getExtension<{
      getAPI(version: number): GitApi;
    }>("vscode.git");
    if (!extension)
      throw Error(
        "Enable VS Code’s built-in Git extension to compare revisions.",
      );
    const api = (await extension.activate()).getAPI(1);
    const repository = api.getRepository(resource);
    if (!repository)
      throw Error("This Markdown file is not in an open Git repository.");
    const changes = staged
      ? repository.state.indexChanges
      : repository.state.workingTreeChanges;
    const change = changes.find(
      (item) => item.uri.toString() === resource.toString(),
    );
    const original = change?.originalUri ?? resource;
    // Git's public API supplies revision URIs and handles nested repositories,
    // virtual content and paths with spaces without invoking a shell.
    const left = api.toGitUri(original, staged ? "HEAD" : "~");
    const right = staged ? api.toGitUri(resource, "~") : resource;
    if (native) await nativeComparison(left, right);
    else await openComparison(left, right);
    scheduleComparisons();
  };
  const command = async (
    name: string,
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
  ) => {
    if (name === "source") return source(document.uri);
    if (name === "preview") return nativePreview(document.uri);
    if (name === "diff" || name === "stagedDiff")
      return gitDiff(name === "stagedDiff", document.uri);
    if (name === "nativeDiff" || name === "nativeStagedDiff") {
      const session = [...sessions].find((item) => item.panel === panel);
      if (session?.original)
        return nativeComparison(
          session.original.uri,
          document.uri,
          panel.viewColumn,
        );
      return gitDiff(name === "nativeStagedDiff", document.uri, true);
    }
    if (name === "new") {
      const next = await vscode.workspace.openTextDocument({
        language: "markdown",
        content: "",
      });
      return open(next.uri);
    }
    if (
      focused?.panel === panel &&
      focused.original &&
      focused.comparisonSide === "original"
    )
      return;
    if (readOnly(document)) return;
    if (name === "save") {
      await preserveAll(document);
      if (!(await document.save()))
        throw new ParsiWordError("DOCUMENT_SAVE_CANCELLED");
      return;
    }
    if (name === "undo" || name === "redo") {
      await preserveAll(document);
      // The comparison is an ordinary custom editor for this real document.
      // Reveal its tab before native history dispatch, even after focus moved.
      panel.reveal(panel.viewColumn, false);
      await vscode.commands.executeCommand(name);
    }
  };

  const provider = (
    viewMode: DocumentViewMode,
    isComparison = false,
  ): vscode.CustomTextEditorProvider => ({
    async resolveCustomTextEditor(document, panel, token) {
      const session: Session = {
        document,
        panel,
        ready: false,
        client: randomBytes(12).toString("hex"),
        journal: new PendingDocument(),
      };
      const disposables: vscode.Disposable[] = [];
      let disposed = false;
      // Search previews can be replaced while their assets are still loading.
      panel.onDidDispose(() => {
        disposed = true;
        disposables.forEach((item) => item.dispose());
        if (!sessions.delete(session)) return;
        if (active === session) active = undefined;
        if (focused === session) focused = undefined;
        void preserve(session, true);
        scheduleComparisons();
      });
      await preserveAll(document);
      if (disposed || token.isCancellationRequested) return;
      if (document.getText().length > MAX_MARKDOWN_LENGTH) {
        void vscode.window.showInformationMessage(
          "This document exceeds ParsiWord’s editing limit. Opening the native Markdown editor.",
        );
        await vscode.commands.executeCommand(
          "vscode.openWith",
          document.uri,
          "default",
        );
        return;
      }
      const requestedComparison = isComparison
        ? comparisonRequests.get(document.uri.toString())
        : undefined;
      if (isComparison) {
        // The editor picker can place this same provider inside VS Code's
        // two-webview diff wrapper. Only a standalone comparison tab owns a
        // saved original revision; restoring it into a wrapper child would
        // create a nested comparison and prevent promotion of the exact pair.
        const source =
          requestedComparison?.toString() ??
          (ownsComparisonTab(document, panel)
            ? context.workspaceState.get<string>(
                `comparison:${document.uri.toString()}`,
              )
            : undefined);
        if (source) {
          try {
            session.original = await vscode.workspace.openTextDocument(
              vscode.Uri.parse(source, true),
            );
            if (disposed || token.isCancellationRequested) return;
            panel.title = comparisonTitle(session.original.uri, document.uri);
          } catch {
            /* A restored panel can retry its retained revision on ready. */
          }
        }
      }
      const manifest = JSON.parse(
        Buffer.from(
          await vscode.workspace.fs.readFile(
            vscode.Uri.joinPath(
              context.extensionUri,
              "dist/webview/.vite/manifest.json",
            ),
          ),
        ).toString(),
      );
      if (disposed || token.isCancellationRequested) return;
      configureResources(session);
      const assetRoot = panel.webview
        .asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist/webview"))
        .toString();
      const entry = manifest["index.html"];
      const nonce = randomBytes(24).toString("base64");
      const escape = (value: string) =>
        value
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;");
      const csp = `default-src 'none'; img-src ${panel.webview.cspSource} https: data: blob:; font-src ${panel.webview.cspSource} blob:; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src ${panel.webview.cspSource} 'wasm-unsafe-eval' 'nonce-${nonce}'; connect-src ${panel.webview.cspSource}; worker-src ${panel.webview.cspSource} blob:;`;
      const html = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${escape(csp)}"><meta name="viewport" content="width=device-width, initial-scale=1.0">${(entry.css ?? []).map((file: string) => `<link rel="stylesheet" href="${escape(assetRoot + "/" + file)}">`).join("")}<title>ParsiWord</title></head><body><div id="root" role="status">Loading ParsiWord…</div><script nonce="${nonce}" type="module" src="${escape(assetRoot + "/" + entry.file)}"></script></body></html>`;
      disposables.push(
        panel.onDidChangeViewState(() => {
          if (panel.active) active = session;
          scheduleComparisons();
        }),
        panel.webview.onDidReceiveMessage(async (message) => {
          if (!isClientMessage(message)) {
            if (isRecord(message) && Number.isSafeInteger(message.id)) {
              await panel.webview.postMessage({
                type: "response",
                id: message.id,
                errorCode: "INVALID_HOST_REQUEST",
              });
            } else if (
              isRecord(message) &&
              (message.type === "edit" || message.type === "draft") &&
              isRecord(message.edit) &&
              Number.isSafeInteger(message.edit.id)
            ) {
              await panel.webview.postMessage({
                type: "document",
                snapshot: {
                  ...snapshot(document),
                  ack: message.edit.id,
                  client: session.client,
                  rejected: true,
                },
              });
            } else {
              await panel.webview.postMessage({
                type: "document",
                snapshot: {
                  ...snapshot(document),
                  client: session.client,
                  rejected: true,
                },
              });
            }
            return;
          }
          if (message.type === "focus") {
            if (message.focused) {
              focused = session;
              session.comparisonSide = message.comparisonSide;
            } else if (focused === session) focused = undefined;
            return;
          }
          if (message.type === "ready") {
            // Reloading a retained webview creates a new DocumentSync whose
            // sequence starts at one. Finish/recover the previous view's tail
            // before replacing its journal and acknowledgement identity.
            session.ready = false;
            await preserve(session);
            if (disposed) return;
            session.journal = new PendingDocument();
            session.client = randomBytes(12).toString("hex");
            const standaloneComparison =
              isComparison && ownsComparisonTab(document, panel);
            const restoredOriginal =
              standaloneComparison && !requestedComparison
                ? (message.restoreComparison ??
                  context.workspaceState.get<string>(
                    `comparison:${document.uri.toString()}`,
                  ))
                : undefined;
            if (
              restoredOriginal &&
              restoredOriginal !== session.original?.uri.toString()
            ) {
              try {
                const original = vscode.Uri.parse(restoredOriginal, true);
                const base = localUri(original),
                  modified = localUri(document.uri);
                if (
                  ["file", "git", "untitled"].includes(original.scheme) &&
                  base &&
                  modified &&
                  base.fsPath === modified.fsPath
                ) {
                  session.original =
                    await vscode.workspace.openTextDocument(original);
                  if (disposed) return;
                  panel.title = comparisonTitle(original, document.uri);
                  configureResources(session);
                }
              } catch {
                /* A missing revision is reported below without editing it. */
              }
            }
            if (disposed) return;
            if (standaloneComparison && !session.original) {
              void vscode.window.showWarningMessage(
                "The comparison revision is unavailable. Reopen Git Diff to compare the current file.",
              );
            }
            // Initialize this view before refreshing or promoting other tabs.
            session.comparison = comparisonFor(session);
            session.ready = true;
            const config = vscode.workspace.getConfiguration(
              "parsiword",
              document.uri,
            );
            const defaults = {
              title: basename(document.uri.path)
                .replace(/\.(md|markdown|mdown|mkd)$/i, "")
                .slice(0, 90),
              direction: config.get("direction", "auto"),
              fontSize: config.get("fontSize", 12),
              fontFamily: config.get("fontFamily", "Vazirmatn"),
              alignmentOnly: false,
            };
            const settings = normalizeSettings(
              context.workspaceState.get(`settings:${document.uri.toString()}`),
              normalizeSettings(defaults),
            );
            await panel.webview.postMessage({
              type: "init",
              snapshot: snapshot(document),
              client: session.client,
              settings,
              assetRoot,
              locale:
                context.globalState.get<string>(
                  "locale",
                  config.get<string>("language", "fa"),
                ) === "en"
                  ? "en"
                  : "fa",
              version: context.extension.packageJSON.version,
              viewMode,
              appearance: storedAppearance(),
              readOnly: readOnly(document),
              comparison: session.comparison ?? null,
            });
            scheduleComparisons();
            return;
          }
          if (message.type === "comparisonNavigate") {
            if (session.ready)
              void session.panel.webview.postMessage({
                type: "comparisonNavigate",
                index: message.index,
              });
            return;
          }
          if (message.type === "edit" || message.type === "draft") {
            const { id, base, text } = message.edit;
            try {
              session.journal.record(message.edit);
            } catch {
              await panel.webview.postMessage({
                type: "document",
                snapshot: {
                  ...snapshot(document),
                  ack: id,
                  client: session.client,
                  rejected: true,
                },
              });
              return;
            }
            if (message.type === "draft") return;
            void enqueue(document, async () => {
              try {
                if (readOnly(document))
                  throw Error("This revision is read-only.");
                const canonical = (value: string) =>
                  value.replace(/\r\n|\n/g, lineEnding(document));
                const next = rebaseText(
                  canonical(base),
                  canonical(text),
                  document.getText(),
                );
                await applyText(document, next);
                session.journal.applied(message.edit);
                publish(document, { ack: id, client: session.client });
              } catch {
                if (!disposed)
                  await panel.webview.postMessage({
                    type: "document",
                    snapshot: {
                      ...snapshot(document),
                      ack: id,
                      client: session.client,
                      rejected: true,
                    },
                  });
              }
            });
            return;
          }
          if (message.type === "pending") {
            if (!session.journal.stage(message.pending)) {
              session.journal.clear();
              await panel.webview.postMessage({
                type: "document",
                snapshot: {
                  ...snapshot(document),
                  client: session.client,
                  rejected: true,
                },
              });
            }
            return;
          }
          if (message.type === "appearance") {
            await vscode.workspace
              .getConfiguration("parsiword")
              .update(
                "appearance",
                message.appearance,
                vscode.ConfigurationTarget.Global,
              );
            for (const target of sessions)
              if (target.ready) void target.panel.webview.postMessage(message);
            return;
          }
          if (message.type === "settings") {
            await context.workspaceState.update(
              `settings:${document.uri.toString()}`,
              message.settings,
            );
            return;
          }
          if (
            message.type === "locale" &&
            ["fa", "en"].includes(message.locale)
          ) {
            await context.globalState.update("locale", message.locale);
            return;
          }
          if (message.type !== "request" || !Number.isSafeInteger(message.id))
            return;
          const requestClient = session.client;
          try {
            let result: unknown;
            const args = message.args ?? {};
            if (message.method === "sample") {
              const text = String(args.text);
              if (args.compare) {
                const original = vscode.Uri.from({
                  scheme: sampleScheme,
                  path:
                    "/" +
                    randomBytes(12).toString("hex") +
                    "/" +
                    String(args.name).replace(/[\\/]/g, "_") +
                    ".md",
                });
                samples.set(original.toString(), text);
                try {
                  await openComparison(
                    original,
                    document.uri,
                    panel.viewColumn,
                  );
                } catch (error) {
                  samples.delete(original.toString());
                  throw error;
                }
              } else {
                const copy = await vscode.workspace.openTextDocument({
                  language: "markdown",
                  content: text,
                });
                await vscode.commands.executeCommand(
                  "vscode.openWith",
                  copy.uri,
                  viewType,
                  { preview: false },
                );
              }
            } else if (message.method === "transfer") {
              // VS Code can evict a clean model after its ordinary tab
              // closes. Reopen it before validating the displayed text.
              if (
                session.original?.isClosed &&
                session.original.uri.scheme === "file"
              )
                await vscode.workspace.openTextDocument(session.original.uri);
              const original = session.original;
              if (
                !original ||
                !isComparison ||
                args.originalUri !== original.uri.toString()
              )
                throw new ParsiWordError("INVALID_HOST_REQUEST");
              const target = args.to === "original" ? original : document;
              const other = target === original ? document : original;
              if (readOnly(target) || target === other)
                throw new ParsiWordError("INVALID_HOST_REQUEST");
              await preserveAll(target);
              await preserveAll(other);
              await enqueue(target, async () => {
                if (
                  disposed ||
                  requestClient !== session.client ||
                  original !== session.original ||
                  target.isClosed ||
                  snapshot(target).text !== args.before ||
                  snapshot(other).text !== args.other
                )
                  throw new ParsiWordError("DOCUMENT_CONFLICT");
                await applyText(
                  target,
                  String(args.after).replace(/\r?\n/g, lineEnding(target)),
                );
                publish(target);
              });
              if (target === original) await revealOriginal(target);
            } else if (message.method === "command")
              await command(String(args.name), document, panel);
            else if (message.method === "openLink") {
              const href = String(args.href);
              const external = externalLinkUrl(
                href,
                href.startsWith("//")
                  ? "https://parsiword.invalid/"
                  : undefined,
              );
              if (external) {
                if (
                  !(await vscode.env.openExternal(
                    vscode.Uri.parse(external, true),
                  ))
                )
                  throw new ParsiWordError("HOST_REQUEST_FAILED");
              } else {
                if (
                  args.baseUri !== undefined &&
                  args.baseUri !== session.document.uri.toString() &&
                  args.baseUri !== session.original?.uri.toString()
                )
                  throw new ParsiWordError("INVALID_HOST_REQUEST");
                const base = localUri(
                  args.baseUri && session.original
                    ? session.original.uri
                    : session.document.uri,
                );
                if (!base) throw new ParsiWordError("INVALID_HOST_REQUEST");
                const target = new URL(href, base.toString());
                if (target.protocol !== "file:")
                  throw new ParsiWordError("INVALID_HOST_REQUEST");
                await vscode.commands.executeCommand(
                  "vscode.open",
                  vscode.Uri.parse(target.href, true),
                  { preview: false },
                );
              }
            } else if (message.method === "imageUri")
              result = await imageUri(
                session,
                String(args.source),
                typeof args.baseUri === "string" ? args.baseUri : undefined,
              );
            else if (message.method === "imageBytes")
              result = await imageBytes(
                session,
                String(args.source),
                typeof args.baseUri === "string" ? args.baseUri : undefined,
              );
            else if (message.method === "open") {
              const files = await vscode.window.showOpenDialog({
                canSelectMany: false,
                filters: {
                  Markdown: ["md", "markdown", "mdown", "mkd", "txt"],
                },
              });
              if (files?.[0]) await open(files[0]);
              result = null;
            } else if (message.method === "saveBytes") {
              const format = String(args.extension);
              if (
                !["md", "docx", "pdf"].includes(format) ||
                !Array.isArray(args.bytes) ||
                args.bytes.length > 64 * 1024 * 1024 ||
                !args.bytes.every(
                  (n: unknown) =>
                    Number.isInteger(n) && Number(n) >= 0 && Number(n) <= 255,
                )
              )
                throw new ParsiWordError("INVALID_HOST_REQUEST");
              const filename = basename(String(args.filename)).replace(
                /[<>:"/\\|?*]/g,
                "_",
              );
              const defaultUri =
                document.uri.scheme === "file"
                  ? vscode.Uri.file(
                      join(dirname(document.uri.fsPath), filename),
                    )
                  : undefined;
              const target = await vscode.window.showSaveDialog({
                defaultUri,
                filters: { [format.toUpperCase()]: [format] },
              });
              if (
                target?.toString() === document.uri.toString() &&
                format === "md"
              ) {
                await queues.get(document.uri.toString());
                const text = new TextDecoder().decode(
                  Uint8Array.from(args.bytes),
                );
                if (text !== document.getText())
                  throw new ParsiWordError("DOCUMENT_CHANGED_DURING_SAVE");
                result = await document.save();
              } else if (target)
                await vscode.workspace.fs.writeFile(
                  target,
                  Uint8Array.from(args.bytes),
                );
              else result = false;
              if (result === undefined) result = !!target;
            } else if (message.method === "font") {
              const url = new URL(String(args.url));
              if (
                url.protocol !== "https:" ||
                ![
                  "fonts.gstatic.com",
                  "fonts.googleapis.com",
                  "fonts.google.com",
                ].includes(url.hostname) ||
                url.username ||
                url.password ||
                url.port
              )
                throw new ParsiWordError("INVALID_HOST_REQUEST");
              const response = await fetch(url, {
                redirect: "error",
                signal: AbortSignal.timeout(30_000),
                headers: { "User-Agent": "ParsiWord VSCode" },
              });
              if (
                !response.ok ||
                Number(response.headers.get("content-length") || 0) >
                  32 * 1024 * 1024
              )
                throw new ParsiWordError("FONT_NETWORK");
              const bytes = new Uint8Array(await response.arrayBuffer());
              if (bytes.length > 32 * 1024 * 1024)
                throw new ParsiWordError("FONT_TOO_LARGE");
              result = Array.from(bytes);
            } else if (
              message.method === "recover" &&
              typeof args.text === "string"
            ) {
              session.journal.clear();
              await recover(args.text);
            } else throw new ParsiWordError("INVALID_HOST_REQUEST");
            if (!disposed && session.client === requestClient)
              await panel.webview.postMessage({
                type: "response",
                id: message.id,
                result,
              });
          } catch (error) {
            if (!disposed && session.client === requestClient)
              await panel.webview.postMessage({
                type: "response",
                id: message.id,
                errorCode:
                  getErrorCode(error) ??
                  (message.method === "imageBytes"
                    ? "IMAGE_EXPORT_FAILED"
                    : "HOST_REQUEST_FAILED"),
              });
          }
        }),
      );
      sessions.add(session);
      if (panel.active) active = session;
      scheduleComparisons();
      // Subscribe before a cached module can send its initial ready message.
      panel.webview.html = html;
    },
  });
  context.subscriptions.push(
    { dispose: () => clearTimeout(comparisonTimer) },
    vscode.window.tabGroups.onDidChangeTabs(scheduleComparisons),
    vscode.window.tabGroups.onDidChangeTabGroups(scheduleComparisons),
    ...(["combined", "source", "rendered"] as const).map((mode) =>
      vscode.window.registerCustomEditorProvider(
        mode === "combined" ? viewType : `${viewType}.${mode}`,
        provider(mode),
        {
          supportsMultipleEditorsPerDocument: true,
          webviewOptions: { retainContextWhenHidden: true },
        },
      ),
    ),
    vscode.window.registerCustomEditorProvider(
      comparisonViewType,
      provider("source", true),
      {
        supportsMultipleEditorsPerDocument: true,
        webviewOptions: { retainContextWhenHidden: true },
      },
    ),
    vscode.workspace.onWillSaveTextDocument((event) => {
      event.waitUntil(preserveAll(event.document).then(() => []));
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!applying.has(event.document.uri.toString())) publish(event.document);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => publish(document)),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (document.uri.scheme !== "file") return;
      for (const session of sessions)
        if (session.original?.uri.toString() === document.uri.toString()) {
          session.original = document;
          scheduleComparisons();
        }
    }),
    vscode.commands.registerCommand(
      "parsiword.selectCompare",
      (uri?: vscode.Uri) => selectForComparison(current(uri)),
    ),
    vscode.commands.registerCommand(
      "parsiword.compareSelected",
      async (uri?: vscode.Uri) => {
        const modified = current(uri),
          original = selectedForComparison;
        if (
          !original ||
          !modified ||
          modified.toString() === original.toString()
        )
          return;
        await preserveAll(await vscode.workspace.openTextDocument(modified));
        await openComparison(original, modified);
      },
    ),
    vscode.commands.registerCommand("parsiword.open", open),
    vscode.commands.registerCommand(
      "parsiword.chooseMarkdownEditor",
      chooseMarkdownEditor,
    ),
    vscode.commands.registerCommand("parsiword.source", source),
    vscode.commands.registerCommand("parsiword.nativePreview", nativePreview),
    vscode.commands.registerCommand("parsiword.gitDiff", (uri?: vscode.Uri) =>
      gitDiff(false, uri),
    ),
    vscode.commands.registerCommand(
      "parsiword.stagedDiff",
      (uri?: vscode.Uri) => gitDiff(true, uri),
    ),
    vscode.commands.registerCommand(
      "parsiword.nativeDiff",
      (uri?: vscode.Uri) => gitDiff(false, uri, true),
    ),
    vscode.commands.registerCommand(
      "parsiword.nativeStagedDiff",
      (uri?: vscode.Uri) => gitDiff(true, uri, true),
    ),
    ...(
      ["find", "replace", "goToLine", "findNext", "findPrevious"] as const
    ).map((action) =>
      vscode.commands.registerCommand(`parsiword.${action}`, () => {
        const target =
          focused &&
          sessions.has(focused) &&
          focused.panel.visible &&
          focused.ready
            ? focused
            : [...sessions].find(
                (session) => session.panel.active && session.ready,
              );
        if (target)
          void target.panel.webview.postMessage({
            type: "editorAction",
            action,
          });
      }),
    ),
  );
  // Public diagnostics are read-only. Tests exercise the same document provider
  // and commands as the installed extension, without a production edit backdoor.
  return {
    getOpenDocuments: () =>
      [...sessions].map((session) => ({
        uri: session.document.uri.toString(),
        ready: session.ready,
        active: session.panel.active,
        visible: session.panel.visible,
        column: session.panel.viewColumn,
        comparison: session.comparison?.side,
        originalUri: session.original?.uri.toString(),
        singleTab: !!session.original,
        comparisonSide: session.comparisonSide,
      })),
  };
}
