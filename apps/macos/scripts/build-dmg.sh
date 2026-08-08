#!/usr/bin/env bash
# Package the signed, notarized app as a distributable DMG.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="build/Release/Dossier.app"
DMG="build/Dossier.dmg"
rm -f "$DMG"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "Dossier" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
rm -rf "$STAGE"
echo "dmg: $DMG"
