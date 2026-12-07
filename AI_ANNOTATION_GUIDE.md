# AI 无侵入审读与批注协作指南

当用户让你审读某个 `.tex` 论文并写批注时，请严格遵守以下规则：

1. **严禁直接修改任何 `.tex` 原文件**（只读 `.tex`）。
2. 所有批注必须通过本目录下的 `scripts/ai_annotate.py` 写入同目录的 `<文件名>.annotations.json`（如果目标电脑没有全局 `python`，可直接使用本目录自带的 `runtime\python\python.exe`）。
3. 写入前可先查看已有批注避免重复：
   ```bash
   python scripts/ai_annotate.py list --file "<目标.tex绝对路径>"
   ```
4. 写入单条批注：
   ```bash
   python scripts/ai_annotate.py add \
     --file "<目标.tex绝对路径>" \
     --quote "<从.tex原样复制的连续片段>" \
     --line <大致行号> \
     --tags "审稿意见,证明细节" \
     --color sky \
     --body "<批注说明，支持 Markdown 和 $LaTeX$ 公式>" \
     --suggest "<可选：建议替换后的精确 LaTeX>"
   ```
5. 批量写入多条批注：
   ```bash
   python scripts/ai_annotate.py batch --file "<目标.tex绝对路径>" --input "<batch.json>"
   ```
6. 颜色约定：`rose`=潜在错误/漏洞，`amber`=需补充说明，`sky`=疑问/讨论建议，`emerald`=核验通过，`violet`=拓展灵感。
