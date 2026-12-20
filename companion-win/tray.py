"""
Optional lightweight Windows System Tray icon for NOVA OS Companion.
Gracefully degrades if `pystray` or `Pillow` are not installed.
Menu: Open NOVA | Restart Server | View Logs | Quit
"""

from __future__ import annotations

import os
import subprocess
import sys
import webbrowser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
LOG_PATH = BASE_DIR / "nova-companion.log"
APP_URL = "http://127.0.0.1:8765"


def open_nova() -> None:
    for browser in (
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    ):
        if Path(browser).exists():
            subprocess.Popen([browser, f"--app={APP_URL}", "--window-size=1280,820"])
            return
    webbrowser.open(APP_URL)


def view_logs() -> None:
    if LOG_PATH.exists():
        os.startfile(str(LOG_PATH))  # type: ignore[attr-defined]


def run_tray(on_restart=None, on_quit=None) -> bool:
    try:
        import pystray  # type: ignore
        from PIL import Image, ImageDraw  # type: ignore
    except ImportError:
        return False

    img = Image.new("RGBA", (64, 64), (3, 6, 12, 255))
    draw = ImageDraw.Draw(img)
    draw.ellipse((8, 8, 56, 56), outline=(72, 232, 255, 255), width=4)
    draw.polygon([(32, 16), (48, 32), (32, 48), (16, 32)], fill=(72, 232, 255, 210))

    menu = pystray.Menu(
        pystray.MenuItem("Open NOVA", lambda: open_nova(), default=True),
        pystray.MenuItem("Restart Server", lambda: on_restart() if on_restart else None),
        pystray.MenuItem("View Logs", lambda: view_logs()),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Quit", lambda icon: (on_quit() if on_quit else None, icon.stop())),
    )
    tray = pystray.Icon("nova-os", img, "NOVA OS Companion", menu)
    tray.run()
    return True
