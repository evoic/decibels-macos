#!/usr/bin/env bash
#
# Build Decibels.app for macOS.
#
# Requirements (Homebrew):
#   gtk4 libadwaita gjs gstreamer meson ninja pkgconf gobject-introspection
#   blueprint-compiler spidermonkey@140
#
# The bundle links against the Homebrew libraries; it is not self-contained.
# Run this script again after changing the sources.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP="${DECIBELS_APP_BUNDLE:-$ROOT/build/Decibels.app}"
BUILD_DIR="${DECIBELS_BUILD_DIR:-$ROOT/_build}"
PREFIX="$APP/Contents/Resources"

VERSION="$(sed -n "s/^ *version: '\\([^']*\\)',$/\\1/p" "$ROOT/meson.build" | head -n 1)"

if [[ -z "$VERSION" ]]; then
  echo "error: could not read the project version from meson.build" >&2
  exit 1
fi

for tool in meson ninja clang rsvg-convert iconutil codesign brew; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: $tool is required (install it with Homebrew)" >&2
    exit 1
  fi
done

if [[ ! -x "$ROOT/node_modules/.bin/tsc" ]]; then
  echo "==> Installing JavaScript dependencies"
  (cd "$ROOT" && npm ci --no-audit --no-fund)
fi

# gjs' pkg-config file depends on mozjs, which Homebrew keeps keg-only.
SPIDERMONKEY_PREFIX="$(brew --prefix spidermonkey@140)"
export PKG_CONFIG_PATH="$SPIDERMONKEY_PREFIX/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
export PATH="$ROOT/node_modules/.bin:$PATH"

echo "==> Configuring the Meson build"
if [[ -f "$BUILD_DIR/meson-private/coredata.dat" ]]; then
  meson setup --reconfigure "$BUILD_DIR" "$ROOT" \
    --prefix="$PREFIX" -Dprofile=default
else
  meson setup "$BUILD_DIR" "$ROOT" \
    --prefix="$PREFIX" -Dprofile=default
fi

echo "==> Building and installing resources"
meson install -C "$BUILD_DIR"

echo "==> Assembling the application bundle"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

install -m 755 \
  "$BUILD_DIR/src/org.gnome.Decibels.macos" \
  "$APP/Contents/MacOS/Decibels"

# The Meson launcher embeds the versioned Homebrew Cellar path of the GJS
# console. Use the stable bin symlink instead so a gjs upgrade does not break
# the bundle.
GJS_BIN="$(command -v gjs)"
sed -i '' "1s|^#!.*$|#!$GJS_BIN -m|" "$APP/Contents/MacOS/Decibels"

clang -fobjc-arc -O2 -Wno-deprecated-declarations \
  -mmacosx-version-min=13.0 \
  -framework Foundation -framework AppKit -framework CoreServices -framework UniformTypeIdentifiers \
  "$ROOT/build-aux/macos/decibels-defaults.m" \
  -o "$APP/Contents/MacOS/decibels-defaults"

ICON_SVG="$ROOT/data/icons/hicolor/scalable/apps/org.gnome.Decibels.svg"
ICON_WORK="$(mktemp -d)"
trap 'rm -rf "$ICON_WORK"' EXIT
ICONSET="$ICON_WORK/Decibels.iconset"
mkdir -p "$ICONSET"

for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" "$ICON_SVG" \
    -o "$ICONSET/icon_${size}x${size}.png"
  rsvg-convert -w "$((size * 2))" -h "$((size * 2))" "$ICON_SVG" \
    -o "$ICONSET/icon_${size}x${size}@2x.png"
done

iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/Decibels.icns"

sed "s/@PACKAGE_VERSION@/$VERSION/g" \
  "$ROOT/build-aux/macos/Info.plist.in" \
  >"$APP/Contents/Info.plist"
printf 'APPL????' >"$APP/Contents/PkgInfo"
plutil -lint "$APP/Contents/Info.plist" >/dev/null

echo "==> Signing (ad hoc)"
codesign --force --deep --sign - "$APP"

# Register the bundle immediately so "Open With" and the in-app preference can
# select it without waiting for the LaunchServices cache to notice the build.
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "$LSREGISTER" ]]; then
  "$LSREGISTER" -f "$APP"
fi

touch "$APP"

echo
echo "Built $APP"
echo "Run it with: open \"$APP\""
