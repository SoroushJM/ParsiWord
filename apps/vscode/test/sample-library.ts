import * as vscode from "vscode";
import * as assert from "node:assert/strict";
import { expect, type Browser, type Frame } from "@playwright/test";
import {
  comparisonFrame,
  assertRejectedTransfer,
  type ComparisonChannel,
} from "./compare";

async function findFrame(browser: Browser): Promise<Frame> {
  for (let attempt = 0; attempt < 100; attempt++) {
    for (const page of browser.contexts().flatMap((context) => context.pages()))
      for (const frame of page.frames()) {
        try {
          if (
            await frame
              .locator(
                '.editor-status button[title="Sample documents"], .editor-status button[title="متن‌های نمونه"]',
              )
              .isVisible()
          )
            return frame;
        } catch {
          /* Mounting webview. */
        }
      }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw Error("Sample library missing from actual VS Code editor");
}

export async function testSampleLibrary(
  browser: Browser,
  record: (text: string) => void,
  channels: ComparisonChannel[],
) {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const uri = vscode.Uri.joinPath(
    vscode.workspace.workspaceFolders![0].uri,
    "sample-library.md",
  );
  const wide =
    "| " +
    Array(12).fill("ستون").join(" | ") +
    " |\n| " +
    Array(12).fill("---").join(" | ") +
    " |\n| " +
    Array(12).fill("داده").join(" | ") +
    " |";
  const original =
    "# NATIVE_SAMPLES\n\n__محفوظ__ &amp;\n\n" +
    wide +
    "\n\n| نوع | فرمول |\n| --- | --- |\n| بلند | $" +
    Array(24)
      .fill(String.raw`\frac{x^2+1}{3}`)
      .join("+") +
    "$ |";
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(original));
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    "parsiword.markdown",
  );
  let frame = await findFrame(browser);
  const english = frame.getByRole("link", { name: "English", exact: true });
  if (await english.count()) await english.click();
  await expect
    .poll(() =>
      frame
        .locator(".tableWrapper")
        .first()
        .evaluate((el) => el.scrollWidth > el.clientWidth + 20),
    )
    .toBe(true);
  await expect(frame.locator('.math-scroll[data-overflow="true"]')).toHaveCount(
    1,
  );
  assert.ok(
    await frame.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  assert.equal(document.getText(), original);
  record(
    "Actual VS Code wide table and oversized formula scroll locally without horizontal page overflow or source edits",
  );

  const open = async () => {
    await frame
      .getByRole("button", { name: "Sample documents", exact: true })
      .click();
    return frame.getByRole("dialog");
  };
  const choose = async (name: string) => {
    const dialog = await open();
    await dialog.getByLabel("Search samples").fill(name);
    await dialog.getByRole("button", { name, exact: false }).first().click();
    await expect(dialog).not.toBeVisible();
  };
  const copyText = "# جدول عریض روی گوشی";
  await choose("Wide table");
  await expect
    .poll(() => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return (
        input instanceof vscode.TabInputCustom &&
        input.viewType === "parsiword.markdown" &&
        input.uri.scheme === "untitled"
      );
    })
    .toBe(true);
  const copy = vscode.workspace.textDocuments.find(
    (d) => d.isUntitled && d.getText().includes(copyText),
  );
  assert.ok(copy);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(copy.uri, new vscode.Position(0, 0), "Editable copy\n");
  assert.ok(await vscode.workspace.applyEdit(edit));
  assert.match(copy.getText(), /^Editable copy/);
  assert.equal(document.getText(), original);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    "parsiword.markdown",
  );
  frame = await findFrame(browser);
  const review = await open();
  await review
    .getByRole("button", { name: /Compare with current.*Wide table/ })
    .first()
    .click();
  await expect
    .poll(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label)
    .toMatch(/Wide table/);
  const comparison = await comparisonFrame(browser);
  const sample = comparison.locator(
    "[data-comparison-side=original] .markdown-editor",
  );
  await expect(sample).toHaveValue(/# جدول عریض روی گوشی/);
  await expect(sample).toHaveAttribute("readonly", "");
  await expect(comparison.getByLabel("Apply to first document")).toHaveCount(0);
  const transfer = comparison.getByLabel("Apply to second document");
  await expect(transfer).toBeEnabled();
  const libraryDocument = vscode.workspace.textDocuments.find(
    (doc) => doc.uri.scheme === "parsiword-sample",
  );
  assert.ok(libraryDocument);
  await assertRejectedTransfer(channels, document, libraryDocument);
  assert.equal(document.getText(), original);
  await transfer.click();
  await expect.poll(() => document.getText()).toContain(copyText);
  await vscode.commands.executeCommand("undo");
  await expect.poll(() => document.getText()).toBe(original);
  await expect(sample).toHaveValue(/# جدول عریض روی گوشی/);
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    "parsiword.markdown",
  );
  frame = await findFrame(browser);
  record(
    "Open an editable untitled sample or compare a read-only original, transfer one change and undo it natively",
  );
  let dialog = await open();
  await dialog
    .getByLabel("Personal sample name")
    .fill("NATIVE_PERSONAL_SAMPLE");
  await dialog
    .getByRole("button", { name: "Save current text", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "NATIVE_PERSONAL_SAMPLE", exact: true }),
  ).toBeVisible();
  await frame.page().keyboard.press("Escape");
  await document.save();
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    "parsiword.markdown",
  );
  frame = await findFrame(browser);
  dialog = await open();
  await expect(
    dialog.getByRole("button", { name: "NATIVE_PERSONAL_SAMPLE", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", {
      name: "Delete sample NATIVE_PERSONAL_SAMPLE",
      exact: true,
    })
    .click();
  await expect(
    dialog.getByRole("button", { name: "NATIVE_PERSONAL_SAMPLE", exact: true }),
  ).toHaveCount(0);
  record(
    "Personal sample survives destroying/reopening the VS Code webview and can be deleted",
  );
}
