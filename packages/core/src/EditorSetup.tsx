import { useState } from "react";
import { Copy } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./components/ui/dialog";
import { Button } from "./components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "./components/ui/toggle-group";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./components/ui/tabs";
import { useLocale } from "./locale";
import windows from "./editor-setup/windows.tasks.json?raw";
import linux from "./editor-setup/linux.tasks.json?raw";
import mac from "./editor-setup/mac.tasks.json?raw";
import keymap from "./editor-setup/keymap.json?raw";
import neovim from "./editor-setup/init.lua?raw";
import sublime from "./editor-setup/ParsiWord.py?raw";

const systems = {
  windows: {
    name: "Windows",
    task: windows,
    settings: "Settings → Apps → Default apps",
  },
  linux: { name: "Linux", task: linux, settings: "Properties → Open With" },
  mac: {
    name: "macOS",
    task: mac,
    settings: "Finder → Get Info → Open with → Change All",
  },
};
type System = keyof typeof systems;

function Snippet({ path, code }: { path: string; code: string }) {
  const { locale } = useLocale(),
    fa = locale === "fa";
  const [status, setStatus] = useState<"ready" | "copied" | "failed">("ready");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code.trim());
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  const action =
    status === "copied" ? (fa ? "کپی شد" : "Copied") : fa ? "کپی" : "Copy";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code dir="ltr" className="break-all">
          {path}
        </code>
        <Button
          size="sm"
          variant="outline"
          aria-label={action + " " + path}
          onClick={copy}
        >
          <Copy data-icon="inline-start" />
          <span aria-live="polite">{action}</span>
        </Button>
      </div>
      {status === "failed" && (
        <p role="alert">
          {fa
            ? "دسترسی به کلیپ‌بورد ممکن نیست. متن زیر را انتخاب و کپی کن."
            : "Clipboard unavailable. Select and copy the text below."}
        </p>
      )}
      <pre
        dir="ltr"
        className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-start text-xs select-text"
      >
        <code>{code.trim()}</code>
      </pre>
    </div>
  );
}

