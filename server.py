"""TeX Annotator — Local Web Server (Python 3 stdlib only, zero external dependencies)."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
import threading
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

# Ensure backend package is importable regardless of cwd
APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from backend.annotations import (
    add_reply,
    apply_suggestion,
    create_annotation,
    delete_annotation,
    export_ai_prompt,
    export_markdown,
    export_tex_with_comments,
    load_sidecar,
    reconcile_annotations,
    save_sidecar,
    sidecar_sha256,
    update_annotation,
)
from backend.compiler import (
    clean_aux_files,
    compile_tex,
    detect_recommended_recipe,
    get_available_recipes,
    list_aux_files,
)
from backend.prefs import PrefsStore
from backend.snapshots import (
    compute_restore_diff,
    create_snapshot,
    delete_snapshot,
    ensure_file_tracked,
    list_snapshots,
    normalized_sha256,
    read_snapshot_content,
    toggle_snapshot_pin,
)
from backend.tex_meta import collect_project_context
from backend.workspace import WorkspaceManager

SERVER_VERSION = "2026.12.07.6"
WEB_DIR = APP_DIR / "web"

EXTRA_MIMES = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
}


class AppState:
    def __init__(
        self,
        root: Path,
        default_file: str | None = None,
        startup_source: str = "none",
        prefs: PrefsStore | None = None,
    ):
        self.ws = WorkspaceManager(root)
        self.default_file = default_file
        self.startup_source = startup_source
        self.prefs = prefs or PrefsStore(APP_DIR)
        self.lock = threading.Lock()


def _read_windows_clipboard(max_chars: int = 300) -> str:
    """Fast, zero-subprocess Win32 CF_UNICODETEXT clipboard reader."""
    if os.name != "nt":
        return ""
    import ctypes

    CF_UNICODETEXT = 13
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    user32.OpenClipboard.restype = ctypes.c_int
    user32.GetClipboardData.argtypes = [ctypes.c_uint]
    user32.GetClipboardData.restype = ctypes.c_void_p
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = ctypes.c_int
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.restype = ctypes.c_int

    if not user32.OpenClipboard(None):
        return ""
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return ""
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return ""
        try:
            text = ctypes.wstring_at(ptr)
            return text[:max_chars] if text else ""
        finally:
            kernel32.GlobalUnlock(handle)
    except Exception:
        return ""
    finally:
        user32.CloseClipboard()


def make_handler(state: AppState):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            # Keep terminal output compact and safe under pythonw.exe (where stderr may be None)
            if args and str(args[0]).startswith("GET /api/file/watch"):
                return
            if sys.stderr is not None:
                try:
                    sys.stderr.write(f"[tex-annotator] {self.address_string()} - {fmt % args}\n")
                except Exception:
                    pass

        def _send_json(self, payload: Any, status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_error_json(self, status: int, message: str) -> None:
            self._send_json({"error": message}, status=status)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def _serve_static(self, url_path: str) -> None:
            rel = url_path.lstrip("/") or "index.html"
            rel = urllib.parse.unquote(rel)
            target = (WEB_DIR / rel).resolve()
            try:
                target.relative_to(WEB_DIR.resolve())
            except ValueError:
                self._send_error_json(403, "Forbidden")
                return
            if not target.is_file():
                self._send_error_json(404, f"Not found: {rel}")
                return
            data = target.read_bytes()
            ext = target.suffix.lower()
            ctype = EXTRA_MIMES.get(ext) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            try:
                if path == "/api/clipboard":
                    self._send_json({"text": _read_windows_clipboard()})
                    return

                if path == "/api/config":
                    has_local_katex = (WEB_DIR / "vendor" / "katex" / "katex.min.js").is_file()
                    prefs = state.prefs.load()
                    self._send_json(
                        {
                            "workspaceRoot": str(state.ws.root),
                            "appDir": str(APP_DIR),
                            "serverVersion": SERVER_VERSION,
                            "defaultFile": state.default_file,
                            "startupSource": state.startup_source,
                            "prefs": prefs,
                            "recipes": get_available_recipes(),
                            "hasLocalKatex": has_local_katex,
                        }
                    )
                    return

                if path == "/api/pdf":
                    rel = (qs.get("path") or [""])[0]
                    pdf_path = state.ws.resolve_safe(rel)
                    if not pdf_path.is_file() or pdf_path.suffix.lower() != ".pdf":
                        self._send_error_json(404, f"PDF not found: {rel}")
                        return
                    data = pdf_path.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/pdf")
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Content-Disposition", f'inline; filename="{pdf_path.name}"')
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(data)
                    return

                if path == "/api/aux":
                    rel = (qs.get("path") or [""])[0]
                    scope = (qs.get("scope") or ["stem"])[0]
                    file_path = state.ws.resolve_safe(rel)
                    items = list_aux_files(file_path, scope=scope)
                    total_bytes = sum(int(x.get("size") or 0) for x in items)
                    self._send_json({"files": items, "count": len(items), "totalBytes": total_bytes})
                    return

                if path == "/api/tree":
                    self._send_json(
                        {
                            "root": str(state.ws.root),
                            "tree": state.ws.list_tree(),
                        }
                    )
                    return

                if path == "/api/file":
                    rel = (qs.get("path") or [""])[0]
                    info = state.ws.read_file(rel)
                    file_path = state.ws.resolve_safe(rel)
                    with state.lock:
                        # Record initial baseline or external changes (deduplicated by content hash)
                        ensure_file_tracked(file_path)
                        snaps = list_snapshots(file_path)
                        project_meta = collect_project_context(file_path, state.ws.root)
                        sidecar = reconcile_annotations(file_path, info["path"], info["content"])
                        ann_sha = sidecar_sha256(file_path)
                        # Persist last opened file automatically
                        prefs = state.prefs.update(
                            lastFile=str(file_path.resolve()),
                            lastRoot=str(state.ws.root),
                        )
                        df = (prefs.get("defaultFile") or "").strip()
                        is_default = bool(df and Path(df).resolve() == file_path.resolve())
                        rec_recipe = detect_recommended_recipe(file_path)
                    info["project"] = project_meta
                    info["annotations"] = sidecar.get("annotations", [])
                    info["annSha256"] = ann_sha
                    info["snapshotCount"] = len(snaps)
                    info["isDefaultFile"] = is_default
                    info["recommendedRecipe"] = rec_recipe
                    pdf_cand = file_path.with_suffix(".pdf")
                    info["pdfRelPath"] = state.ws.to_rel(pdf_cand) if pdf_cand.is_file() else ""
                    self._send_json(info)
                    return

                if path == "/api/snapshots":
                    rel = (qs.get("path") or [""])[0]
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    raw_bytes = file_path.read_bytes()
                    cur_text = raw_bytes.decode("utf-8", errors="replace").replace("\r\n", "\n")
                    cur_norm_sha = normalized_sha256(raw_bytes)
                    cur_lines = cur_text.count("\n") + 1
                    snaps = list_snapshots(file_path)
                    enriched = [
                        {
                            **s,
                            "isCurrent": (s.get("normSha256") or s.get("sha256")) == cur_norm_sha,
                            "lineDelta": int(s.get("lineCount") or 0) - cur_lines,
                        }
                        for s in snaps
                    ]
                    self._send_json(
                        {
                            "file": rel_norm,
                            "currentSha256": cur_norm_sha,
                            "currentLineCount": cur_lines,
                            "snapshots": enriched,
                        }
                    )
                    return

                if path == "/api/snapshots/content":
                    rel = (qs.get("path") or [""])[0]
                    snap_id = (qs.get("id") or [""])[0]
                    want_diff = (qs.get("diff") or ["0"])[0] == "1"
                    file_path = state.ws.resolve_safe(rel)
                    meta, content = read_snapshot_content(file_path, snap_id)
                    payload: dict[str, Any] = {"snapshot": meta, "content": content}
                    if want_diff:
                        cur_text = file_path.read_text(encoding="utf-8", errors="replace")
                        label = meta.get("localTime") or snap_id
                        payload["diff"] = compute_restore_diff(cur_text, content, f"快照 ({label})")
                    self._send_json(payload)
                    return

                if path == "/api/file/watch":
                    rel = (qs.get("path") or [""])[0]
                    stat_info = state.ws.stat_file(rel)
                    file_path = state.ws.resolve_safe(rel)
                    stat_info["annSha256"] = sidecar_sha256(file_path)
                    self._send_json(stat_info)
                    return

                if path == "/api/annotations":
                    rel = (qs.get("path") or [""])[0]
                    scope = (qs.get("scope") or ["file"])[0]
                    file_path = state.ws.resolve_safe(rel)
                    if scope == "project":
                        meta = collect_project_context(file_path, state.ws.root)
                        all_anns: list[dict[str, Any]] = []
                        for p_rel in meta["projectFiles"]:
                            try:
                                pf = state.ws.resolve_safe(p_rel)
                                text = pf.read_text(encoding="utf-8", errors="replace")
                                sc = reconcile_annotations(pf, p_rel, text)
                                all_anns.extend(sc.get("annotations", []))
                            except Exception:
                                continue
                        self._send_json({"scope": "project", "annotations": all_anns})
                    else:
                        info = state.ws.read_file(rel)
                        sc = reconcile_annotations(file_path, info["path"], info["content"])
                        self._send_json({"scope": "file", "annotations": sc.get("annotations", [])})
                    return

                if not path.startswith("/api/"):
                    self._serve_static(path)
                    return

                self._send_error_json(404, f"Unknown endpoint: {path}")
            except FileNotFoundError as exc:
                self._send_error_json(404, str(exc))
            except PermissionError as exc:
                self._send_error_json(403, str(exc))
            except ValueError as exc:
                self._send_error_json(400, str(exc))
            except Exception as exc:
                self._send_error_json(500, f"Internal error: {exc}")

        def do_POST(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            try:
                body = self._read_json_body()

                if path == "/api/shutdown":
                    self._send_json({"ok": True, "message": "Shutting down TeX Annotator..."})
                    threading.Timer(0.15, self.server.shutdown).start()
                    return

                if path == "/api/workspace":
                    new_root = body.get("root") or ""
                    p = state.ws.set_root(new_root)
                    state.prefs.update(lastRoot=str(p))
                    self._send_json({"workspaceRoot": str(p), "tree": state.ws.list_tree()})
                    return

                if path == "/api/prefs":
                    patch: dict[str, Any] = {}
                    if "defaultFile" in body:
                        raw_df = (body.get("defaultFile") or "").strip()
                        if raw_df:
                            resolved_df = state.ws.resolve_safe(raw_df)
                            patch["defaultFile"] = str(resolved_df)
                        else:
                            patch["defaultFile"] = ""
                    if "compileRecipe" in body:
                        patch["compileRecipe"] = (body.get("compileRecipe") or "auto").strip()
                    updated_prefs = state.prefs.update(**patch)
                    self._send_json({"prefs": updated_prefs})
                    return

                if path == "/api/open-external":
                    abs_raw = (body.get("absPath") or "").strip()
                    if not abs_raw:
                        self._send_error_json(400, "Missing absPath")
                        return
                    target = Path(abs_raw).expanduser().resolve()
                    if not target.is_file():
                        self._send_error_json(404, f"File not found: {abs_raw}")
                        return
                    with state.lock:
                        try:
                            rel = state.ws.to_rel(target)
                        except ValueError:
                            # File is outside current workspace root: switch root cleanly
                            parent_root = APP_DIR.parent.resolve()
                            try:
                                target.relative_to(parent_root)
                                state.ws.set_root(str(parent_root))
                            except ValueError:
                                state.ws.set_root(str(target.parent))
                            rel = state.ws.to_rel(target)
                        state.default_file = rel
                        state.startup_source = "external"
                        state.prefs.update(lastFile=str(target), lastRoot=str(state.ws.root))
                    self._send_json({"relPath": rel, "workspaceRoot": str(state.ws.root)})
                    return

                if path == "/api/compile":
                    rel = (body.get("path") or "").strip()
                    recipe = (body.get("recipe") or "auto").strip()
                    use_main = bool(body.get("useMainFile", True))
                    file_path = state.ws.resolve_safe(rel)
                    target_tex = file_path
                    if use_main:
                        meta = collect_project_context(file_path, state.ws.root)
                        main_rel = meta.get("mainFile")
                        if main_rel:
                            cand = state.ws.resolve_safe(main_rel)
                            if cand.is_file():
                                target_tex = cand
                    state.prefs.update(compileRecipe=recipe)
                    result = compile_tex(target_tex, recipe_id=recipe)
                    if result.get("pdfExists"):
                        result["pdfRelPath"] = state.ws.to_rel(Path(result["pdfAbsPath"]))
                    else:
                        result["pdfRelPath"] = ""
                    result["compiledFile"] = state.ws.to_rel(target_tex)
                    self._send_json(result)
                    return

                if path == "/api/open-pdf-external":
                    rel = (body.get("path") or "").strip()
                    pdf_path = state.ws.resolve_safe(rel)
                    if not pdf_path.is_file():
                        self._send_error_json(404, f"PDF not found: {rel}")
                        return
                    if hasattr(os, "startfile"):
                        os.startfile(str(pdf_path))
                    self._send_json({"ok": True, "path": str(pdf_path)})
                    return

                if path == "/api/aux/clean":
                    rel = (body.get("path") or "").strip()
                    scope = (body.get("scope") or "stem").strip()
                    file_path = state.ws.resolve_safe(rel)
                    res = clean_aux_files(file_path, scope=scope)
                    self._send_json(res)
                    return

                if path == "/api/annotations":
                    rel = body.get("file") or ""
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    with state.lock:
                        ann = create_annotation(file_path, rel_norm, body)
                    self._send_json(ann, status=201)
                    return

                if path.startswith("/api/annotations/") and path.endswith("/replies"):
                    ann_id = path.split("/")[3]
                    rel = body.get("file") or ""
                    reply_body = body.get("body") or ""
                    if not reply_body.strip():
                        self._send_error_json(400, "Reply body is empty")
                        return
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    with state.lock:
                        updated = add_reply(file_path, rel_norm, ann_id, reply_body)
                    self._send_json(updated)
                    return

                if path.startswith("/api/annotations/") and path.endswith("/rebind"):
                    ann_id = path.split("/")[3]
                    rel = body.get("file") or ""
                    new_anchor = body.get("anchor") or {}
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    with state.lock:
                        updated = update_annotation(
                            file_path,
                            rel_norm,
                            ann_id,
                            {
                                "anchor": new_anchor,
                                "anchorStatus": "valid",
                                "anchorType": body.get("anchorType") or "selection",
                            },
                        )
                    self._send_json(updated)
                    return

                if path == "/api/snapshots":
                    rel = body.get("path") or ""
                    note = body.get("note") or ""
                    file_path = state.ws.resolve_safe(rel)
                    with state.lock:
                        created = create_snapshot(file_path, reason="manual", note=note, pinned=True)
                    self._send_json(created, status=201)
                    return

                if path == "/api/snapshots/pin":
                    rel = body.get("path") or ""
                    snap_id = body.get("id") or ""
                    pinned = body.get("pinned")
                    file_path = state.ws.resolve_safe(rel)
                    with state.lock:
                        updated = toggle_snapshot_pin(file_path, snap_id, pinned=pinned)
                    self._send_json(updated)
                    return

                if path == "/api/file/restore-state":
                    rel = body.get("path") or ""
                    tex_content = body.get("content")
                    annotations_list = body.get("annotations")
                    snap_id = body.get("snapshotId")
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)

                    with state.lock:
                        if snap_id:
                            # Always back up the current file before restoring a historical snapshot
                            create_snapshot(file_path, reason="before_restore")
                            _, tex_content = read_snapshot_content(file_path, snap_id)
                        if tex_content is not None:
                            state.ws.write_file(rel_norm, tex_content)
                        if annotations_list is not None:
                            save_sidecar(
                                file_path,
                                {
                                    "version": 1,
                                    "file": rel_norm,
                                    "annotations": annotations_list,
                                },
                            )
                        info = state.ws.read_file(rel_norm)
                        project_meta = collect_project_context(file_path, state.ws.root)
                        if annotations_list is None:
                            sidecar = reconcile_annotations(file_path, rel_norm, info["content"])
                        else:
                            sidecar = load_sidecar(file_path, rel_norm)
                        ann_sha = sidecar_sha256(file_path)
                        snap_count = len(list_snapshots(file_path))
                    info["project"] = project_meta
                    info["annotations"] = sidecar.get("annotations", [])
                    info["annSha256"] = ann_sha
                    info["snapshotCount"] = snap_count
                    self._send_json(info)
                    return

                if path.startswith("/api/annotations/") and path.endswith("/apply"):
                    ann_id = path.split("/")[3]
                    rel = body.get("file") or ""
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    with state.lock:
                        # Always back up current file before applying AI suggestion
                        create_snapshot(file_path, reason="before_apply")
                        apply_suggestion(file_path, rel_norm, ann_id)
                        info = state.ws.read_file(rel_norm)
                        project_meta = collect_project_context(file_path, state.ws.root)
                        sidecar = load_sidecar(file_path, rel_norm)
                        ann_sha = sidecar_sha256(file_path)
                        snap_count = len(list_snapshots(file_path))
                    info["project"] = project_meta
                    info["annotations"] = sidecar.get("annotations", [])
                    info["annSha256"] = ann_sha
                    info["snapshotCount"] = snap_count
                    self._send_json(info)
                    return

                if path == "/api/export":
                    rel = body.get("file") or ""
                    mode = body.get("mode") or "markdown"
                    scope = body.get("scope") or "file"
                    only_open = bool(body.get("onlyOpen", False))
                    group_by = body.get("groupBy") or "file"
                    write_copy = bool(body.get("writeCopy", False))

                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    target_files: list[str] = [rel_norm]
                    if scope == "project" and mode in ("markdown", "ai_prompt"):
                        meta = collect_project_context(file_path, state.ws.root)
                        target_files = meta["projectFiles"] or [rel_norm]

                    annotations: list[dict[str, Any]] = []
                    file_contents: dict[str, str] = {}
                    for tf in target_files:
                        try:
                            p = state.ws.resolve_safe(tf)
                            txt = p.read_text(encoding="utf-8", errors="replace")
                            file_contents[tf] = txt
                            sc = load_sidecar(p, tf)
                            annotations.extend(sc.get("annotations", []))
                        except Exception:
                            continue

                    if mode == "markdown":
                        if only_open:
                            annotations = [a for a in annotations if a.get("status") != "resolved"]
                        out = export_markdown(annotations, title=Path(rel_norm).name, group_by=group_by)
                        self._send_json({"mode": mode, "content": out, "count": len(annotations)})
                        return

                    if mode == "ai_prompt":
                        out = export_ai_prompt(annotations, file_contents, only_open=only_open)
                        self._send_json({"mode": mode, "content": out, "count": len(annotations)})
                        return

                    if mode in ("tex_comments", "tex_todo"):
                        style = "todo" if mode == "tex_todo" else "comment"
                        tex_src = file_contents.get(rel_norm, "")
                        file_anns = [a for a in annotations if a.get("file") == rel_norm]
                        out = export_tex_with_comments(tex_src, file_anns, style=style, only_open=only_open)
                        written_path = None
                        if write_copy:
                            copy_path = file_path.with_name(f"{file_path.stem}.annotated{file_path.suffix}")
                            copy_path.write_text(out, encoding="utf-8")
                            written_path = state.ws.to_rel(copy_path)
                        self._send_json(
                            {
                                "mode": mode,
                                "content": out,
                                "count": len(file_anns),
                                "writtenPath": written_path,
                            }
                        )
                        return

                    self._send_error_json(400, f"Unsupported export mode: {mode}")
                    return

                self._send_error_json(404, f"Unknown endpoint: {path}")
            except KeyError as exc:
                self._send_error_json(404, str(exc))
            except FileNotFoundError as exc:
                self._send_error_json(404, str(exc))
            except PermissionError as exc:
                self._send_error_json(403, str(exc))
            except ValueError as exc:
                self._send_error_json(400, str(exc))
            except Exception as exc:
                self._send_error_json(500, f"Internal error: {exc}")

        def do_PUT(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            try:
                body = self._read_json_body()

                if path == "/api/file":
                    rel = body.get("path") or ""
                    content = body.get("content")
                    if content is None:
                        self._send_error_json(400, "Missing content")
                        return
                    with state.lock:
                        file_path_before = state.ws.resolve_safe(rel)
                        if file_path_before.is_file():
                            # Always back up the pre-overwrite file before saving edits!
                            create_snapshot(file_path_before, reason="before_save")
                        info = state.ws.write_file(rel, content)
                        file_path = state.ws.resolve_safe(info["path"])
                        project_meta = collect_project_context(file_path, state.ws.root)
                        sidecar = reconcile_annotations(file_path, info["path"], info["content"])
                        ann_sha = sidecar_sha256(file_path)
                        snap_count = len(list_snapshots(file_path))
                    info["project"] = project_meta
                    info["annotations"] = sidecar.get("annotations", [])
                    info["annSha256"] = ann_sha
                    info["snapshotCount"] = snap_count
                    self._send_json(info)
                    return

                if path.startswith("/api/annotations/"):
                    ann_id = path.split("/")[3]
                    rel = body.get("file") or ""
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    with state.lock:
                        updated = update_annotation(file_path, rel_norm, ann_id, body)
                    self._send_json(updated)
                    return

                self._send_error_json(404, f"Unknown endpoint: {path}")
            except KeyError as exc:
                self._send_error_json(404, str(exc))
            except FileNotFoundError as exc:
                self._send_error_json(404, str(exc))
            except PermissionError as exc:
                self._send_error_json(403, str(exc))
            except ValueError as exc:
                self._send_error_json(400, str(exc))
            except Exception as exc:
                self._send_error_json(500, f"Internal error: {exc}")

        def do_DELETE(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)
            try:
                if path == "/api/snapshots":
                    rel = (qs.get("path") or [""])[0]
                    snap_id = (qs.get("id") or [""])[0]
                    file_path = state.ws.resolve_safe(rel)
                    with state.lock:
                        ok = delete_snapshot(file_path, snap_id)
                    if not ok:
                        self._send_error_json(404, f"Snapshot not found: {snap_id}")
                        return
                    self._send_json({"deleted": True, "id": snap_id})
                    return

                if path.startswith("/api/annotations/"):
                    ann_id = path.split("/")[3]
                    rel = (qs.get("file") or [""])[0]
                    file_path = state.ws.resolve_safe(rel)
                    rel_norm = state.ws.to_rel(file_path)
                    with state.lock:
                        ok = delete_annotation(file_path, rel_norm, ann_id)
                    if not ok:
                        self._send_error_json(404, f"Annotation not found: {ann_id}")
                        return
                    self._send_json({"deleted": True, "id": ann_id})
                    return
                self._send_error_json(404, f"Unknown endpoint: {path}")
            except Exception as exc:
                self._send_error_json(500, f"Internal error: {exc}")

    return Handler


def _ensure_stdio_safe() -> None:
    """Under pythonw.exe on Windows, sys.stdout/sys.stderr are None; redirect safely."""
    if sys.stdout is None or sys.stderr is None:
        try:
            log_file = open(APP_DIR / "server.log", "a", encoding="utf-8", buffering=1)
        except OSError:
            log_file = open(os.devnull, "w", encoding="utf-8")
        if sys.stdout is None:
            sys.stdout = log_file
        if sys.stderr is None:
            sys.stderr = log_file


def _local_opener():
    """HTTP opener that bypasses any Windows system proxy (e.g. Clash/VPN) for 127.0.0.1."""
    import urllib.request

    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _check_existing_instance(host: str, port: int) -> str | None:
    """If this exact TeX Annotator app is already running on port:
    - If same serverVersion, reuse it and return its URL.
    - If running an older serverVersion, gracefully shut it down so the new server takes over!
    """
    import time
    import urllib.request

    opener = _local_opener()
    url = f"http://{host}:{port}/api/config"
    try:
        with opener.open(url, timeout=0.6) as resp:
            if resp.status == 200:
                cfg = json.loads(resp.read().decode("utf-8"))
                raw_app_dir = (cfg.get("appDir") or "").strip()
                same_dir = (
                    Path(raw_app_dir).resolve() == APP_DIR.resolve()
                    if raw_app_dir
                    else ("workspaceRoot" in cfg and "hasLocalKatex" in cfg)
                )
                if same_dir:
                    if cfg.get("serverVersion") == SERVER_VERSION:
                        return f"http://{host}:{port}/"
                    # Older backend version running — cleanly shut it down so new version replaces it
                    try:
                        req = urllib.request.Request(
                            f"http://{host}:{port}/api/shutdown",
                            data=b"{}",
                            method="POST",
                            headers={"Content-Type": "application/json"},
                        )
                        opener.open(req, timeout=0.8).read()
                        time.sleep(0.5)
                    except Exception:
                        pass
                    return None
    except Exception:
        return None
    return None


def main() -> None:
    _ensure_stdio_safe()
    default_root = APP_DIR.parent if APP_DIR.parent.exists() else APP_DIR
    parser = argparse.ArgumentParser(description="TeX Annotator Local Server")
    parser.add_argument("--root", default=str(default_root), help="Workspace root directory")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on")
    parser.add_argument("--host", default="127.0.0.1", help="Host interface")
    parser.add_argument("--file", default=None, help="Initial relative .tex file to open")
    parser.add_argument("--open-file", default=None, help="Absolute .tex file path (e.g. from Windows context menu)")
    parser.add_argument("--no-open", action="store_true", help="Do not auto-open browser")
    args = parser.parse_args()

    open_abs: Path | None = None
    if args.open_file:
        cand_open = Path(args.open_file).expanduser().resolve()
        if cand_open.is_file():
            open_abs = cand_open

    # Reuse already-running background instance instead of spawning duplicates
    existing_url = _check_existing_instance(args.host, args.port)
    if existing_url:
        target_url = existing_url
        if open_abs is not None:
            import urllib.request

            try:
                opener = _local_opener()
                req = urllib.request.Request(
                    f"{existing_url}api/open-external",
                    data=json.dumps({"absPath": str(open_abs)}).encode("utf-8"),
                    method="POST",
                    headers={"Content-Type": "application/json"},
                )
                with opener.open(req, timeout=2.0) as resp:
                    res = json.loads(resp.read().decode("utf-8"))
                    rel = res.get("relPath") or ""
                    if rel:
                        target_url = f"{existing_url}?open={urllib.parse.quote(rel, safe='/')}"
            except Exception as exc:
                print(f"[open-external error] {exc}")
        if not args.no_open:
            webbrowser.open(target_url)
        return

    prefs = PrefsStore(APP_DIR)
    root = Path(args.root).resolve()
    default_file = args.file
    startup_source = "arg" if default_file else "none"

    if open_abs is not None:
        try:
            default_file = open_abs.relative_to(root).as_posix()
        except ValueError:
            root = open_abs.parent
            default_file = open_abs.name
        startup_source = "external"
    elif default_file is None:
        # Priority: pinned defaultFile -> last opened lastFile -> clean welcome
        saved_target, src_kind = prefs.resolve_startup_file()
        if saved_target is not None:
            saved_root = (prefs.load().get("lastRoot") or "").strip()
            if saved_root and Path(saved_root).is_dir():
                try:
                    saved_target.relative_to(Path(saved_root).resolve())
                    root = Path(saved_root).resolve()
                except ValueError:
                    pass
            try:
                default_file = saved_target.relative_to(root).as_posix()
            except ValueError:
                root = saved_target.parent
                default_file = saved_target.name
            startup_source = src_kind

    state = AppState(
        root=root,
        default_file=default_file,
        startup_source=startup_source,
        prefs=prefs,
    )
    server = None
    actual_port = args.port
    for offset in range(20):
        cand_port = args.port + offset
        try:
            server = ThreadingHTTPServer((args.host, cand_port), make_handler(state))
            actual_port = cand_port
            break
        except OSError:
            continue
    if server is None:
        raise RuntimeError(f"Could not bind to any port in range {args.port}-{args.port + 19}")

    url = f"http://{args.host}:{actual_port}/"
    print(f"TeX Annotator running at {url}")
    print(f"Workspace root: {root}")
    if default_file:
        print(f"Default paper:  {default_file}")

    if not args.no_open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down TeX Annotator...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
