"""Build a clean, zero-dependency Windows portable ZIP release of TeX Annotator.

Output: dist/TeX-Annotator-Portable-Win64.zip
"""

from __future__ import annotations

import zipfile
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = APP_DIR / "dist"
ZIP_NAME = "TeX-Annotator-Portable-Win64.zip"
ROOT_FOLDER_IN_ZIP = "TeX-Annotator"

INCLUDE_ITEMS = [
    "start.bat",
    "register_context_menu.bat",
    "unregister_context_menu.bat",
    "server.py",
    "README.md",
    "AI_ANNOTATION_GUIDE.md",
    "LICENSE",
    "backend",
    "web",
    "runtime",
    "scripts/ai_annotate.py",
    "scripts/context_menu.py",
]

EXCLUDE_NAMES = {
    "__pycache__",
    ".DS_Store",
    "Thumbs.db",
}
EXCLUDE_SUFFIXES = {".pyc", ".pyo", ".tmp"}


def should_skip(p: Path) -> bool:
    if any(part in EXCLUDE_NAMES for part in p.parts):
        return True
    if p.suffix.lower() in EXCLUDE_SUFFIXES:
        return True
    return False


def main() -> None:
    # Sanity checks
    katex_js = APP_DIR / "web" / "vendor" / "katex" / "katex.min.js"
    py_exe = APP_DIR / "runtime" / "python" / "python.exe"
    if not katex_js.is_file():
        raise FileNotFoundError(
            "Missing offline KaTeX! Run `python scripts/fetch_runtime.py` first."
        )
    if not py_exe.is_file():
        raise FileNotFoundError(
            "Missing portable Python runtime! Run `python scripts/fetch_runtime.py` first."
        )

    # Ensure start.bat has strict Windows CRLF line endings
    bat_path = APP_DIR / "start.bat"
    bat_bytes = bat_path.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    bat_path.write_bytes(bat_bytes)

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_zip = DIST_DIR / ZIP_NAME

    file_count = 0
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for rel in INCLUDE_ITEMS:
            target = APP_DIR / rel
            if not target.exists():
                continue
            if target.is_file():
                arc = f"{ROOT_FOLDER_IN_ZIP}/{rel}"
                zf.write(target, arc)
                file_count += 1
            else:
                for sub in sorted(target.rglob("*")):
                    if not sub.is_file() or should_skip(sub):
                        continue
                    rel_sub = sub.relative_to(APP_DIR).as_posix()
                    arc = f"{ROOT_FOLDER_IN_ZIP}/{rel_sub}"
                    zf.write(sub, arc)
                    file_count += 1

    size_mb = out_zip.stat().st_size / (1024 * 1024)
    print(f"Built portable release: {out_zip}")
    print(f"Files packed: {file_count} | Size: {size_mb:.2f} MB")


if __name__ == "__main__":
    main()
