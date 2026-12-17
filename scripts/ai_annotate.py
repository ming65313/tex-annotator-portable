"""Safe AI Annotation CLI for TeX Annotator.

GUARANTEE: This script NEVER modifies the target .tex file (read-only).
It ONLY reads the .tex file to compute accurate line numbers and context fingerprints,
then appends structured annotations to <file>.annotations.json.

Examples:
  # Add a single AI annotation
  python ai_annotate.py add ^
    --file "C:\\path\\to\\paper.tex" ^
    --quote "For every finite model $, the relation holds" ^
    --body "建议明确说明这里的拓扑变化是离散时间步驱动的。" ^
    --tags "审稿意见,表达清晰度" ^
    --color sky ^
    --suggest "For every finite model $, the canonical relation holds"

  # Add a batch of annotations from a JSON file (or --stdin)
  python ai_annotate.py batch --file "C:\\path\\to\\paper.tex" --input review.json

  # Inspect existing annotations before adding new ones
  python ai_annotate.py list --file "C:\\path\\to\\paper.tex"
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

APP_DIR = Path(__file__).resolve().parent.parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from backend.annotations import (
    build_anchor_from_snippet,
    create_annotation,
    load_sidecar,
)

VALID_COLORS = {"amber", "rose", "sky", "emerald", "violet"}


def _compute_rel_path(tex_path: Path, workspace_root: Path | None) -> str:
    ws = (workspace_root or APP_DIR.parent).resolve()
    try:
        return tex_path.resolve().relative_to(ws).as_posix()
    except ValueError:
        return tex_path.name


def _add_one(
    tex_path: Path,
    rel_path: str,
    tex_content: str,
    item: dict[str, Any],
) -> dict[str, Any]:
    quote = (item.get("quote") or item.get("exactTeX") or "").strip()
    body = (item.get("body") or "").strip()
    if not body:
        raise ValueError("Annotation 'body' cannot be empty.")

    hint_line = item.get("line")
    if hint_line is not None:
        hint_line = int(hint_line)

    anchor = build_anchor_from_snippet(tex_content, quote, hint_line=hint_line)

    raw_tags = item.get("tags") or ["AI审读"]
    if isinstance(raw_tags, str):
        tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
    else:
        tags = [str(t).strip() for t in raw_tags if str(t).strip()]

    color = (item.get("color") or "sky").strip().lower()
    if color not in VALID_COLORS:
        color = "sky"

    author = (item.get("author") or "ai").strip()
    if not author.lower().startswith("ai"):
        author = f"ai:{author}"

    suggested = (item.get("suggest") or item.get("suggestedTeX") or "").strip()
    action = (item.get("action") or item.get("suggestionAction") or "").strip().lower()
    priority = (item.get("priority") or "medium").strip().lower()

    return create_annotation(
        tex_path,
        rel_path,
        {
            "author": author,
            "priority": priority,
            "tags": tags,
            "color": color,
            "anchorType": item.get("anchorType") or "selection",
            "anchor": anchor,
            "body": body,
            "suggestionAction": action,
            "suggestedTeX": suggested,
        },
    )


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Safe read-only-on-TeX AI annotation tool")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_add = sub.add_parser("add", help="Add a single AI annotation")
    p_add.add_argument("--file", required=True, help="Path to target .tex file (never modified)")
    p_add.add_argument("--root", default=None, help="Optional workspace root directory")
    p_add.add_argument("--quote", required=True, help="Exact LaTeX snippet from the .tex file")
    p_add.add_argument("--body", required=True, help="Annotation comment (supports Markdown + $LaTeX$)")
    p_add.add_argument("--tags", default="AI审读", help="Comma-separated tags")
    p_add.add_argument("--color", default="sky", choices=sorted(VALID_COLORS))
    p_add.add_argument(
        "--priority",
        default="medium",
        choices=["high", "medium", "low"],
        help="Annotation priority: high (高/重要), medium (中/普通), low (低/次要)",
    )
    p_add.add_argument(
        "--action",
        default="",
        choices=["", "replace", "delete", "insert_after", "insert_before"],
        help="Suggestion action type: replace (修改), delete (删除), insert_after (在锚点后增加), insert_before (在锚点前增加)",
    )
    p_add.add_argument("--suggest", default="", help="Proposed LaTeX for replace / insert_after / insert_before (omit for delete)")
    p_add.add_argument("--line", type=int, default=None, help="Optional approximate 1-based line number")
    p_add.add_argument("--author", default="ai", help="Author label (e.g. ai, ai:reviewer)")

    p_batch = sub.add_parser("batch", help="Add multiple AI annotations from JSON")
    p_batch.add_argument("--file", required=True, help="Path to target .tex file (never modified)")
    p_batch.add_argument("--root", default=None, help="Optional workspace root directory")
    p_batch.add_argument("--input", default=None, help="Path to JSON file containing a list of annotations")
    p_batch.add_argument("--stdin", action="store_true", help="Read JSON list from stdin")

    p_list = sub.add_parser("list", help="List existing annotations on a .tex file")
    p_list.add_argument("--file", required=True, help="Path to target .tex file")
    p_list.add_argument("--root", default=None, help="Optional workspace root directory")

    args = parser.parse_args()
    tex_path = Path(args.file).expanduser().resolve()
    if not tex_path.is_file():
        print(json.dumps({"error": f"File not found: {tex_path}"}, ensure_ascii=False))
        sys.exit(1)

    ws_root = Path(args.root).expanduser().resolve() if args.root else None
    rel_path = _compute_rel_path(tex_path, ws_root)

    if args.cmd == "list":
        data = load_sidecar(tex_path, rel_path)
        summary = [
            {
                "id": a.get("id"),
                "author": a.get("author", "user"),
                "status": a.get("status"),
                "line": (a.get("anchor") or {}).get("startLine"),
                "tags": a.get("tags"),
                "body": (a.get("body") or "")[:120],
            }
            for a in data.get("annotations", [])
        ]
        print(json.dumps({"file": rel_path, "count": len(summary), "annotations": summary}, ensure_ascii=False, indent=2))
        return

    tex_content = tex_path.read_text(encoding="utf-8", errors="replace")

    if args.cmd == "add":
        ann = _add_one(
            tex_path,
            rel_path,
            tex_content,
            {
                "quote": args.quote,
                "body": args.body,
                "tags": args.tags,
                "color": args.color,
                "priority": args.priority,
                "action": args.action,
                "suggest": args.suggest,
                "line": args.line,
                "author": args.author,
            },
        )
        print(
            json.dumps(
                {
                    "ok": True,
                    "id": ann["id"],
                    "file": rel_path,
                    "startLine": ann["anchor"]["startLine"],
                    "endLine": ann["anchor"]["endLine"],
                    "sidecar": str(tex_path.with_name(tex_path.name + ".annotations.json")),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return

    if args.cmd == "batch":
        if args.stdin:
            raw_json = sys.stdin.read()
        elif args.input:
            raw_json = Path(args.input).read_text(encoding="utf-8")
        else:
            print(json.dumps({"error": "Specify --input <file> or --stdin"}, ensure_ascii=False))
            sys.exit(1)

        items = json.loads(raw_json)
        if isinstance(items, dict) and "annotations" in items:
            items = items["annotations"]
        if not isinstance(items, list):
            raise ValueError("Batch JSON must be a list of annotation objects.")

        created = []
        errors = []
        for idx, item in enumerate(items):
            try:
                ann = _add_one(tex_path, rel_path, tex_content, item)
                created.append(
                    {
                        "id": ann["id"],
                        "startLine": ann["anchor"]["startLine"],
                        "endLine": ann["anchor"]["endLine"],
                        "tags": ann["tags"],
                    }
                )
            except Exception as exc:
                errors.append({"index": idx, "error": str(exc)})

        print(
            json.dumps(
                {
                    "ok": len(errors) == 0,
                    "file": rel_path,
                    "createdCount": len(created),
                    "created": created,
                    "errors": errors,
                },
                ensure_ascii=False,
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
