# Builds Centish Live and lays out the Windows standalone app in staging/Centish
# around the release VST3, then runs Live's hardware-free check on that layout.
# Build the VST3 first: npm run build:vst3.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$plugin = '.soundor/dist/vst3/Centish.vst3'
if (!(Test-Path -LiteralPath "$plugin/Contents/x86_64-win/Centish.vst3")) {
    throw 'Build the release VST3 first: npm run build:vst3.'
}

$cmake = (Get-Command cmake.exe -ErrorAction SilentlyContinue).Source
if (!$cmake) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path -LiteralPath $vswhere) {
        $cmake = & $vswhere -products '*' -find 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe' |
            Select-Object -First 1
    }
}
if (!$cmake) { throw 'Install the C++ CMake tools for Windows in Visual Studio.' }

# A developer may already have the pinned JUCE source in the ignored work folder.
# Otherwise let CMake fetch it, including after a change to the pinned revision.
$source = ''
if (Test-Path -LiteralPath 'work/juce/.git') {
    $head = git -C work/juce rev-parse HEAD
    $pin = Select-String -Path 'standalone/asio/CMakeLists.txt' -Pattern 'GIT_TAG ([0-9a-f]{40})'
    if ($pin -and $head -eq $pin.Matches[0].Groups[1].Value) {
        $source = (Resolve-Path -LiteralPath 'work/juce').Path
    }
}
$build = 'work/asio-build'
& $cmake -S standalone/asio -B $build -A x64 "-DFETCHCONTENT_SOURCE_DIR_JUCE=$source"
if ($LASTEXITCODE) { throw 'Could not configure Centish Live.' }
& $cmake --build $build --config Release --parallel 6
if ($LASTEXITCODE) { throw 'Could not build Centish Live.' }

$stage = 'staging/Centish'
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
Copy-Item -LiteralPath "$build/Release/Centish Live.exe" -Destination $stage
Copy-Item -LiteralPath $plugin -Destination $stage -Recurse
Get-ChildItem -LiteralPath "$stage/Centish.vst3" -Recurse -File |
    Where-Object { $_.Extension -in '.exp', '.lib' } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
Copy-Item -LiteralPath 'standalone/Quick start.txt' -Destination $stage
Copy-Item -LiteralPath 'standalone/asio/LICENSE' -Destination "$stage/LICENSE.txt"
Copy-Item -LiteralPath 'standalone/asio/NOTICE.txt' -Destination $stage

# Live's own check: the amp in memory and the session recall, with no ASIO
# device and no sound. It writes its verdict beside the executable.
$exe = (Resolve-Path -LiteralPath "$stage/Centish Live.exe").Path
$check = Start-Process -FilePath $exe -ArgumentList '--check' -Wait -PassThru
$log = "$stage/Centish Live check.log"
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log; Remove-Item -LiteralPath $log -Force }
if ($check.ExitCode) { throw 'Centish Live check failed.' }
Write-Output "Open $stage/Centish Live.exe with your audio interface connected."
