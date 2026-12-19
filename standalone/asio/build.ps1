param([switch]$BuildOnly)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '../..')
$build = 'work/asio-build'
$exe = "$build/Release/Centish Live.exe"
if (!$BuildOnly -and !(Test-Path -LiteralPath 'release/Centish.vst3/Contents/x86_64-win/Centish.vst3')) {
    throw 'Run npm run package:win first to build the adjacent Centish.vst3 bundle.'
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
& $cmake -S standalone/asio -B $build -A x64 "-DFETCHCONTENT_SOURCE_DIR_JUCE=$source"
if ($LASTEXITCODE) { throw 'Could not configure Centish Live.' }
& $cmake --build $build --config Release --parallel 6
if ($LASTEXITCODE) { throw 'Could not build Centish Live.' }
if ($BuildOnly) { return }

$target = 'release/Centish Live.exe'
# An identical live copy may still be running. Leave its executable untouched.
$install = $true
if (Test-Path -LiteralPath $target) {
    $built = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $exe).Path)
    $current = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $target).Path)
    $install = ![Linq.Enumerable]::SequenceEqual($built, $current)
}
if ($install) {
    Copy-Item -LiteralPath $exe -Destination $target -Force
}
Write-Output 'Open release/Centish Live.exe with your audio interface connected.'
