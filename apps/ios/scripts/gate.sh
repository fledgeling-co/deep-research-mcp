#!/usr/bin/env bash
# The iOS gate.
#
# `apps/ios` had been compiled by NO gate at all until this file existed — the
# same shape of gap `packages/dossier-kit` had before `swift:gate`: turbo cannot
# see a Swift target, and `macos:gate` builds a different project. A green
# `pnpm gate` said nothing about whether the phone's code compiled.
#
# There is no SPM package here (the app and its widget extension are Xcode
# targets), so the gate is xcodegen + xcodebuild. The extension is embedded in
# the app, so building the app scheme compiles the Live Activity, the widgets
# and the Control Centre control too.
set -euo pipefail

cd "$(dirname "$0")/.."
echo "==> iOS gate · $(pwd)"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "!!! xcodegen is not installed — the .xcodeproj is generated, never committed."
  echo "!!! brew install xcodegen, then re-run. Failing rather than reporting a green"
  echo "!!! gate over targets that were never compiled."
  exit 1
fi

echo "==> [1/4] xcodegen generate"
xcodegen generate

echo "==> [2/4] xcodebuild (simulator, unsigned)"
xcodebuild \
  -project Dossier.xcodeproj \
  -scheme Dossier \
  -destination 'generic/platform=iOS Simulator' \
  -configuration Debug \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  build \
  | tail -5

echo "==> [3/4] widget extension embedded?"
# A widget extension that is not embedded is a widget the system never sees, and
# the app still builds green without it — so this is checked rather than assumed.
PRODUCTS=$(xcodebuild -project Dossier.xcodeproj -scheme Dossier \
  -destination 'generic/platform=iOS Simulator' -configuration Debug \
  -showBuildSettings 2>/dev/null | awk -F' = ' '/ BUILT_PRODUCTS_DIR /{print $2; exit}')
APPEX="$PRODUCTS/Dossier.app/PlugIns/DossierWidgetsExtension.appex"
if [ ! -d "$APPEX" ]; then
  echo "!!! no widget extension at $APPEX"
  exit 1
fi
echo "    $APPEX"

echo "==> [4/4] xcodebuild test"
# Tests need a concrete simulator, not the generic destination the build uses.
# Discovered rather than hardcoded: simulator names change with every Xcode.
SIM_ID=$(xcrun simctl list devices available --json \
  | python3 -c 'import json,sys; d=json.load(sys.stdin)["devices"]; print(next((x["udid"] for rs in d.values() for x in rs if x.get("isAvailable") and "iPhone" in x["name"]), ""))')
if [ -z "$SIM_ID" ]; then
  echo "!!! no available iPhone simulator — failing rather than reporting a green"
  echo "!!! gate over tests that never ran."
  exit 1
fi
# The same signing overrides step 2 passes. They were absent here until
# DOS-typefaces added the project's first SPM RESOURCE bundle: an SPM target with
# no resources produces no bundle to sign, so the test step got away with it, and
# the first package to carry resources failed with `Command CodeSign failed`
# while `xcodebuild build` stayed green. A gate whose steps disagree about
# signing is a gate that breaks on a change unrelated to signing.
xcodebuild \
  -project Dossier.xcodeproj \
  -scheme Dossier \
  -destination "id=$SIM_ID" \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  test \
  | grep -E 'Executed [0-9]+ tests|\*\* TEST' || true
# `swift test` prints a green "0 tests" summary next to the real counts, and
# xcodebuild's tail is no more trustworthy — so the exit status is taken from
# xcodebuild itself rather than read off the output.
xcodebuild -project Dossier.xcodeproj -scheme Dossier -destination "id=$SIM_ID" \
  CODE_SIGN_IDENTITY="" CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO \
  test >/dev/null 2>&1

echo "==> iOS gate green"
