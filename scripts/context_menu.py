"""Register / unregister Windows right-click context menu & Open With entry for .tex files (HKCU, no admin needed).

Registers:
1. HKCU\\Software\\Classes\\SystemFileAssociations\\.tex\\shell\\TeXAnnotator
   (classic right-click menu on .tex files)
2. HKCU\\Software\\Classes\\*\\shell\\TeXAnnotator with AppliesTo="System.FileName:*.tex"
   (works even when .tex has no ProgId or a custom UserChoice)
3. HKCU\\Software\\Classes\\TeXAnnotator.tex + HKCU\\Software\\Classes\\.tex\\OpenWithProgids
   (appears directly inside Windows 11 top-level "打开方式 / Open with" submenu!)
4. Notifies Windows Explorer via SHChangeNotify so changes take effect immediately.
"""

from __future__ import annotations

import argparse
import ctypes
import shutil
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent

SFA_KEY = r"Software\Classes\SystemFileAssociations\.tex\shell\TeXAnnotator"
STAR_KEY = r"Software\Classes\*\shell\TeXAnnotator"
PROGID = "TeXAnnotator.tex"
PROGID_KEY = rf"Software\Classes\{PROGID}"
OPENWITH_KEY = r"Software\Classes\.tex\OpenWithProgids"


def _find_pythonw() -> str:
    bundled = APP_DIR / "runtime" / "python" / "pythonw.exe"
    if bundled.is_file():
        return str(bundled)
    cur = Path(sys.executable)
    sib = cur.with_name("pythonw.exe")
    if sib.is_file():
        return str(sib)
    found = shutil.which("pythonw")
    if found:
        return found
    return str(cur)


def _notify_shell() -> None:
    try:
        # SHCNE_ASSOCCHANGED = 0x08000000, SHCNF_IDLIST = 0x0000
        ctypes.windll.shell32.SHChangeNotify(0x08000000, 0x0000, None, None)
    except Exception:
        pass


def _delete_tree(root, subkey: str) -> None:
    import winreg

    try:
        with winreg.OpenKey(root, subkey, 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
            while True:
                try:
                    child = winreg.EnumKey(key, 0)
                    _delete_tree(root, f"{subkey}\\{child}")
                except OSError:
                    break
        winreg.DeleteKey(root, subkey)
    except FileNotFoundError:
        pass


def register() -> None:
    import winreg

    pyw = _find_pythonw()
    server_py = str(APP_DIR / "server.py")
    cmd = f'"{pyw}" "{server_py}" --open-file "%1"'

    # 1. SystemFileAssociations\.tex\shell\TeXAnnotator
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, SFA_KEY) as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "用 TeX Annotator 打开")
        winreg.SetValueEx(key, "Icon", 0, winreg.REG_SZ, "shell32.dll,70")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, SFA_KEY + r"\command") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, cmd)

    # 2. *\shell\TeXAnnotator filtered to *.tex via AppliesTo (fallback when .tex has custom ProgId)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, STAR_KEY) as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "用 TeX Annotator 打开")
        winreg.SetValueEx(key, "Icon", 0, winreg.REG_SZ, "shell32.dll,70")
        winreg.SetValueEx(key, "AppliesTo", 0, winreg.REG_SZ, "System.FileName:*.tex")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, STAR_KEY + r"\command") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, cmd)

    # 3. ProgId + OpenWithProgids so Windows 11 top-level "打开方式" shows TeX Annotator directly!
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, PROGID_KEY) as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "TeX Annotator")
        winreg.SetValueEx(key, "FriendlyTypeName", 0, winreg.REG_SZ, "LaTeX Document (TeX Annotator)")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, PROGID_KEY + r"\DefaultIcon") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "shell32.dll,70")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, PROGID_KEY + r"\shell\open") as key:
        winreg.SetValueEx(key, "FriendlyAppName", 0, winreg.REG_SZ, "TeX Annotator")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, PROGID_KEY + r"\shell\open\command") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, cmd)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, OPENWITH_KEY) as key:
        winreg.SetValueEx(key, PROGID, 0, winreg.REG_NONE, b"")

    _notify_shell()

    print("Registered Windows right-click menu & Open With entry successfully!")
    print("  1) Top-level Win11 menu: 右键 .tex -> 打开方式 -> TeX Annotator")
    print("  2) Classic menu (显示更多选项 / Win10): 右键 .tex -> 用 TeX Annotator 打开")
    print(f"  Command: {cmd}")


def unregister() -> None:
    import winreg

    _delete_tree(winreg.HKEY_CURRENT_USER, SFA_KEY)
    _delete_tree(winreg.HKEY_CURRENT_USER, STAR_KEY)
    _delete_tree(winreg.HKEY_CURRENT_USER, PROGID_KEY)
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, OPENWITH_KEY, 0, winreg.KEY_WRITE) as key:
            winreg.DeleteValue(key, PROGID)
    except FileNotFoundError:
        pass
    _notify_shell()
    print("Removed TeX Annotator from Windows .tex right-click & Open With menus.")


def status() -> None:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, SFA_KEY + r"\command") as key:
            val, _ = winreg.QueryValueEx(key, "")
            print(f"Registered: YES\nCommand: {val}")
    except FileNotFoundError:
        print("Registered: NO")


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Manage Windows .tex right-click menu for TeX Annotator")
    parser.add_argument("action", choices=["register", "unregister", "status"])
    args = parser.parse_args()
    if args.action == "register":
        register()
    elif args.action == "unregister":
        unregister()
    else:
        status()


if __name__ == "__main__":
    main()
