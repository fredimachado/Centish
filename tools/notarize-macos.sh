#!/usr/bin/env bash
# Sends signed bundles (an .app, a .vst3) to Apple's notary service, waits for the
# verdict and staples the ticket to each, so they open offline with no warning.
# Needs the App Store Connect API key in APP_STORE_CONNECT_KEY_ID,
# APP_STORE_CONNECT_ISSUER_ID and APP_STORE_CONNECT_PRIVATE_KEY (the .p8 file as
# text or base64), which the apple-signing action exports. Without them it only
# warns, so an unsigned or ad hoc build still passes through.
# Usage: tools/notarize-macos.sh <bundle>...
set -euo pipefail

if [ -z "${APP_STORE_CONNECT_KEY_ID:-}" ] || [ -z "${APP_STORE_CONNECT_ISSUER_ID:-}" ] \
   || [ -z "${APP_STORE_CONNECT_PRIVATE_KEY:-}" ]; then
  echo "::warning::No notary credentials: $* is not notarized."
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if grep -q "BEGIN" <<< "$APP_STORE_CONNECT_PRIVATE_KEY"; then
  printf '%s\n' "$APP_STORE_CONNECT_PRIVATE_KEY" > "$work/key.p8"
else
  base64 --decode <<< "$APP_STORE_CONNECT_PRIVATE_KEY" > "$work/key.p8"
fi

for bundle in "$@"; do
  name=$(basename "$bundle")
  ditto -c -k --keepParent "$bundle" "$work/$name.zip"
  echo "Notarizing $name"
  out=$(xcrun notarytool submit "$work/$name.zip" --key "$work/key.p8" \
          --key-id "$APP_STORE_CONNECT_KEY_ID" --issuer "$APP_STORE_CONNECT_ISSUER_ID" \
          --wait --timeout 30m 2>&1) || true
  echo "$out"
  if ! grep -q "status: Accepted" <<< "$out"; then
    id=$(grep -m1 "id:" <<< "$out" | awk '{print $2}' || true)
    if [ -n "${id:-}" ]; then
      xcrun notarytool log "$id" --key "$work/key.p8" \
        --key-id "$APP_STORE_CONNECT_KEY_ID" --issuer "$APP_STORE_CONNECT_ISSUER_ID" || true
    fi
    echo "::error::Apple did not accept $name."
    exit 1
  fi
  # The ticket can take a moment to reach the stapling service.
  stapled=0
  for _ in 1 2 3 4 5 6; do
    if xcrun stapler staple "$bundle"; then stapled=1; break; fi
    sleep 20
  done
  [ "$stapled" -eq 1 ] || { echo "::error::Could not staple the ticket to $name."; exit 1; }
  xcrun stapler validate "$bundle"
done
