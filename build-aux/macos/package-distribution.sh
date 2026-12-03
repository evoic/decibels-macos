#!/usr/bin/env bash
#
# Build a self-contained Decibels.app and a distributable DMG.
#
# The regular build (build-app.sh) links against Homebrew. This script copies
# the runtime closure (dylibs, GObject Introspection typelibs, GSettings
# schemas, GdkPixbuf loaders, GStreamer plugins and helper tools) into the
# bundle and rewrites the install names, so the result runs on a Mac without
# Homebrew.
#
# The bundle is ad-hoc signed. It is not notarized; macOS asks the user to
# confirm the first launch when the DMG was downloaded.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC_APP="$ROOT/build/Decibels.app"
DIST="$ROOT/dist"
APP="$DIST/Decibels.app"
BREW="${HOMEBREW_PREFIX:-$(brew --prefix)}"
RES="$APP/Contents/Resources"
VERSION="$(sed -n "s/^ *version: '\\([^']*\\)',$/\\1/p" "$ROOT/meson.build" | head -1)"

log() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

[[ -d "$SRC_APP" ]] || die "run build-aux/macos/build-app.sh first"
[[ -n "$VERSION" ]] || die "cannot determine version"

for tool in python3 codesign hdiutil; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done

log "Staging $APP"
rm -rf "$DIST"
mkdir -p "$DIST"
cp -R "$SRC_APP" "$APP"
mkdir -p "$RES/lib/girepository-1.0" "$RES/share/glib-2.0/schemas" "$RES/etc/fonts"

log "Bundling the runtime closure"
python3 "$ROOT/build-aux/macos/bundle_runtime.py" "$APP" "$BREW"

