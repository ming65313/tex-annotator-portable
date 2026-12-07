"""Download offline KaTeX assets + official Windows x64 Embeddable Python runtime.

Run once before packaging to make TeX Annotator 100% self-contained and offline-ready.
"""

from __future__ import annotations

import io
import re
import urllib.request
import zipfile
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
KATEX_VERSION = "0.16.11"
KATEX_BASE = f"https://cdn.jsdelivr.net/npm/katex@{KATEX_VERSION}/dist"
KATEX_DIR = APP_DIR / "web" / "vendor" / "katex"

PYTHON_EMBED_URLS = [
    ("3.12.9", "https://www.python.org/ftp/python/3.12.9/python-3.12.9-embed-amd64.zip"),
    ("3.12.8", "https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip"),
    ("3.13.2", "https://www.python.org/ftp/python/3.13.2/python-3.13.2-embed-amd64.zip"),
]
RUNTIME_DIR = APP_DIR / "runtime" / "python"


def fetch_bytes(url: str, timeout: int = 45) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "TeX-Annotator-Builder/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def ensure_katex() -> None:
    if (KATEX_DIR / "katex.min.js").is_file() and (KATEX_DIR / "katex.min.css").is_file():
        fonts_dir = KATEX_DIR / "fonts"
        if fonts_dir.is_dir() and len(list(fonts_dir.glob("*.woff2"))) >= 15:
            print(f"[OK] Offline KaTeX already cached in {KATEX_DIR}")
            return

    print(f"[1/2] Downloading KaTeX {KATEX_VERSION} + fonts...")
    KATEX_DIR.mkdir(parents=True, exist_ok=True)
    js_bytes = fetch_bytes(f"{KATEX_BASE}/katex.min.js")
    (KATEX_DIR / "katex.min.js").write_bytes(js_bytes)

    css_bytes = fetch_bytes(f"{KATEX_BASE}/katex.min.css")
    (KATEX_DIR / "katex.min.css").write_bytes(css_bytes)
    css_text = css_bytes.decode("utf-8", errors="replace")

    fonts = sorted(set(re.findall(r"fonts/[A-Za-z0-9_.-]+\.woff2", css_text)))
    (KATEX_DIR / "fonts").mkdir(parents=True, exist_ok=True)
    for idx, rel_font in enumerate(fonts, start=1):
        data = fetch_bytes(f"{KATEX_BASE}/{rel_font}")
        (KATEX_DIR / rel_font).write_bytes(data)
        if idx % 5 == 0 or idx == len(fonts):
            print(f"      fonts {idx}/{len(fonts)}")
    print(f"[OK] KaTeX {KATEX_VERSION} cached ({len(fonts)} woff2 fonts).")


def ensure_embed_python() -> None:
    py_exe = RUNTIME_DIR / "python.exe"
    if py_exe.is_file():
        print(f"[OK] Embeddable Python already cached in {RUNTIME_DIR}")
        return

    print("[2/2] Downloading official Windows x64 Embeddable Python...")
    last_err = None
    for ver, url in PYTHON_EMBED_URLS:
        try:
            print(f"      trying Python {ver}: {url}")
            zip_bytes = fetch_bytes(url, timeout=90)
            RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
                zf.extractall(RUNTIME_DIR)
            if not py_exe.is_file():
                raise RuntimeError("python.exe missing after extract")
            print(f"[OK] Extracted Python {ver} embeddable runtime ({len(zip_bytes) / 1024 / 1024:.2f} MB zip).")
            return
        except Exception as exc:
            last_err = exc
            print(f"      failed ({ver}): {exc}")
    raise RuntimeError(f"Could not download Windows embeddable Python: {last_err}")


def main() -> None:
    ensure_katex()
    ensure_embed_python()
    print("All offline portable runtime assets are ready!")


if __name__ == "__main__":
    main()
