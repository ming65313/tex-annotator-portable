# TeX Annotator — LaTeX 论文阅读与批注工作台

[中文说明](#中文说明) | [English](#english)

> **语言提示 / Language Notice**：本软件界面主要面向**简体中文**用户设计。  
> **Note**: The user interface of this application is primarily in **Simplified Chinese**.

---

<a id="中文说明"></a>
## 中文说明

**TeX Annotator** 是一款轻量、本地运行的 `.tex` 论文阅读与批注工作台，专为数学、数理逻辑等学术论文设计：**左栏即时渲染阅读与源码编辑，右栏结构化批注与双向联动**。批注独立保存，绝不污染原始 `.tex` 文件，且支持 **AI 无侵入审读协作**。

### 快速开始（两种方式）

#### 方式一：下载 Windows 免环境绿色版（推荐，无需安装 Python）
1. 前往本仓库右侧的 **[Releases](../../releases)** 页面，下载最新版的 **`TeX-Annotator-Portable-Win64.zip`**（约 11 MB）。
2. 解压到任意文件夹（建议直接放在你的论文目录中，或解压到桌面后在界面左上角点「切换目录」）。
3. 双击 **`start.bat`**（无黑框后台启动并自动打开浏览器）。
4. **完全零环境依赖**：
   - ✅ **不需要**安装 Python
   - ✅ **不需要**安装 Node.js
   - ✅ **支持 100% 离线使用**（已内置官方便携版 Python 3.12 与离线 KaTeX 字体）
   - ℹ️ 仅当你使用内置「▶ 编译/清理」生成 PDF 时，需要本机已安装 TeX Live / MiKTeX；纯阅读、批注、编辑和导出无需安装任何 LaTeX 发行版。
5. （可选）双击 **`register_context_menu.bat`**，即可在 Windows 资源管理器中右键任意 `.tex` 文件 → 选择「**用 TeX Annotator 打开**」（或 Win11 一级右键「**打开方式 → TeX Annotator**」）；双击 `unregister_context_menu.bat` 可随时卸载。

#### 方式二：从源码运行（Windows / macOS / Linux）
如果你是开发者或使用 macOS / Linux，只需本机有 **Python 3.8+**，**无需 `pip install` 任何第三方依赖**：
```bash
git clone <你的仓库地址>
cd tex-annotator-portable
python server.py --root <你的论文文件夹路径>
```

---

### 核心功能一览

- **学术级 LaTeX 即时渲染**：
  - 自动解析章节、摘要、数学公式（KaTeX 自动注入导言区 `\newcommand` / `\ensuremath` / `\DeclareMathOperator` 自定义宏）、`\newtheorem` 定理/定义/引理/证明环境（支持共享计数器与按节编号）、`tabularx`/`booktabs` 表格、`enumitem` 列表、`\label`/`\ref`/`\eqref`/`\cite` 悬停预览与点击跳转；
  - 遇到 `tikzpicture` 等复杂图形环境优雅降级为带标题的可折叠源码卡片，不破坏整体排版且依然支持批注；
  - 支持多文件项目（自动识别 `\input` / `\include` 并共享导言区宏与交叉引用）。
- **三种视图 + 双向双击定位**：
  - 支持 **`渲染阅读`** / **`双栏联动`** / **`源码编辑`** 一键切换；
  - 源码编辑默认开启自动换行并保持折行后行号精准对齐；
  - 双栏联动模式下，**双击左侧预览自动跳到对应源码行，双击右侧源码自动跳到对应预览段落**；
  - 支持顶部 **`隐藏批注` / `显示批注`**（快捷键 `Alt+A`）获得更宽敞的阅读与双栏编辑视野。
- **零侵入批注与防漂移锚定**：
  - 支持划词/选公式/整块/源码批注，批注正文支持 **Markdown + LaTeX 公式（可直接复用论文自定义宏）**；
  - 批注独立存储在同目录 `<文件名>.annotations.json`，不改动原 `.tex`；
  - 多重内容指纹锚定：外部编辑器（如 VS Code）修改 `.tex` 后自动刷新并校准批注位置，无法自动匹配时标为「需重绑」并支持手动重绑。
- **AI 无侵入审读协作（AI 只提意见，不碰原文件）**：
  - 点击顶部「**复制 AI 审读指令**」发给任意 AI，AI 只读 `.tex` 并通过 `scripts/ai_annotate.py` 写入批注，网页端 2.5 秒内自动同步显示（带 `AI` 徽章）；
  - AI 批注可附带修改建议，右侧清晰展示红绿 Diff 对比，**由你审阅确认后才手动点击「采纳修改」**。
- **防误删安全保护**：
  - **写前自动历史快照**：首次打开保留永久锁定的「初始底稿」，每次保存源码、采纳 AI 修改或恢复快照前自动备份旧版（保留最近 50 份自动快照，📌 锁定与手动存档永久保留），支持「与当前差异（Diff）」对比与一键恢复；
  - **全局 `Ctrl+Z` 撤回 / `Ctrl+Y` 重做**：覆盖源码保存、采纳 AI 修改、恢复快照与全部批注操作。
- **内置编译、清理辅助文件与启动记忆**：
  - 顶部 **`▶ 编译/清理`** 支持智能推荐、XeLaTeX / pdfLaTeX / LuaLaTeX、BibTeX / Biber 多轮编译与 `latexmk`，编译后可预览 PDF、点击报错直接跳源码行，并安全清理 `.aux/.log/.synctex.gz` 等临时文件；
  - 支持 **`☆ 设为默认`** 指定默认打开的 `.tex`，未设置时自动记住上一次打开的 `.tex`。
- **一键导出**：支持导出 Markdown 批注报告、结构化 AI 改稿 Prompt，以及带 `% [ANNOTATION]` 或 `\todo` 标记的 `.annotated.tex` 副本。

---

### 开发者重新构建 Windows 绿色版 ZIP
```bash
python scripts/fetch_runtime.py   # 下载离线 KaTeX 与官方 Windows 便携版 Python
python scripts/build_portable.py  # 生成 dist/TeX-Annotator-Portable-Win64.zip
```

---

<a id="english"></a>
## English

**TeX Annotator** is a lightweight, local web workbench for reading, editing, and annotating academic `.tex` papers (especially mathematics and mathematical logic papers) with a **split reader/editor on the left and structured annotations on the right**.

> **Note**: The application UI and documentation are primarily in **Simplified Chinese**.

### Quick Start

#### Option 1: Windows Portable Edition (Recommended — No Python Required)
1. Download **`TeX-Annotator-Portable-Win64.zip`** (~11 MB) from the **[Releases](../../releases)** page.
2. Extract anywhere and double-click **`start.bat`** (launches silently in the background via `pythonw.exe` and opens your browser).
3. **Zero environment setup**:
   - Bundled with official **Python 3.12 Embeddable** and **offline KaTeX** — **no Python, no Node.js, and no internet connection required** for reading, annotating, editing, snapshots, and exporting.
   - A local TeX distribution (TeX Live / MiKTeX) is only needed if you use the optional **Compile to PDF** modal.
4. *(Optional)* Run **`register_context_menu.bat`** to add **"用 TeX Annotator 打开"** / **"Open with → TeX Annotator"** to the Windows Explorer right-click menu for `.tex` files (no administrator rights required).

#### Option 2: Run from Source (Windows / macOS / Linux)
Requires **Python 3.8+** (standard library only — **zero `pip install` dependencies**):
```bash
git clone <your-repo-url>
cd tex-annotator-portable
python server.py --root /path/to/your/papers
```

### Key Features
- **Instant Academic TeX Rendering**: Math formulas via KaTeX with automatic preamble macro expansion (`\newcommand`, `\ensuremath`, `\DeclareMathOperator`), `\newtheorem` shared counters, `proof`, `tabularx`/`booktabs` tables, `enumitem` lists, `\ref`/`\eqref`/`\cite` hover previews & jump links, multi-file `\input`/`\include` support, and graceful fallback cards for TikZ/complex environments.
- **Sidecar Non-Invasive Annotations**: Stored in `<file>.annotations.json` without touching your `.tex` file; supports Markdown + LaTeX (reusing paper macros), color/tag/status/author filtering, multi-anchor fuzzy re-anchoring after external edits, and one-click hide/show (`Alt+A`).
- **Dual-Pane Sync & Editing**: Switch between Render / Split / Source views; soft-wrapped source editor with wrapped-line-accurate line numbers; double-clicking either preview or source in Split view jumps directly to the matching location in the other pane.
- **Non-Invasive AI Review Workflow**: Copy a tailored review prompt in one click; AI agents read `.tex` (read-only) and append annotations via `scripts/ai_annotate.py` with optional `suggestedTeX` diffs that only apply when you explicitly approve.
- **Safety Nets**: Automatic write-before-overwrite historical snapshots with unified Diff viewer & pin protection, plus global `Ctrl+Z` / `Ctrl+Y` undo/redo.
- **Built-in Compilation & Aux Cleanup**: Common recipes (`Auto`, `XeLaTeX`, `pdfLaTeX`, `LuaLaTeX`, `BibTeX`, `Biber`, `latexmk`), clickable error diagnostics, PDF preview, and safe auxiliary file cleanup.

### License & Third-Party Notices
- Source code is licensed under the **MIT License** (see [LICENSE](LICENSE)).
- The Windows Portable release bundles **KaTeX** (MIT License) and the official **Python Embeddable Package** (PSF License).