log "Bundling GObject Introspection typelibs"
cp "$BREW/lib/girepository-1.0/"*.typelib "$RES/lib/girepository-1.0/"
# GJS loads its private GObject types from this typelib at startup.
cp "$BREW"/Cellar/gjs/*/lib/gjs/girepository-1.0/GjsPrivate-1.0.typelib \
  "$RES/lib/girepository-1.0/" 2>/dev/null || true

log "Bundling GSettings schemas and fontconfig"
cp "$BREW/share/glib-2.0/schemas/gschemas.compiled" \
  "$RES/share/glib-2.0/schemas/gschemas.compiled"
cp -R "$BREW/etc/fonts/." "$RES/etc/fonts/"
rm -f "$RES/etc/fonts/conf.d/README"
# Fontconfig writes its cache to the Homebrew prefix by default; point it at
# the per-user cache used by the launcher instead.
sed -i '' "s|$BREW/var/cache/fontconfig|~/Library/Caches/Decibels/fontconfig|" \
  "$RES/etc/fonts/fonts.conf"

# ---------------------------------------------------------------------------
# Launcher
# ---------------------------------------------------------------------------

log "Installing the self-contained launcher"
# Keep the GJS launcher (it derives the bundle prefix from its own path) and
# wrap it with a shell script that points the runtimes at the bundled data.
# It lives in Resources/bin because codesign refuses unsigned code objects in
# Contents/MacOS.
mkdir -p "$RES/bin"
mv "$APP/Contents/MacOS/Decibels" "$RES/bin/decibels-launcher.js"
tail -n +2 "$RES/bin/decibels-launcher.js" >"$RES/bin/decibels-launcher.js.tmp"
mv "$RES/bin/decibels-launcher.js.tmp" "$RES/bin/decibels-launcher.js"
python3 - "$RES/bin/decibels-launcher.js" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text()
old = """const launcher_path = GLib.filename_from_uri(import.meta.url)[0];
const macos_dir = GLib.path_get_dirname(launcher_path);
const contents_dir = GLib.path_get_dirname(macos_dir);
const resources_dir = GLib.build_filenamev([contents_dir, "Resources"]);"""
new = """const launcher_path = GLib.filename_from_uri(import.meta.url)[0];
const launcher_dir = GLib.path_get_dirname(launcher_path);
const resources_dir = GLib.path_get_dirname(launcher_dir);
const contents_dir = GLib.path_get_dirname(resources_dir);"""
if old not in text:
    raise SystemExit("launcher prefix computation not found")
path.write_text(text.replace(old, new))
PY
chmod 644 "$RES/bin/decibels-launcher.js"

# The Linux launcher with a build-time prefix is not used in the bundle.
rm -f "$RES/bin/org.gnome.Decibels"

cat >"$APP/Contents/MacOS/Decibels" <<'LAUNCHER'
#!/bin/sh
# Self-contained Decibels launcher: point the GTK/GJS/GStreamer runtimes at the
# libraries and data inside this bundle, then hand over to the bundled GJS.
set -u

CONTENTS="$(cd "$(dirname "$0")/.." && pwd)"
RESOURCES="$CONTENTS/Resources"
FRAMEWORKS="$CONTENTS/Frameworks"
CACHE="${XDG_CACHE_HOME:-$HOME/Library/Caches}/Decibels"
if ! mkdir -p "$CACHE" 2>/dev/null; then
  # Sandboxed or managed environments may not allow writing to
  # ~/Library/Caches; fall back to the per-user temporary directory.
  CACHE="${TMPDIR:-/tmp}/Decibels-$(id -u)"
  if ! mkdir -p "$CACHE" 2>/dev/null; then
    CACHE=""
  fi
fi

export DYLD_FALLBACK_LIBRARY_PATH="$FRAMEWORKS"
export GI_TYPELIB_PATH="$RESOURCES/lib/girepository-1.0"
export GSETTINGS_SCHEMA_DIR="$RESOURCES/share/glib-2.0/schemas"
export XDG_DATA_DIRS="$RESOURCES/share:/usr/local/share:/usr/share"
export FONTCONFIG_PATH="$RESOURCES/etc/fonts"
export FONTCONFIG_FILE="$RESOURCES/etc/fonts/fonts.conf"

export GST_PLUGIN_SYSTEM_PATH="$RESOURCES/lib/gstreamer-1.0"
export GST_PLUGIN_PATH="$RESOURCES/lib/gstreamer-1.0"
export GST_PLUGIN_SCANNER="$CONTENTS/MacOS/gst-plugin-scanner"
unset GST_PLUGIN_PATH_1_0 2>/dev/null || true

if [ -n "$CACHE" ]; then
  export GST_REGISTRY="$CACHE/gstreamer-registry.bin"
fi

# GdkPixbuf caches absolute module paths; regenerate it for this bundle
# location so SVG icons keep working after moving the app.
if [ -n "$CACHE" ] && [ -x "$CONTENTS/MacOS/gdk-pixbuf-query-loaders" ]; then
  "$CONTENTS/MacOS/gdk-pixbuf-query-loaders" \
    "$RESOURCES/lib/gdk-pixbuf/loaders/"* >"$CACHE/loaders.cache" 2>/dev/null || true
  export GDK_PIXBUF_MODULE_FILE="$CACHE/loaders.cache"
  export GDK_PIXBUF_MODULEDIR="$RESOURCES/lib/gdk-pixbuf/loaders"
fi

exec "$CONTENTS/MacOS/decibels-gjs" -m \
  "$RESOURCES/bin/decibels-launcher.js" "$@"
LAUNCHER
chmod 755 "$APP/Contents/MacOS/Decibels"

# ---------------------------------------------------------------------------
# Verification and signing
# ---------------------------------------------------------------------------

log "Checking for Homebrew references"
LEAKS=0
while IFS= read -r -d '' file; do
  if file "$file" | grep -q 'Mach-O'; then
    if otool -L "$file" 2>/dev/null | grep -q "$BREW"; then
      echo "leaked install name: $file" >&2
      LEAKS=1
    fi
    if otool -l "$file" 2>/dev/null | grep -A2 LC_RPATH | grep -q "$BREW"; then
      echo "leaked rpath: $file" >&2
      LEAKS=1
    fi
  fi
done < <(find "$APP" -type f -print0)

if grep -aIl "$BREW" "$RES/lib/girepository-1.0"/*.typelib 2>/dev/null; then
  echo "warning: Homebrew paths remain in typelibs" >&2
fi

if [[ "$LEAKS" -ne 0 ]]; then
  die "bundle still references Homebrew; aborting"
fi

log "Signing (ad hoc)"
# Sign every Mach-O explicitly: the GStreamer plugins and GdkPixbuf loaders
# live in Resources/lib (plain directories, not bundles), which --deep refuses
# to traverse. The final app signature seals the bundle afterwards.
while IFS= read -r -d '' file; do
  if file "$file" | grep -q 'Mach-O'; then
    codesign --force --sign - "$file" >/dev/null 2>&1 || true
  fi
done < <(find "$APP" -type f -print0)
codesign --force --sign - "$APP"

log "Creating DMG"
STAGE="$DIST/dmg"
DMG="$DIST/Decibels-$VERSION-macos-arm64.dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/Decibels.app"
ln -s /Applications "$STAGE/Applications"
if hdiutil create -volname "Decibels" -srcfolder "$STAGE" \
  -ov -format UDZO "$DMG" >/dev/null; then
  rm -rf "$STAGE"
else
  echo "warning: hdiutil could not create the DMG (sandbox restriction?)" >&2
  echo "         the self-contained app is still available at $APP" >&2
  exit 1
fi

echo
echo "Self-contained app: $APP"
echo "Disk image:         $DMG"
echo "Size:               $(du -sh "$APP" | cut -f1) app, $(du -sh "$DMG" | cut -f1) dmg"
