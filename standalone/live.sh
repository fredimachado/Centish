#!/usr/bin/env bash
# Builds Centish Live for macOS or Linux, lays it out beside the release VST3 in
# work/live-stage, and runs Live's hardware-free check on that layout.
# Build the VST3 first: npm run build:vst3.
set -euo pipefail
cd "$(dirname "$0")/.."

plugin=.soundor/dist/vst3/Centish.vst3
build=work/live-build
stage=work/live-stage
[ -d "$plugin" ] || { echo "Build the release VST3 first: npm run build:vst3." >&2; exit 1; }

cmake -S standalone/asio -B "$build" -DCMAKE_BUILD_TYPE=Release
cmake --build "$build" --config Release --parallel 4

rm -rf "$stage"
mkdir -p "$stage"
case "$(uname -s)" in
  Darwin)
    cp -R "$build/Centish Live.app" "$stage/"
    exe="$stage/Centish Live.app/Contents/MacOS/Centish Live" ;;
  *)
    cp "$build/Centish Live" "$stage/"
    exe="$stage/Centish Live" ;;
esac
cp -R "$plugin" "$stage/"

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
