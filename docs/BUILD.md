# Building TeX Annotator Desktop

[项目首页](../README.md) · [Build script](https://github.com/ming65313/tex-annotator-portable/blob/main/tools/build.py)

## Windows x64

Use Python 3.12 or newer for the build script, Windows PowerShell, the .NET Framework 4.x compiler at `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`, and the WebView2 Runtime for desktop tests.

From the repository root, run the following in PowerShell.

```powershell
python -B tools/build.py
.\TeXAnnotator.exe
```

The script downloads the pinned dependencies, checks their SHA-256 digests, builds the two executables, and runs isolated Python regression tests. Close the application before rebuilding. For an offline build, populate `App/build/deps/` with the files listed in `PACKAGES` in the build script.

| Component | Version | Distribution files |
| --- | --- | --- |
| CPython embeddable, x64 | 3.12.9 | `App/runtime/python/` including LICENSE.txt |
| Microsoft WebView2 SDK | 1.0.2365.46 | WinForms, Core and x64 loader DLLs, with LICENSE.txt and NOTICE.txt in `App/runtime/WebView2/` |
| KaTeX | 0.16.11 | `App/web/vendor/katex/` including fonts and LICENSE |

The root launcher starts `App/TeXAnnotator.exe`. The WinForms host loads the user interface locally through WebView2. Each project uses a private Python process over standard input and output. `App/server.py` handles requests without listening on an HTTP port.

## Tests

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\App\check-review.ps1
```

Run the desktop test from an interactive Windows session. It creates a temporary library inside `App/build/test`, exercises review decisions, resizing, navigation and history, and checks the test log. Keep `TEX_DESKTOP_TEST` unset for normal use.

For an additional XeLaTeX test with a local TeX distribution installed, run the following after building.

```powershell
.\App\runtime\python\python.exe -B -X utf8 .\App\verify.py --compile
```

## Creating a release

```powershell
python -B tools/build.py --release
Get-FileHash .\dist\*.zip -Algorithm SHA256
```

The build script packages a fixed list of runtime files and documentation. Upload the ZIP and its `.sha256` companion from `dist/` as release assets. Keep `Projects/`, `App/Data/`, caches, and test output out of Git. The source repository contains the build script and application sources. GitHub's automatic source ZIP requires a build before use.
