$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /win32icon:desktop.ico /codepage:65001 /r:System.Web.Extensions.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll '/out:TeXAnnotator.exe' Desktop.cs
if ($LASTEXITCODE) {throw "Build failed"}


& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /win32icon:desktop.ico /codepage:65001 '/out:..\TeXAnnotator.exe' Start.cs
if ($LASTEXITCODE) {throw "Launcher build failed"}
