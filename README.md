# TeX Annotator Desktop

**在 LaTeX 原文旁审阅 AI 的修改建议，逐条决定哪些改动写入项目。**

Windows x64 · 2.0 预览版 · 中文界面 · [English](docs/README.en.md)

[下载桌面版](https://github.com/ming65313/tex-annotator-portable/releases) · [使用指南](docs/USER_GUIDE.md) · [AI 审读协议](App/AI_ANNOTATION_GUIDE.md) · [版本变化](CHANGELOG.md) · [从源码构建](docs/BUILD.md)

![TeX Annotator 的示例项目。左侧显示文章大纲，中间阅读随机游走的定义，右侧对照 AI 建议补充的有限性假设。](docs/workspace.png)

例如，AI 建议给上图中的图论定义补上“有限”条件。点击 **定位** 查看上下文，在右侧核对原文、理由和替换内容。你可以直接采纳、自己改写后采纳，或拒绝。处理后页面停在原处，方便检查公式与前后文，再决定是否继续。

## 开始使用

1. 在 [Releases](https://github.com/ming65313/tex-annotator-portable/releases) 中找到 **2.0 预览版**，下载附件 `TeX-Annotator-Desktop-2.0-preview-win-x64.zip`。GitHub 自动生成的 Source code 压缩包仅供开发。
2. 完整解压到有写入权限的文件夹，双击根目录的 `TeXAnnotator.exe`。保留旁边的 `App` 文件夹。
3. 在项目库选择 **新建项目**，或选择 **导入项目** 并指定主 `.tex` 文件。
4. 在 **阅读、编辑、双栏** 之间切换。双栏中双击正文或源码，可在另一栏定位。按 `Ctrl+S` 保存。

桌面版使用 Windows 的 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)，随包提供 Python 和 KaTeX。本地阅读、编辑和版本管理可离线使用。生成 PDF 另需 TeX Live 或 MiKTeX。阅读栏用于快速预览，最终排版以编译的 PDF 为准。

> **导入后在哪里编辑？** 软件把文件复制到 `Projects`，后续修改只写入项目目录。点击左侧 **项目位置** 即可找到工作文件。原目录与项目目录各自独立。

## 让 AI 提交建议

可以从 TeX 开始，也可以先阅读 PDF。使用独立的 PDF Annotator 时，把它放在同级的 pdf-annotator 文件夹。在「编译」中选择「生成审阅 PDF」，阅读时用紫色批注提出要求，再点「交给 AI」。项目审阅栏合并显示所有文件的建议，标明来源与文件名。版本历史可以打开每份关联 PDF。

1. 保存当前文件，点击 **AI 审读**，填写可选的审读重点并复制指令。
2. 把指令交给你信任的、能访问本机文件并执行命令的 AI 助手。指令包含本地路径，助手通过附带的脚本提交建议。
3. 回到右侧 **审阅** 栏，逐条确认。可勾选多条一起处理，也可撤销整批操作。
4. 在 **版本历史** 里比较修改前后的源码或渲染正文。需要保留两个方向时，可以从历史版本另存为新项目。

软件不内置 AI 模型，也不要求填写 API 密钥。使用外部助手时，请先确认文件访问范围和稿件的保密要求。

## 备份与迁移

关闭所有窗口，**同时备份 `Projects` 和 `App/Data/Projects`**。前者存放正文与附件，后者保存项目索引、审阅记录和版本历史。只复制正文会丢失审阅进度。升级时先在新目录解压，再按原相对路径迁入这两个目录。

从 1.x 升级时，请保留原稿所在目录，在新项目库中导入主文件。旧版批注兼容范围和历史恢复方式见[使用指南](docs/USER_GUIDE.md)。

## 参与开发

桌面窗口使用 C# WinForms 和 WebView2，Python 通过本地进程管道处理项目文件与历史。构建和验证步骤见[开发文档](docs/BUILD.md)。

反馈问题时请附上 Windows 版本、操作步骤和脱敏后的最小示例。请勿上传私人项目、完整审阅记录或 WebView2 用户目录。

项目代码采用 [MIT 许可证](LICENSE)。发布包中的第三方组件沿用各自的许可证。
