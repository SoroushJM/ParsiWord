import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { expect, type Browser, type Frame } from "@playwright/test";

export type ComparisonChannel = {
  document: vscode.TextDocument;
  viewType: string;
  messages: unknown[];
  dispatch?: (message: unknown) => Promise<void>;
};

// Use the runner's intercepted webview transport to check host enforcement
// independently of which buttons are visible in the comparison.
export async function assertRejectedTransfer(
  channels: ComparisonChannel[],
  modified: vscode.TextDocument,
  original: vscode.TextDocument,
  originalUri = original.uri,
) {
  const channel = [...channels]
    .reverse()
    .find(
      (item) =>
        item.document === modified &&
        item.viewType === "parsiword.markdown.diff",
    );
  assert.ok(channel?.dispatch);
  const before = original.getText().replaceAll("\r\n", "\n");
  const other = modified.getText().replaceAll("\r\n", "\n");
  const id = 900_002;
  await channel.dispatch({
    type: "request",
    id,
    method: "transfer",
    args: {
      to: "original",
      originalUri: originalUri.toString(),
      before,
      other,
      after: other,
    },
  });
  assert.ok(
    channel.messages.some((message) => {
      const response = message as { id?: number; errorCode?: string };
      return (
        response.id === id && response.errorCode === "INVALID_HOST_REQUEST"
      );
    }),
  );
  assert.equal(original.getText().replaceAll("\r\n", "\n"), before);
}

export async function comparisonFrame(browser: Browser): Promise<Frame> {
  for (let attempt = 0; attempt < 100; attempt++) {
    for (const page of browser.contexts().flatMap((context) => context.pages()))
      for (const frame of page.frames()) {
        try {
          if (await frame.locator(".comparison-workspace").isVisible())
            return frame;
        } catch {
          /* A webview may detach when switching tabs. */
        }
      }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw Error("No ParsiWord comparison in the active VS Code tab");
}

export async function testCompare(
  browser: Browser,
  record: (text: string) => void,
  channels: ComparisonChannel[],
) {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const folder = vscode.workspace.workspaceFolders![0].uri;
  const open = async (path: string, text: string) => {
    const uri = vscode.Uri.joinPath(folder, path);
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.commands.executeCommand(
      "vscode.openWith",
      uri,
      "parsiword.markdown",
      { preview: false },
    );
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, new vscode.Position(0, 0), "پیش‌نویس ");
    assert.ok(await vscode.workspace.applyEdit(edit));
    return document;
  };
  const leftDisk = "الف\n\nمتن مشترک\n\nدوم\n\n__ثابت__ &amp;\n\nپایان\n";
  const rightDisk =
    "اول\r\n\r\nمتن مشترک\r\n\r\nب\r\n\r\n__ثابت__ &amp;\r\n\r\nآخر\r\n";
  const left = await open("first.md", leftDisk);
  const beforeLeft = left.getText();
  await vscode.commands.executeCommand("parsiword.selectCompare");
  await vscode.commands.executeCommand("parsiword.compareSelected", left.uri);
  assert.equal(vscode.window.tabGroups.activeTabGroup.tabs.length, 1);
  const right = await open("second.md", rightDisk);
  const beforeRight = right.getText();
  await vscode.commands.executeCommand("parsiword.compareSelected");
  const frame = await comparisonFrame(browser);
  const toolbar = frame.locator(".comparison-toolbar");
  const english = toolbar.getByRole("button", { name: "English", exact: true });
  if (await english.count()) await english.click();
  const position = toolbar.locator("[data-comparison-position]");
  const toRight = toolbar.getByLabel("Apply to second document");
  const toLeft = toolbar.getByLabel("Apply to first document");
  const tabs = vscode.window.tabGroups.activeTabGroup.tabs;
  assert.equal(tabs.length, 3, "Comparison should keep both source tabs");
  await expect(position).toHaveText("1 / 3");
  await expect(
    frame.locator("[data-comparison-side=original] .markdown-editor"),
  ).toHaveValue(beforeLeft);
  await expect(
    frame.locator("[data-comparison-side=modified] .markdown-editor"),
  ).toHaveValue(beforeRight.replaceAll("\r\n", "\n"));
  assert.equal(left.getText(), beforeLeft);
  assert.equal(right.getText(), beforeRight);
  await assertRejectedTransfer(
    channels,
    right,
    left,
    vscode.Uri.joinPath(folder, "previous-first.md"),
  );
  record(
    "Compare two dirty Markdown tabs in a separate tab without changing either document",
  );

  const once = beforeRight.replace("اول", "الف");
  const twice = once.replace("\r\nب\r\n", "\r\nدوم\r\n");
  await toRight.click();
  await expect.poll(() => right.getText()).toBe(once);
  await expect(position).toHaveText("1 / 2");
  await toRight.click();
  await expect.poll(() => right.getText()).toBe(twice);
  const history = async (
    document: vscode.TextDocument,
    command: "undo" | "redo",
    expected: string,
  ) => {
    await vscode.commands.executeCommand(command);
    await expect.poll(() => document.getText()).toBe(expected);
  };
  await history(right, "undo", once);
  await history(right, "undo", beforeRight);
  await history(right, "redo", once);
  await history(right, "redo", twice);
  assert.equal(left.getText(), beforeLeft);
  await expect(position).toHaveText("1 / 1");
  await toolbar.getByLabel("Rendered result").click();
  await toolbar.getByLabel("Inline", { exact: true }).click();
  await expect(frame.locator(".comparison-inline")).toBeVisible();
  await toLeft.click();
  const changedLeft = beforeLeft.replace("پایان", "آخر");
  await expect.poll(() => left.getText()).toBe(changedLeft);
  await expect
    .poll(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label)
    .toBe("first.md");
  await history(left, "undo", beforeLeft);
  await history(left, "redo", changedLeft);
  assert.equal(right.getText(), twice);
  for (const [doc, disk] of [
    [left, leftDisk],
    [right, rightDisk],
  ] as const) {
    assert.ok(doc.isDirty);
    assert.equal(
      new TextDecoder().decode(await vscode.workspace.fs.readFile(doc.uri)),
      disk,
    );
    await doc.save();
  }
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  record(
    "Per-change transfers in both directions have independent native Undo/Redo, preserve LF and CRLF, and respect manual saving",
  );

  // Explorer commands pass URIs and should work even without ordinary tabs.
  const nested = vscode.Uri.joinPath(folder, "nested folder", "first.md");
  await vscode.workspace.fs.writeFile(
    nested,
    new TextEncoder().encode(beforeLeft),
  );
  await vscode.commands.executeCommand("parsiword.selectCompare", nested);
  await vscode.commands.executeCommand("parsiword.compareSelected", left.uri);
  const files = await comparisonFrame(browser);
  await expect(
    files.locator("[data-comparison-side=original] .comparison-revision"),
  ).toContainText("nested folder");
  await expect(
    files.locator("[data-comparison-side=modified] .comparison-revision"),
  ).not.toContainText("nested folder");
  const nestedDocument = await vscode.workspace.openTextDocument(nested);
  await files.getByLabel("Apply to first document").click();
  await expect.poll(() => nestedDocument.getText()).toBe(changedLeft);
  await expect
    .poll(() => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return (
        input instanceof vscode.TabInputCustom &&
        input.uri.toString() === nested.toString()
      );
    })
    .toBe(true);
  await history(nestedDocument, "undo", beforeLeft);
  assert.equal(
    (await vscode.workspace.openTextDocument(left.uri)).getText(),
    changedLeft,
  );
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  record(
    "Explorer comparison distinguishes equal filenames in different folders and reveals the correct native undo target",
  );
}
