#!/usr/bin/env bash
# Build the release VST3 first with npm run build:vst3.
set -euo pipefail
cd "$(dirname "$0")/.."
stage=staging/Centish

if [[ $(uname -s) == Darwin ]]; then
  export MACOSX_DEPLOYMENT_TARGET=12.0
  cmake -P standalone/package.cmake
  app="$stage/Centish Live.app"
  plist="$app/Contents/Info.plist"
  version=$(node -p "require('./package.json').version")
  plutil -replace CFBundleIdentifier -string com.centish.live "$plist"
  plutil -replace CFBundleVersion -string "$version" "$plist"
  plutil -insert CFBundleShortVersionString -string "$version" "$plist"
  plutil -insert LSMinimumSystemVersion -string "$MACOSX_DEPLOYMENT_TARGET" "$plist"

  # Sign inside out. Only Developer ID builds use the hardened runtime.
  identity="${CODESIGN_IDENTITY:--}"
  flags=(--force --sign "$identity")
  [[ "$identity" == "-" ]] || flags+=(--options runtime --timestamp)
  codesign "${flags[@]}" "$app/Contents/PlugIns/Centish.vst3"
  codesign "${flags[@]}" --entitlements standalone/Live.entitlements "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
  exe="$app/Contents/MacOS/Soundor"
else
  cmake -P standalone/package.cmake
  exe="$stage/Centish Live"
fi

# Check the final layout after relocation and signing. Neither opens a device.
"$exe" --check
if [[ ${CI:-} == true ]]; then
  if [[ $(uname -s) == Linux && -z ${DISPLAY:-} ]]; then
    xvfb-run -a -s "-screen 0 1920x1200x24" "$exe" --check-editor
  else
    "$exe" --check-editor
  fi
fi
echo "Open $stage with your audio interface connected."
