import { test, expect, type Page } from "@playwright/test";

async function setup(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem("parsiword-draft-v1"))
      localStorage.setItem(
        "parsiword-draft-v1",
        JSON.stringify({ markdown: "A\nhello\nB", settings: { title: "One" } }),
      );
    // Browser-owned OPFS handles exercise real structured-clone, equality and file writes.
    Object.defineProperty(window, "launchQueue", {
      value: {
        setConsumer(callback: unknown) {
          (window as any).accept = callback;
        },
      },
    });
  });
  await page.goto("/en/");
  await expect(page.getByRole("tab").first()).toBeVisible();
}
async function launch(page: Page, dir: string, text?: string) {
  await page.evaluate(
    async ({ dir, text }) => {
      const folder = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle(dir, { create: true });
      const file = await folder.getFileHandle("آزمایش.md", { create: true });
      if (text !== undefined) {
        const stream = await file.createWritable();
        await stream.write(text);
        await stream.close();
      }
      (window as any).file = file;
      (window as any).accept({ files: [file] });
    },
    { dir, text },
  );
}
const read = (page: Page) =>
  page.evaluate(
    async () => await (await (window as any).file.getFile()).text(),
  );
const src = (page: Page) => page.locator("textarea.markdown-editor");
test("PWA launch, repeated file, automatic and manual save, conflict and recovery", async ({
  page,
}) => {
  await setup(page);
  await launch(page, "first", "one\r\noriginal\r\nend\n");
  await expect(src(page)).toHaveValue("one\noriginal\nend\n");
  await src(page).fill("one\nپارسی‌ورد 1\nend\n");
  await expect.poll(() => read(page)).toBe("one\r\nپارسی‌ورد 1\r\nend\n");
  await launch(page, "first");
  await launch(page, "second", "other");
  await expect(src(page)).toHaveValue("other");
  await expect(page.getByRole("tab")).toHaveCount(3);
  await page.getByRole("button", { name: "Workspace settings" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Auto save files" }).click();
  await src(page).fill("unwritten");
  await expect(page.locator(".editor-status")).toContainText("Draft only");
  await page.waitForTimeout(800);
  expect(await read(page)).toBe("other");
  await src(page).press("Control+s");
  await expect.poll(() => read(page)).toBe("unwritten");
  await src(page).fill("my draft");
  await launch(page, "second", "external");
  await expect(page.getByText("File changed.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Compare versions" }).click();
  await expect(page.locator(".comparison-workspace")).toHaveAttribute(
    "data-layout",
    "inline",
  );
  await expect(page.locator(".comparison-inline")).toContainText("external");
  await expect(page.locator(".comparison-inline")).toContainText("my draft");
  expect(await read(page)).toBe("external");
  await page.getByRole("tab").nth(2).click();
  await expect(page.locator(".pw-state").last()).toBeVisible();
  await page.waitForTimeout(650);
  await page.reload();
  await expect(src(page)).toHaveValue("my draft");
  await expect(page.getByRole("tab")).toHaveCount(4);
  await expect(page.getByText("File changed.", { exact: false })).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Use disk version" }).click();
  await expect(src(page)).toHaveValue("external");
  await page.getByRole("tab").nth(1).click();
  await expect(src(page)).toHaveValue("one\nپارسی‌ورد 1\nend\n");
});
test("two tabs compare independently, apply either way, undo, redo and refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 850 });
  await setup(page);
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await src(page).fill("A\nworld\nB");
  await page.getByRole("tab").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select for Compare" }).click();
  await page.getByRole("tab").last().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Compare with Selected" }).click();
  const compare = page.locator(".comparison-workspace");
  await expect(compare).toHaveAttribute("data-layout", "side-by-side");
  await expect(src(page).first()).toHaveValue("A\nhello\nB");
  await expect(src(page).last()).toHaveValue("A\nworld\nB");
  await compare
    .getByRole("button", { name: "Apply to second document" })
    .click();
  await expect(src(page).last()).toHaveValue("A\nhello\nB");
  await compare
    .getByRole("button", { name: "Undo", exact: true })
    .first()
    .click();
  await expect(src(page).last()).toHaveValue("A\nworld\nB");
  await compare
    .getByRole("button", { name: "Apply to first document" })
    .click();
  await expect(src(page).first()).toHaveValue("A\nworld\nB");
  await compare
    .getByRole("button", { name: "Undo", exact: true })
    .first()
    .click();
  await expect(src(page).first()).toHaveValue("A\nhello\nB");
  await compare
    .getByRole("button", { name: "Redo", exact: true })
    .first()
    .click();
  await expect(src(page).first()).toHaveValue("A\nworld\nB");
  await page.getByRole("tab").first().click();
  await src(page).fill("new content");
  await page.getByRole("tab").last().click();
  await expect(src(page).first()).toHaveValue("new content");
  await page.getByLabel("Inline", { exact: true }).click();
  await page.getByLabel("Rendered result", { exact: true }).click();
  await expect(page.locator(".comparison-inline")).toContainText("new content");
});
test("close, restore, pin, switch modes and read editor setup", async ({
  page,
}) => {
  await setup(page);
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("tab").last().click({ button: "middle" });
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Tab list" }).click();
  await page.getByText("Reopen closed tab").click();
  await page.getByRole("tab").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expect(page.getByRole("tab").first()).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab").first().click({ button: "right" });
  await page.getByText("Result only").click();
  await expect(src(page)).not.toBeVisible();
  await page.getByRole("tab").last().click();
  await expect(src(page)).toHaveValue("A\nhello\nB");
  await page.getByRole("button", { name: "Workspace settings" }).click();
  await page.getByText("Connect Zed and editors").click();
  await expect(page.getByRole("dialog")).toContainText("task::Spawn");
});
