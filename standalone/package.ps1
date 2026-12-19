$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$hostPackage = 'node_modules/@soundor/vst3-host-win32-x64'
$runtime = 'release/host'
$plugin = '.soundor/dist/vst3/Centish.vst3'
if (!(Test-Path -LiteralPath "$plugin/Contents/x86_64-win/Centish.vst3")) {
  throw 'Build the release VST3 first.'
}
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
Copy-Item -LiteralPath "$hostPackage/bin/soundor-vst3-host.exe","$hostPackage/NOTICE.md","$hostPackage/LICENSE" -Destination $runtime -Force
Copy-Item -LiteralPath "$hostPackage/licenses" -Destination $runtime -Recurse -Force
Copy-Item -LiteralPath $plugin -Destination release -Recurse -Force
Copy-Item -LiteralPath 'standalone/Quick start.txt' -Destination release -Force
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /optimize+ /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /out:release\Centish.exe standalone\Centish.cs
if ($LASTEXITCODE) { throw 'Could not compile Centish.exe.' }
Write-Output 'Open release/Centish.exe. Keep the host folder and Centish.vst3 beside it.'
