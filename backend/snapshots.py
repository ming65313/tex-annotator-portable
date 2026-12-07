"""Write-before-overwrite historical snapshots for .tex files.

Design goals:
- Prevent accidental loss when overwriting or deleting large chunks of a .tex file.
- Store snapshots inside a hidden sibling directory `.tex-annotator-snapshots/`
  so the paper folder stays clean.
- Deduplicate strictly by content SHA-256 so unchanged files never create duplicates.
- Auto-snapshots keep up to 50 distinct versions; pinned snapshots (initial baseline
  + manual milestones + user-pinned items) are NEVER auto-pruned.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SNAPSHOT_DIR_NAME = ".tex-annotator-snapshots"
MAX_AUTO_SNAPSHOTS = 50


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def normalized_sha256(raw_bytes: bytes) -> str:
    """Line-ending-agnostic content hash so CRLF vs LF never causes false diffs."""
    return hashlib.sha256(raw_bytes.replace(b"\r\n", b"\n")).hexdigest()[:16]


def _file_slug(tex_file: Path) -> str:
    safe = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in tex_file.name)
    short_hash = hashlib.sha256(str(tex_file.resolve()).encode("utf-8")).hexdigest()[:6]
    return f"{safe}_{short_hash}"


def _snap_dir_for(tex_file: Path) -> Path:
    return tex_file.parent / SNAPSHOT_DIR_NAME / _file_slug(tex_file)


def _index_path_for(tex_file: Path) -> Path:
    return _snap_dir_for(tex_file) / "index.json"


def _load_index(tex_file: Path) -> list[dict[str, Any]]:
    idx_path = _index_path_for(tex_file)
    if not idx_path.is_file():
        return []
    try:
        data = json.loads(idx_path.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            return []
        # Normalize legacy entries created by older versions
        for e in data:
            if "pinned" not in e:
                e["pinned"] = e.get("reason") in ("initial", "manual")
            e.setdefault("note", "")
        return data
    except Exception:
        return []


def _save_index(tex_file: Path, entries: list[dict[str, Any]]) -> None:
    sdir = _snap_dir_for(tex_file)
    sdir.mkdir(parents=True, exist_ok=True)
    idx_path = _index_path_for(tex_file)
    tmp = idx_path.with_name("index.json.tmp")
    tmp.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, idx_path)


def list_snapshots(tex_file: Path) -> list[dict[str, Any]]:
    sdir = _snap_dir_for(tex_file)
    entries = _load_index(tex_file)
    out = []
    for e in entries:
        fpath = sdir / e.get("filename", "")
        if not fpath.is_file():
            continue
        if not e.get("normSha256"):
            try:
                e["normSha256"] = normalized_sha256(fpath.read_bytes())
            except OSError:
                e["normSha256"] = e.get("sha256", "")
        out.append(e)
    return out


def create_snapshot(
    tex_file: Path,
    raw_bytes: bytes | None = None,
    reason: str = "before_save",
    note: str = "",
    pinned: bool | None = None,
) -> dict[str, Any]:
    """Capture a deduplicated snapshot of tex_file's current content.

    - If this is the very first snapshot ever recorded for tex_file (and not manual),
      it is automatically recorded as `initial` with `pinned=True` (never auto-pruned).
    - If an existing snapshot has the exact same SHA-256:
        * For automatic reasons, reuses it without writing a duplicate file.
        * For `manual`, pins it and attaches the user's note without duplicating bytes.
    """
    if raw_bytes is None:
        raw_bytes = tex_file.read_bytes()
    sha = normalized_sha256(raw_bytes)
    text = raw_bytes.decode("utf-8", errors="replace").replace("\r\n", "\n")
    line_count = text.count("\n") + 1

    sdir = _snap_dir_for(tex_file)
    entries = _load_index(tex_file)
    valid_entries = [e for e in entries if (sdir / e.get("filename", "")).is_file()]

    # First-ever snapshot automatically becomes pinned initial baseline
    if not valid_entries and reason != "manual":
        reason = "initial"
        if pinned is None:
            pinned = True

    if pinned is None:
        pinned = reason in ("initial", "manual")

    # Content deduplication across all stored snapshots (compare normalized hash too for legacy entries)
    for idx, existing in enumerate(valid_entries):
        existing_norm = existing.get("normSha256")
        if not existing_norm:
            try:
                existing_norm = normalized_sha256((sdir / existing["filename"]).read_bytes())
                existing["normSha256"] = existing_norm
            except OSError:
                existing_norm = existing.get("sha256")
        if existing_norm == sha or existing.get("sha256") == sha:
            if reason == "manual":
                existing["pinned"] = True
                if note.strip():
                    existing["note"] = note.strip()
                if existing.get("reason") not in ("initial", "manual"):
                    existing["reason"] = "manual"
                valid_entries[idx] = existing
                _save_index(tex_file, valid_entries)
            return {**existing, "isNew": False}

    sdir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    snap_id = f"snap_{stamp}_{sha[:6]}"
    filename = f"{snap_id}.tex"
    (sdir / filename).write_bytes(raw_bytes)

    entry = {
        "id": snap_id,
        "filename": filename,
        "reason": reason,
        "note": note.strip(),
        "pinned": bool(pinned),
        "createdAt": _now_iso(),
        "localTime": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "sha256": sha,
        "normSha256": sha,
        "size": len(raw_bytes),
        "lineCount": line_count,
    }
    valid_entries.insert(0, entry)

    # Prune ONLY oldest non-pinned auto snapshots when exceeding MAX_AUTO_SNAPSHOTS
    auto_indices = [i for i, e in enumerate(valid_entries) if not e.get("pinned")]
    while len(auto_indices) > MAX_AUTO_SNAPSHOTS:
        drop_idx = auto_indices.pop()  # oldest non-pinned (highest index)
        old = valid_entries.pop(drop_idx)
        try:
            (sdir / old["filename"]).unlink(missing_ok=True)
        except OSError:
            pass

    _save_index(tex_file, valid_entries)
    return {**entry, "isNew": True}


def ensure_file_tracked(tex_file: Path) -> dict[str, Any]:
    """Called when reading/watching a .tex file:
    - Creates `initial` pinned snapshot if none exist yet.
    - If file content changed externally since all known snapshots, records `external`.
    - Otherwise does nothing (no redundant timestamps).
    """
    existing = list_snapshots(tex_file)
    reason = "initial" if not existing else "external"
    return create_snapshot(tex_file, reason=reason)


def read_snapshot_content(tex_file: Path, snap_id: str) -> tuple[dict[str, Any], str]:
    sdir = _snap_dir_for(tex_file)
    for e in _load_index(tex_file):
        if e.get("id") == snap_id:
            fpath = sdir / e["filename"]
            if not fpath.is_file():
                raise FileNotFoundError(f"Snapshot file missing: {snap_id}")
            return e, fpath.read_text(encoding="utf-8", errors="replace")
    raise KeyError(f"Snapshot not found: {snap_id}")


def toggle_snapshot_pin(tex_file: Path, snap_id: str, pinned: bool | None = None) -> dict[str, Any]:
    entries = list_snapshots(tex_file)
    for e in entries:
        if e.get("id") == snap_id:
            e["pinned"] = (not e.get("pinned", False)) if pinned is None else bool(pinned)
            _save_index(tex_file, entries)
            return e
    raise KeyError(f"Snapshot not found: {snap_id}")


def delete_snapshot(tex_file: Path, snap_id: str) -> bool:
    sdir = _snap_dir_for(tex_file)
    entries = list_snapshots(tex_file)
    kept = []
    removed = None
    for e in entries:
        if e.get("id") == snap_id:
            if e.get("pinned"):
                raise ValueError("该快照已锁定，请先取消锁定后再删除。")
            removed = e
        else:
            kept.append(e)
    if removed is None:
        return False
    try:
        (sdir / removed["filename"]).unlink(missing_ok=True)
    except OSError:
        pass
    _save_index(tex_file, kept)
    return True


def compute_restore_diff(current_text: str, snapshot_text: str, snap_label: str) -> dict[str, Any]:
    """Compute unified diff from current_text -> snapshot_text.
    In this direction:
      '+' lines = content that restoring this snapshot will BRING BACK (recover)
      '-' lines = content in the current file that restoring will REMOVE
    """
    cur_lines = current_text.replace("\r\n", "\n").splitlines()
    snap_lines = snapshot_text.replace("\r\n", "\n").splitlines()

    if cur_lines == snap_lines:
        return {
            "identical": True,
            "addedLines": 0,
            "removedLines": 0,
            "unified": "",
        }

    diff_lines = list(
        difflib.unified_diff(
            cur_lines,
            snap_lines,
            fromfile="当前文件",
            tofile=snap_label,
            lineterm="",
            n=3,
        )
    )
    added = sum(1 for ln in diff_lines if ln.startswith("+") and not ln.startswith("+++"))
    removed = sum(1 for ln in diff_lines if ln.startswith("-") and not ln.startswith("---"))
    return {
        "identical": False,
        "addedLines": added,
        "removedLines": removed,
        "unified": "\n".join(diff_lines),
    }
