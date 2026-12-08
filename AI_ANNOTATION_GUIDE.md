# AI 无侵入审读与批注协作指南

当用户让你审读某个 `.tex` 论文并写批注时，请严格遵守以下规则：

1. **严禁直接修改任何 `.tex` 原文件**（只读 `.tex`）。
2. 所有批注必须通过 `scripts/ai_annotate.py` 写入同目录的 `<文件名>.annotations.json`。
3. 写入前可先查看已有批注避免重复：
   ```bash
   python scripts/ai_annotate.py list --file "<目标.tex绝对路径>"
   ```
4. **支持 4 种建议类型（`--action` / JSON 中 `"action"` 字段）**：
   - **`replace`（修改）**：将 `--quote` 替换为 `--suggest`
   - **`delete`（删除）**：删除 `--quote` 所在片段（无需填 `--suggest`）
   - **`insert_after`（后方增加）**：在 `--quote` 后面插入 `--suggest`
   - **`insert_before`（前方增加）**：在 `--quote` 前面插入 `--suggest`
   - 留空：仅做纯批注评论，不带代码改动建议
5. 写入单条批注示例：
   ```bash
   # 修改建议
   python scripts/ai_annotate.py add --file "<目标.tex>" --quote "原文片段" --line 120 --action replace --suggest "修改后的LaTeX" --body "说明原因" --tags "修改建议" --color amber

   # 删除建议
   python scripts/ai_annotate.py add --file "<目标.tex>" --quote "冗余或错误片段" --line 145 --action delete --body "此处重复，建议删除" --tags "精简" --color rose

   # 增加建议（在锚点后插入）
   python scripts/ai_annotate.py add --file "<目标.tex>" --quote "某句话或公式结尾" --line 180 --action insert_after --suggest "补充的新句子或引理说明" --body "建议补充前提条件" --tags "证明细节" --color emerald
   ```
6. 批量写入多条批注（推荐）：
   ```bash
   python scripts/ai_annotate.py batch --file "<目标.tex绝对路径>" --input "<batch.json>"
   ```
   JSON 数组格式：
   ```json
   [
     {
       "quote": "原文中的精确 LaTeX 片段",
       "line": 131,
       "action": "replace",
       "suggest": "修改后的精确 LaTeX",
       "tags": ["修改建议"],
       "color": "amber",
       "body": "批注说明（支持 Markdown 与 $LaTeX$）"
     },
     {
       "quote": "需要删除的冗余句",
       "line": 150,
       "action": "delete",
       "tags": ["精简"],
       "color": "rose",
       "body": "该句与上文重复，建议删去。"
     },
     {
       "quote": "某个锚点句末。",
       "line": 175,
       "action": "insert_after",
       "suggest": "新增的补充说明。",
       "tags": ["证明细节"],
       "color": "emerald",
       "body": "建议在此处补充有限性前提。"
     }
   ]
   ```
7. 颜色约定：`rose`=潜在错误/删除，`amber`=修改/需补充说明，`sky`=疑问/结构建议，`emerald`=新增/核验通过，`violet`=拓展灵感。