export function EditorSetup({ close }: { close: () => void }) {
  const { locale, dir } = useLocale(),
    fa = locale === "fa";
  const [os, setOS] = useState<System>(() =>
    /Mac/.test(navigator.platform)
      ? "mac"
      : /Linux/.test(navigator.platform)
        ? "linux"
        : "windows",
  );
  const system = systems[os];
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent
        dir={dir}
        className="max-h-[90dvh] grid-cols-1 grid-rows-[auto_minmax(0,1fr)] sm:max-w-2xl"
      >
        <DialogHeader className="pe-7">
          <DialogTitle>
            {fa
              ? "اتصال ویرایشگرها به پارسی‌ورد"
              : "Connect editors to ParsiWord"}
          </DialogTitle>
          <DialogDescription>
            {fa
              ? "هر دو برنامه از فایل ذخیره‌شده روی رایانه استفاده می‌کنند."
              : "Both apps use the same file saved on your computer."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-1 leading-relaxed">
          <ToggleGroup
            type="single"
            dir={dir}
            variant="outline"
            size="sm"
            aria-label={fa ? "سیستم‌عامل" : "Operating system"}
            value={os}
            onValueChange={(value) => {
              if (value in systems) setOS(value as System);
            }}
          >
            {Object.entries(systems).map(([id, { name }]) => (
              <ToggleGroupItem key={id} value={id}>
                {name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <ol className="flex list-decimal flex-col gap-2 ps-5">
            <li>
              {fa
                ? "در Chrome یا Edge روی نشان نصب در نوار نشانی سایت پارسی‌ورد بزن و نصب را تأیید کن."
                : "Open the ParsiWord site in Chrome or Edge, click the install icon in the address bar and confirm."}
            </li>
            <li>
              {fa
                ? "روی فایل ذخیره‌شده راست‌کلیک کن، از «باز کردن با» پارسی‌ورد را انتخاب کن و مجوز باز کردن فایل را بده. اگر در فهرست نبود، فایل را از داخل پارسی‌ورد باز کن."
                : "Right-click a saved file, choose Open with → ParsiWord and allow file access. If the app is missing from the list, open the file from inside ParsiWord."}
            </li>
            <li>
              {fa
                ? "تغییر پیش‌فرض اختیاری است. میان‌بر و اجرای خودکار، برنامهٔ پیش‌فرض سیستم را باز می‌کنند. برای استفاده از آن‌ها، پارسی‌ورد را برای پسوند مورد نظر انتخاب کن و با دوبار کلیک روی فایل امتحان کن. برای حفظ پیش‌فرض فعلی، از «باز کردن با» استفاده کن."
                : "Changing defaults is optional. The shortcut and automatic launch open your system’s default app. To use them, set ParsiWord as the default for your file type and test by double-clicking a file. To keep your current default, use Open with."}
              <div>
                <bdi dir="ltr">.md · .markdown</bdi>
              </div>
              <bdi dir="ltr">{system.settings}</bdi>
            </li>
          </ol>
          <Tabs defaultValue="zed" dir={dir}>
            <TabsList aria-label={fa ? "ویرایشگر" : "Editor"}>
              <TabsTrigger value="zed">Zed</TabsTrigger>
              <TabsTrigger value="neovim">Neovim</TabsTrigger>
              <TabsTrigger value="sublime">Sublime Text</TabsTrigger>
            </TabsList>
            <TabsContent value="zed" className="flex flex-col gap-3">
              <p>
                {fa
                  ? "در فهرست فرمان‌های Zed دو فایل زیر را باز کن. اگر فایل از قبل تنظیماتی دارد، فقط شیء بین کروشه‌ها را با ویرگول به انتهای آرایه اضافه کن."
                  : "Use Zed’s command palette to open both files below. For an existing array, append only the object inside the brackets, separated by a comma."}
              </p>
              <p>
                {fa ? "در سند Markdown کلیدهای " : "In a Markdown file, press "}
                <kbd dir="ltr">
                  Ctrl + {os === "mac" ? "Option" : "Alt"} + M
                </kbd>
                {fa
                  ? " را بزن تا Zed سند جاری را ذخیره کند و با برنامهٔ پیش‌فرض باز کند."
                  : " to save the current file and open it in your default app."}
              </p>
              <Snippet
                key={os}
                path="zed: open tasks → tasks.json"
                code={system.task}
              />
              <Snippet
                path="zed: open keymap file → keymap.json"
                code={keymap}
              />
            </TabsContent>
            <TabsContent value="neovim" className="flex flex-col gap-3">
              <p>
                {fa
                  ? "در Neovim نسخهٔ ۰٫۱۰ یا جدیدتر، برای اجرای خودکار هنگام باز کردن فایل Markdown، این کد را به انتهای تنظیمات اضافه کن. فقط وقتی فعالش کن که هر دو پسوند با پارسی‌ورد باز می‌شوند."
                  : "In Neovim 0.10+, append this to your config to launch automatically when you open Markdown. Enable only if both extensions already open in ParsiWord."}
              </p>
              <Snippet
                path={
                  os === "windows"
                    ? String.raw`%LOCALAPPDATA%\nvim\init.lua`
                    : "~/.config/nvim/init.lua"
                }
                code={neovim}
              />
            </TabsContent>
            <TabsContent value="sublime" className="flex flex-col gap-3">
              <p>
                {fa
                  ? "برای اجرای خودکار هنگام باز کردن فایل Markdown، از منوی زیر پوشهٔ بسته‌ها را باز کن و کد را در فایل زیر ذخیره کن. فقط وقتی فعالش کن که هر دو پسوند با پارسی‌ورد باز می‌شوند."
                  : "To launch automatically when Markdown loads, open the packages folder from the menu below and save this code in the indicated file. Enable only if both extensions already open in ParsiWord."}
              </p>
              <bdi dir="ltr">Preferences → Browse Packages…</bdi>
              <Snippet path="User/ParsiWord.py" code={sublime} />
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
    </Dialog>
  );
}
