import os
import subprocess
import sys

import sublime_plugin


class ParsiWordListener(sublime_plugin.EventListener):
    def on_load(self, view):
        file = view.file_name()
        if not file or not file.lower().endswith((".md", ".markdown")):
            return
        if not os.path.isfile(file):
            return
        if sys.platform == "win32":
            os.startfile(file)
        else:
            opener = "open" if sys.platform == "darwin" else "xdg-open"
            subprocess.Popen([opener, file])
