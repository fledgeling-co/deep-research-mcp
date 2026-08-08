#!/usr/bin/env bash
# The macOS gate. `pnpm gate` is turbo over the JS workspace and DOES NOT COMPILE
# SWIFT — a macOS item can report a green root gate over a target that does not
# build. This script is the missing half, and both must be green before merge.
#
# Four steps, cheapest first:
#   1. swift build  — compiles AppCore AND DossierUI, so no view can rot unseen
#   2. swift test   — the design rules, the file contract, the presentation decisions
#   3. xcodegen     — regenerates the .xcodeproj from project.yml, the source of truth
#   4. xcodebuild   — compiles the app target: @main, the scenes, the menus
#
# Step 4 is the one that catches what `swift build` cannot: AppMain is outside SPM,
# so a broken scene or a missing product dependency is invisible until here.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
echo "==> macOS gate · $ROOT"

echo "==> [1/4] swift build"
swift build

echo "==> [2/4] swift test"
swift test

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "!!! xcodegen is not installed — the .xcodeproj is generated, never committed."
  echo "!!! brew install xcodegen, then re-run. Failing rather than reporting a green"
  echo "!!! gate over an app target that was never compiled."
  exit 1
fi

echo "==> [3/4] xcodegen generate"
xcodegen generate

echo "==> [4/4] xcodebuild (unsigned)"
# Unsigned: the gate must run without a Developer ID, on CI and on a fresh clone.
# Signing is exercised by scripts/sign.sh, which is a release concern.
xcodebuild \
  -project Dossier.xcodeproj \
  -scheme Dossier \
  -destination 'platform=macOS' \
  -configuration Debug \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  build \
  | tail -20

echo "==> macOS gate green"
