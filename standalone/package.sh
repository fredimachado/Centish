#!/usr/bin/env bash
# Builds Centish Live for macOS or Linux and lays out the standalone app in
# staging/Centish around the release VST3, then runs Live's hardware-free check
# on that layout. Build the VST3 first: npm run build:vst3.
#
#   Linux    staging/Centish/{Centish Live, Centish.vst3/, Quick start.txt, ...}
#   macOS    staging/Centish/{Centish Live.app (the plug-in in Contents/PlugIns), Quick start.txt, ...}
#
# Windows has its own: standalone/package.ps1.
set -euo pipefail
cd "$(dirname "$0")/.."

plugin=.soundor/dist/vst3/Centish.vst3
build=work/live-build
stage=staging/Centish
[ -d "$plugin" ] || { echo "Build the release VST3 first: npm run build:vst3." >&2; exit 1; }

options=(-DCMAKE_BUILD_TYPE=Release)
# Run on the macOS the Quick start promises, whatever SDK built it.
[ "$(uname -s)" = Darwin ] && options+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0)
cmake -S standalone/asio -B "$build" "${options[@]}"
cmake --build "$build" --config Release --parallel 4

rm -rf "$stage"
mkdir -p "$stage"
case "$(uname -s)" in
  Darwin)
    app="$stage/Centish Live.app"
    cp -R "$build/Centish Live.app" "$stage/"
    mkdir -p "$app/Contents/PlugIns"
    cp -R "$plugin" "$app/Contents/PlugIns/"
    # Apple silicon runs only signed code. Ad hoc needs no Apple account; a
    # Developer ID identity (CODESIGN_IDENTITY) signs it for distribution, with
    # the hardened runtime and secure timestamp that notarization asks for.
    # Ad hoc cannot have the hardened runtime: its library validation would
    # refuse the plug-in, which has no team to share.
    identity="${CODESIGN_IDENTITY:--}"
    flags=(--force --sign "$identity")
    [ "$identity" = "-" ] || flags+=(--options runtime --timestamp)
    codesign "${flags[@]}" "$app/Contents/PlugIns/Centish.vst3"
    codesign "${flags[@]}" --entitlements standalone/asio/Live.entitlements "$app"
    codesign --verify --deep --strict --verbose=2 "$app"
    exe="$app/Contents/MacOS/Centish Live"
    cp "standalone/Quick start macOS.txt" "$stage/Quick start.txt" ;;
  *)
    cp "$build/Centish Live" "$stage/"
    cp assets/centish.png "$stage/"
    cp -R "$plugin" "$stage/"
    exe="$stage/Centish Live"
    cp "standalone/Quick start Linux.txt" "$stage/Quick start.txt" ;;
esac
cp standalone/asio/LICENSE "$stage/LICENSE.txt"
cp standalone/asio/NOTICE.txt "$stage/"

# Live's own check: the amp in memory and the session recall, with no audio
# device and no sound. It writes its verdict beside the app. Linux needs a
# display for JUCE's message loop, so a headless machine gets Xvfb.
status=0
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ]; then
  xvfb-run -a "$exe" --check || status=$?
else
  "$exe" --check || status=$?
fi
log="$stage/Centish Live check.log"
if [ -f "$log" ]; then cat "$log"; rm -f "$log"; fi
[ "$status" -eq 0 ] || { echo "Centish Live check failed." >&2; exit 1; }
echo "Open $stage with your audio interface connected."
