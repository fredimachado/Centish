# Run from a regular PowerShell prompt or an x64 developer shell.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64') {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 Microsoft.VisualStudio.Component.VC.CMake.Project -property installationPath
    if (!$vs) { throw 'Install Visual Studio C++ Build Tools with CMake and Ninja.' }
    & "$vs\Common7\Tools\Launch-VsDevShell.ps1" -Arch amd64 -HostArch amd64 -SkipAutomaticLocation
}
cmake -P standalone/package.cmake
if ($LASTEXITCODE) { throw 'Could not package Centish Live.' }
Write-Output 'Open staging/Centish/Centish Live.exe with your audio interface connected.'
