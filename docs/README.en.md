# TeX Annotator Desktop

A portable LaTeX workspace for Windows x64. Review changes proposed by an external AI assistant, inspect their context, and decide what goes into your project. The interface and generated review instructions are in Chinese.

[中文](../README.md) · [Releases](https://github.com/ming65313/tex-annotator-portable/releases) · [Build instructions](BUILD.md)

![A sample review of a random walks manuscript](workspace.png)

## Getting started

1. Download `TeX-Annotator-Desktop-2.0-preview-win-x64.zip` from the 2.0 preview release. Extract the whole archive into a writable folder. GitHub's source archives omit the binaries.
2. Run `TeXAnnotator.exe` in the top-level folder. The app uses the Windows WebView2 Runtime. Python and KaTeX are bundled. Install a local TeX distribution if you need PDF compilation.
3. Choose **新建项目** to create a project or **导入项目** to import its main TeX file. The default import copies supported files from its folder and subfolders. Use a dedicated project folder. Changes stay in the imported copy.
4. Choose **双栏** for a split view. Double-click text in either pane to locate the corresponding passage in the other. Save with Ctrl+S.

## Reviewing changes

Choose **AI 审读** and copy the generated instructions to a trusted assistant with access to your local files and shell. The instructions include local paths. No AI provider is built in. The assistant uses a Python script to submit replacements, insertions or deletions for the current file and round.

Select **定位** to inspect the context, **采纳** to accept, **编辑后采纳** to revise first, or **拒绝** to keep the original. The view stays on the result until you select another suggestion. **版本历史** compares source or rendered text and restores project files and review progress together.

## Backups and upgrades

Close all windows and back up **both** `Projects/` and `App/Data/Projects/`. To upgrade a desktop installation, extract the new release into a fresh folder and copy both directories to their original relative locations. Keep a separate backup of 1.x files and import their main TeX file through the project library.

The reader approximates LaTeX layout. Check the compiled PDF for final output. Compile only projects you trust.

[MIT license](../LICENSE) for the project code. Bundled dependencies retain their own licenses.
