#!/bin/bash
# Build "RAW Editor.app" (native macOS wrapper around the web app).
#   ./macos/build-app.sh            # build into macos/build/
#   ./macos/build-app.sh --install  # ...and copy it to /Applications
#   ./macos/build-app.sh --dmg      # ...and package RAW-Editor-<version>.dmg for a release
set -euo pipefail

# The app's version: releases are tagged vX.Y.Z. Bump MAC_VERSION for each
# release (semver) and MAC_BUILD every time. package.json's version is unused.
MAC_VERSION="1.0.0"
MAC_BUILD="1"

INSTALL=0
DMG=0
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=1 ;;
    --dmg) DMG=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT="$HERE/build"
APP="$OUT/RAW Editor.app"

echo "==> Building web app"
(cd "$ROOT" && npm run build)

echo "==> Assembling bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -R "$ROOT/dist" "$APP/Contents/Resources/web"
# Service worker / PWA files are not used inside the app bundle
rm -f "$APP/Contents/Resources/web/sw.js" "$APP/Contents/Resources/web/registerSW.js" "$APP/Contents/Resources/web"/workbox-*.js
sed -e "s/__VERSION__/$MAC_VERSION/g" -e "s/__BUILD__/$MAC_BUILD/g" "$HERE/Info.plist" > "$APP/Contents/Info.plist"

echo "==> Compiling Swift wrapper (arm64)"
swiftc -O -target arm64-apple-macos14.0 \
  -framework AppKit -framework WebKit -framework UniformTypeIdentifiers \
  "$HERE/main.swift" -o "$APP/Contents/MacOS/RAWEditor"

echo "==> Icon"
ICONSET="$OUT/AppIcon.iconset"
rm -rf "$ICONSET" && mkdir -p "$ICONSET"
SRC="$OUT/AppIcon-1024.png"
swift "$HERE/make-icon.swift" "$SRC"
for s in 16 32 128 256 512; do
  sips -z $s $s "$SRC" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2)); sips -z $d $d "$SRC" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

echo "==> Ad-hoc signing"
codesign --force --deep --sign - "$APP"

if [[ $DMG == 1 ]]; then
  # Drag-to-install disk image: the app next to a link to /Applications.
  echo "==> Disk image"
  DMG_PATH="$OUT/RAW-Editor-$MAC_VERSION.dmg"
  STAGE="$OUT/dmg"
  rm -rf "$STAGE" "$DMG_PATH" && mkdir -p "$STAGE"
  cp -R "$APP" "$STAGE/"
  ln -s /Applications "$STAGE/Applications"
  if diskutil image create from -h >/dev/null 2>&1; then
    diskutil image create from --format UDZO --volumeName "RAW Editor $MAC_VERSION" "$STAGE" "$DMG_PATH" >/dev/null
  else # older macOS without `diskutil image`
    hdiutil create -volname "RAW Editor $MAC_VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG_PATH" >/dev/null
  fi
  rm -rf "$STAGE"
  echo "Disk image: $DMG_PATH"
fi

if [[ $INSTALL == 1 ]]; then
  echo "==> Installing to /Applications"
  rm -rf "/Applications/RAW Editor.app"
  cp -R "$APP" "/Applications/RAW Editor.app"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "/Applications/RAW Editor.app" || true
  # Make Finder/Dock pick up the new icon instead of a cached generic one
  touch "/Applications/RAW Editor.app"
  killall Dock 2>/dev/null || true
  echo "Installed: /Applications/RAW Editor.app"
else
  echo "Built: $APP"
fi
