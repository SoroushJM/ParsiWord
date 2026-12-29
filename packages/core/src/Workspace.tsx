import {
  memo,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Ellipsis,
  Pin,
  Plus,
  Save,
  X,
  GitCompare,
  FileText,
  Check,
  Settings2,
} from "lucide-react";
import App from "./App";
import { ComparisonWorkspace } from "./ComparisonWorkspace";
import { WorkspaceController, tabLabel } from "./workspace-controller";
import { restoreSession } from "./workspace-store";
import type { WorkspaceFiles } from "./workspace-files";
import { useLocale } from "./locale";
import { Button } from "./components/ui/button";
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Content,
  DropdownMenuGroup as Group,
  DropdownMenuItem as Item,
  DropdownMenuSeparator as Divider,
  DropdownMenuCheckboxItem as Choice,
} from "./components/ui/dropdown-menu";
import { EditorSetup } from "./EditorSetup";
import "./workspace.css";

export function Workspace({ files }: { files: WorkspaceFiles }) {
  const { locale } = useLocale();
  const [desk, set] = useState<WorkspaceController>();
  const [, refresh] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    let active = true;
    void restoreSession()
      .catch(() => undefined)
      .then((session) => {
        if (active)
          set(
            new WorkspaceController(files, locale === "fa", refresh, session),
          );
      });
    return () => {
      active = false;
    };
  }, [files]);
  useEffect(() => desk?.start(), [desk]);
  if (!desk)
    return (
      <div role="status" className="p-4">
        …
      </div>
    );
  desk.fa = locale === "fa";
  return <Workbench desk={desk} />;
}
const ignore = () => {};
// Keep a visited editor mounted in its own container so the browser and the
// rich editor retain caret/history without exposing inactive controls in the DOM.
const DocumentPanel = memo(function DocumentPanel({
  tab,
}: {
  tab: WorkspaceController["current"];
  mode: string;
  status: string;
}) {
  return <App host={tab.host} mode={tab.doc.draft.mode} />;
});
function Workbench({ desk: d }: { desk: WorkspaceController }) {
  const { dir } = useLocale(),
    fa = d.fa;
  const viewport = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState("");
  const [setup, setSetup] = useState(false);
  const tab = d.current,
    doc = tab.doc,
    compare = tab.host.comparison;
  const selected = d.tabs.find((t) => t.id === d.selected);
  const [visited] = useState(() => new Set<string>());
  visited.add(tab.id);
  useLayoutEffect(() => {
    const root = viewport.current!;
    root.replaceChildren(tab.panel);
    const area = tab.panel.querySelector<HTMLTextAreaElement>(
      "textarea.markdown-editor",
    );
    if (!tab.host.comparison && area && doc.draft.selection)
      area.setSelectionRange(...doc.draft.selection);
    const scroll = tab.host.comparison ? 0 : doc.draft.scroll;
    window.scrollTo(0, scroll);
    const frame = requestAnimationFrame(() => window.scrollTo(0, scroll));
    const selectedTab = document.querySelector<HTMLElement>(
      ".pw-strip [aria-selected=true]",
    );
    const revealTab = () => {
      const slot = selectedTab?.parentElement,
        strip = slot?.parentElement;
      if (!strip || !slot) return;
      const item = slot.getBoundingClientRect(),
        bounds = strip.getBoundingClientRect();
      if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right)
        strip.scrollLeft += item.right - bounds.right;
    };
    revealTab();
    window.addEventListener("resize", revealTab);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", revealTab);
      tab.panel.remove();
    };
  }, [tab, doc]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !(e.metaKey || e.ctrlKey))
        return;
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        void d.save(doc, e.shiftKey);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [d, doc]);
  const tabs = d.tabs.map((t) => {
    const name = tabLabel(t),
      isDoc = !t.host.comparison;
    return (
      <div
        className="pw-tab"
        key={t.id}
        data-active={t === tab}
        draggable
        onDragStart={(e) =>
          e.dataTransfer.setData("application/x-parsiword-tab", t.id)
        }
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          d.reorder(
            e.dataTransfer.getData("application/x-parsiword-tab"),
            t.id,
          );
        }}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={(e) => {
          if (e.button === 1) d.close(t.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu(t.id);
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          className="min-w-0 shrink"
          aria-selected={tab === t}
          tabIndex={tab === t ? 0 : -1}
          onKeyDown={(event) => {
            const arrows =
              event.key === "ArrowLeft" || event.key === "ArrowRight";
            if (!arrows && event.key !== "Home" && event.key !== "End") return;
            event.preventDefault();
            const offset =
              (event.key === "ArrowRight" ? 1 : -1) * (dir === "rtl" ? -1 : 1);
            const index =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? d.tabs.length - 1
                  : (d.tabs.indexOf(t) + offset + d.tabs.length) %
                    d.tabs.length;
            d.activate(d.tabs[index].id);
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(".pw-strip [aria-selected=true]")
                ?.focus({ preventScroll: true }),
            );
          }}
          aria-label={name}
          title={(t.doc.draft.file?.path ?? name) + " · " + d.status(t.doc)}
          onClick={() => d.activate(t.id)}
        >
          {!isDoc || selected === t ? (
            <GitCompare />
          ) : t.doc.draft.pinned ? (
            <Pin />
          ) : (
            <FileText />
          )}
          <bdi className="truncate">{name}</bdi>
          <span className="pw-state" aria-label={d.status(t.doc)}>
            {t.doc.conflict !== undefined || t.doc.issue
              ? "!"
              : t.doc.writing
                ? "…"
                : t.doc.dirty
                  ? "●"
                  : "✓"}
          </span>
        </Button>
        <Menu
          dir={dir}
          open={menu === t.id}
          onOpenChange={(v) => setMenu(v ? t.id : "")}
        >
          <Trigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={(fa ? "گزینه‌های زبانه " : "Tab options ") + name}
            >
              <Ellipsis />
            </Button>
          </Trigger>
          <Content className="min-w-52">
            {isDoc && (
              <Group>
                <Item
                  onSelect={() => {
                    d.selected = t.id;
                    d.refresh();
                  }}
                >
                  {fa ? "انتخاب برای مقایسه" : "Select for Compare"}
                </Item>
                <Item
                  disabled={!selected || selected === t}
                  onSelect={() => selected && d.compare(t.doc, selected.doc)}
                >
                  {fa ? "مقایسه با سند انتخاب‌شده" : "Compare with Selected"}
                </Item>
                <Item
                  onSelect={() => {
                    t.doc.draft.pinned = !t.doc.draft.pinned;
                    d.sort();
                  }}
                >
                  {t.doc.draft.pinned
                    ? fa
                      ? "برداشتن سنجاق"
                      : "Unpin"
                    : fa
                      ? "سنجاق کردن"
                      : "Pin"}
                </Item>
                <Divider />
                {(["combined", "source", "rendered"] as const).map(
                  (mode, i) => (
                    <Choice
                      key={mode}
                      checked={t.doc.draft.mode === mode}
                      onSelect={() => {
                        t.doc.draft.mode = mode;
                        d.changed();
                      }}
                    >
                      {
                        (fa
                          ? ["نمای ترکیبی", "فقط منبع", "فقط نتیجه"]
                          : ["Combined", "Source only", "Result only"])[i]
                      }
                    </Choice>
                  ),
                )}
              </Group>
            )}
            <Divider />
            <Group>
              <Item onSelect={() => d.close(t.id, true)}>
                {fa ? "بستن سایر زبانه‌ها" : "Close other tabs"}
              </Item>
              <Item onSelect={() => d.close(t.id)}>
                {fa ? "بستن زبانه" : "Close tab"}
              </Item>
            </Group>
          </Content>
        </Menu>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={(fa ? "بستن " : "Close ") + name}
          onClick={() => d.close(t.id)}
        >
          <X />
        </Button>
      </div>
    );
  });
  return (
    <div className="pw-desk" dir={dir}>
      <nav className="pw-tabs" aria-label={fa ? "سندها" : "Documents"}>
        <Menu dir={dir}>
          <Trigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={fa ? "فهرست زبانه‌ها" : "Tab list"}
            >
              <ChevronDown />
            </Button>
          </Trigger>
          <Content className="min-w-52">
            <Group>
              {d.tabs.map((t) => (
                <Item key={t.id} onSelect={() => d.activate(t.id)}>
                  {t === tab && <Check />}
                  <bdi className="truncate">{tabLabel(t)}</bdi>
                </Item>
              ))}
              <Divider />
              <Item disabled={!d.closed} onSelect={() => void d.reopen()}>
                {fa ? "بازگرداندن زبانهٔ بسته" : "Reopen closed tab"}
              </Item>
            </Group>
          </Content>
        </Menu>
        <div
          role="tablist"
          aria-label={fa ? "سندهای باز" : "Open documents"}
          className="pw-strip"
        >
          {tabs}
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={fa ? "زبانهٔ جدید" : "New tab"}
          onClick={() => d.create()}
        >
          <Plus />
        </Button>
        <div className="flex-1" />
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={doc.writing}
          aria-label={fa ? "ذخیرهٔ سند" : "Save document"}
          title={d.status(doc) + " (Ctrl+S)"}
          onClick={() => void d.save(doc)}
        >
          <Save />
        </Button>
        <Menu dir={dir}>
          <Trigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={fa ? "تنظیمات زبانه‌ها" : "Workspace settings"}
            >
              <Settings2 />
            </Button>
          </Trigger>
          <Content className="min-w-56" align="end">
            <Group>
              <Choice
                checked={d.auto}
                onCheckedChange={(v) => d.setAuto(v === true)}
              >
                {fa ? "ذخیرهٔ خودکار فایل" : "Auto save files"}
              </Choice>
              <Item onSelect={() => void d.save(doc, true)}>
                {fa ? "ذخیره به‌عنوان…" : "Save as…"}
              </Item>
              <Item
                disabled={!doc.draft.file || doc.writing}
                onSelect={() => void doc.check()}
              >
                {fa ? "بررسی تغییرات فایل" : "Check for file changes"}
              </Item>
              <Divider />
              <Item onSelect={() => setSetup(true)}>
                {fa ? "اتصال به Zed و ویرایشگرها" : "Connect Zed and editors"}
              </Item>
            </Group>
          </Content>
        </Menu>
      </nav>
      {(d.problem || d.storageError || doc.issue) && (
        <div className="pw-notice" role="alert">
          {d.problem ||
            (d.storageError
              ? fa
                ? "پیش‌نویس ذخیره نشد. یک نسخه از فایل بگیر."
                : "Draft not saved. Save a copy."
              : fa
                ? "فایل در دسترس نیست یا بیش از حد بزرگ است. مجوز دسترسی را بررسی کن."
                : "File inaccessible or too large. Check access.")}
          {doc.issue && (
            <Button variant="outline" onClick={() => void d.save(doc)}>
              {fa ? "تلاش دوباره" : "Retry"}
            </Button>
          )}
          {d.problem && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                d.problem = "";
                d.refresh();
              }}
            >
              <X />
            </Button>
          )}
        </div>
      )}
      {doc.conflict !== undefined && (
        <section role="alert" className="pw-notice">
          <strong>
            {fa
              ? "فایل تغییر کرده و ذخیرهٔ خودکار متوقف شده."
              : "File changed. Auto save paused."}
          </strong>
          {!tab.disk && (
            <Button size="sm" onClick={() => d.reviewDisk(doc)}>
              {fa ? "مقایسه" : "Compare versions"}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (
                confirm(
                  fa
                    ? "تغییرات روی دیسک جایگزین شوند؟"
                    : "Overwrite disk version?",
                )
              )
                void doc.save(true, true);
            }}
          >
            {fa ? "نگه داشتن متن من" : "Keep my changes"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (
                confirm(
                  fa
                    ? "ویرایش‌های من کنار گذاشته شوند؟"
                    : "Discard local changes?",
                )
              )
                doc.useDisk();
            }}
          >
            {fa ? "بارگذاری از دیسک" : "Use disk version"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void d.save(doc, true)}
          >
            {fa ? "ذخیره در فایل جدید" : "Save a copy"}
          </Button>
        </section>
      )}
      <div ref={viewport} className="pw-viewport" />
      {d.tabs.map((t) =>
        !t.host.comparison && visited.has(t.id)
          ? createPortal(
              <DocumentPanel
                tab={t}
                mode={t.doc.draft.mode}
                status={d.status(t.doc)}
              />,
              t.panel,
              t.id,
            )
          : null,
      )}
      {compare &&
        createPortal(
          <ComparisonWorkspace host={tab.host} onFocusSide={ignore} />,
          tab.panel,
          tab.id,
        )}
      {setup && <EditorSetup close={() => setSetup(false)} />}
    </div>
  );
}
