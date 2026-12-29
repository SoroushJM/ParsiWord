import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import windows from "./editor-setup/windows.tasks.json";
import linux from "./editor-setup/linux.tasks.json";
import mac from "./editor-setup/mac.tasks.json";
import keymap from "./editor-setup/keymap.json";

const onWindows = process.platform === "win32";
const sh = onWindows
  ? join(process.env.ProgramFiles || "C:\\Program Files", "Git/bin/sh.exe")
  : "/bin/sh";
const stem = "آزمون فارسی [۱] ' & $(echo test) $USER %HOME% ; !";
const examples = join(import.meta.dirname, "editor-setup");

it("binds the Zed shortcut to a task saving the current file on each OS", () => {
  for (const [task] of [windows, linux, mac]) {
    expect(keymap).toEqual([
      {
        context: "Editor && mode == full",
        bindings: { "ctrl-alt-m": ["task::Spawn", { task_name: task.label }] },
      },
    ]);
    expect(task.save).toBe("current");
    // Zed substitutes its variables in the command before the shell sees it.
    expect(task.command).not.toContain("$ZED_FILE");
    expect(task.env).toEqual({ PARSIWORD_FILE: "$ZED_FILE" });
  }
});

it.runIf(onWindows)(
  "passes the literal Windows path to Invoke-Item and rejects other extensions",
  () => {
    const [{ shell, command }] = windows;
    expect(shell).toEqual({
      with_arguments: { program: "powershell.exe", args: ["-NoProfile"] },
    });
    const { program, args } = shell.with_arguments;
    const stub =
      "function Invoke-Item { param([string] $LiteralPath) [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($LiteralPath)) }; ";
    for (const ext of [".md", ".MarkDown", ".md.exe"]) {
      const file = "C:\\فایل‌ها\\" + stem + ext;
      const output = execFileSync(program, [...args, "-C", stub + command], {
        env: { ...process.env, PARSIWORD_FILE: file },
        encoding: "utf8",
        windowsHide: true,
      });
      expect(Buffer.from(output.trim(), "base64").toString()).toBe(
        ext.endsWith("exe") ? "" : file,
      );
    }
  },
  15000,
);

for (const [opener, [task]] of [
  ["open", mac],
  ["xdg-open", linux],
] as const) {
  it.runIf(existsSync(sh))(
    "passes exactly one literal path to " + opener,
    () => {
      const cwd = mkdtempSync(join(tmpdir(), "parsiword-sh-"));
      try {
        expect(task.shell).toEqual({ program: "/bin/sh" });
        writeFileSync(
          join(cwd, opener),
          '#!/bin/sh\n[ "$#" = 1 ] || exit 1\nprintf "%s" "$1"\n',
          { mode: 0o700 },
        );
        for (const ext of [".MD", ".markdown", ".md.sh"]) {
          const file = '/مسیر/"quoted" `echo test` ' + stem + ext;
          const output = execFileSync(
            sh,
            ["-c", 'PATH="$PWD:$PATH"; ' + task.command],
            {
              cwd,
              env: { ...process.env, PARSIWORD_FILE: file },
              encoding: "utf8",
              windowsHide: true,
            },
          );
          expect(output).toBe(ext.endsWith("sh") ? "" : file);
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

// Optional runtime tests. No editor settings, file associations or actual launchers are used.
const { PARSIWORD_NVIM: nvim, PARSIWORD_PYTHON: python } = process.env;
it.runIf(nvim)(
  "runs the Neovim hook once on reading a local Markdown buffer",
  () => {
    const cwd = mkdtempSync(join(tmpdir(), "parsiword-nvim-"));
    try {
      const file = join(cwd, stem + ".Markdown");
      writeFileSync(file, "test");
      writeFileSync(join(cwd, "note.txt"), "test");
      writeFileSync(
        join(cwd, "check.lua"),
        `
    local calls = {}
    vim.system = function(cmd, opts)
      table.insert(calls, opts.env and opts.env.PARSIWORD_FILE or cmd[2])
    end
    dofile(vim.env.EXAMPLE)
    dofile(vim.env.EXAMPLE)
    vim.cmd.edit("note.txt")
    vim.cmd.edit(vim.fn.fnameescape(vim.env.DOCUMENT))
    vim.cmd("doautocmd BufReadPost")
    assert(vim.deep_equal(calls, {vim.env.DOCUMENT}), vim.inspect(calls))
  `,
      );
      execFileSync(
        nvim!,
        ["--headless", "-u", "NONE", "-i", "NONE", "-n", "-l", "check.lua"],
        {
          cwd,
          env: {
            ...process.env,
            XDG_DATA_HOME: cwd,
            XDG_CONFIG_HOME: cwd,
            XDG_STATE_HOME: cwd,
            XDG_CACHE_HOME: cwd,
            DOCUMENT: file.split("\\").join("/"),
            EXAMPLE: join(examples, "init.lua"),
          },
          windowsHide: true,
        },
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it.runIf(python)(
  "launches only local Markdown files from Sublime Text's on_load",
  () => {
    execFileSync(
      python!,
      [
        "-I",
        "-B",
        "-c",
        `
import os, runpy, subprocess, sys
from unittest.mock import Mock, patch
sys.modules["sublime_plugin"] = Mock(EventListener=object)
listener = runpy.run_path(sys.argv[1])["ParsiWordListener"]()
view = Mock()
for platform, opener in [("win32", None), ("darwin","open"), ("linux","xdg-open")]:
    with patch.object(sys, "platform", platform), patch.object(os, "startfile", create=True) as start, patch.object(subprocess, "Popen") as run, patch.object(os.path, "isfile", side_effect=lambda path: path != "missing.md"):
        path = sys.argv[2] + ".MD"
        for file in [None, "other.md.exe", "missing.md", path]:
            view.file_name.return_value = file
            listener.on_load(view)
        if opener:
            run.assert_called_once_with([opener, path])
            start.assert_not_called()
        else:
            start.assert_called_once_with(path)
            run.assert_not_called()
`,
        join(examples, "ParsiWord.py"),
        stem,
      ],
      { windowsHide: true },
    );
  },
);
