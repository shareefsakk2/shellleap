#!/bin/bash
# Makes the .deb and the AppImage in dist/build. Run "npm run build" first.
#
# The AppImage is made from a copy of the same files in which scripts/appimage-start.sh
# stands in front of the program. The .deb doesn't need it: installing it sets up the sandbox.
set -euo pipefail
cd "$(dirname "$0")/.."

npx electron-builder build --linux --dir --publish never
npx electron-builder build --linux deb --publish never

copy=dist/build/appimage-unpacked
rm -rf "$copy"
cp -a dist/build/linux-unpacked "$copy"
# Belongs to the .deb: it names the place where the .deb puts the program
rm -f "$copy/resources/apparmor-profile"
mv "$copy/shell-leap" "$copy/shell-leap.bin"
install -m 755 scripts/appimage-start.sh "$copy/shell-leap"
npx electron-builder build --linux AppImage --prepackaged "$copy" --publish never
rm -rf "$copy"
