<div align="center">
<img src="data/icons/hicolor/scalable/apps/org.gnome.Decibels.svg" height="72">

# Decibels for macOS

A macOS 27+ (Apple silicon) port of [GNOME Decibels](https://apps.gnome.org/Decibels/).
The original GTK4 / libadwaita / GJS / GStreamer application is kept and uses
GTK's native macOS backend.
</div>

## Features

- Native macOS window, menu bar and file open panel
- GStreamer playback with the original waveform and player UI
- Light/dark appearance follows macOS
- In-app preference to make Decibels the default audio-file handler
- Self-contained `.app` / DMG build that does not require Homebrew at runtime

Drag-and-drop is not supported on macOS.

## Requirements

- macOS 27 or newer on Apple silicon
- Xcode Command Line Tools: `xcode-select --install`
- Node.js 22+
- Homebrew:

```sh
brew install gtk4 libadwaita gjs gstreamer meson ninja pkgconf \
  gobject-introspection blueprint-compiler spidermonkey@140 librsvg
```

## Build and run

```sh
./build-aux/macos/build-app.sh
open build/Decibels.app
```

`build-app.sh` installs the JavaScript dependencies, configures Meson, builds
the GResources and assembles `build/Decibels.app`. The bundle links against
Homebrew libraries and is intended for development.

## Distribution

Build a self-contained app and DMG:

```sh
./build-aux/macos/build-app.sh
./build-aux/macos/package-distribution.sh
```

The DMG is written to `dist/Decibels-<version>-macos-arm64.dmg`. The packaged
app bundles the required dylibs, GStreamer plugins, GObject Introspection
typelibs, GSettings schemas and GdkPixbuf loaders, and contains no
`/opt/homebrew` references.

The build is ad-hoc signed, not notarized. On first launch, use
**System Settings → Privacy & Security → Open Anyway**, or:

```sh
xattr -dr com.apple.quarantine /Applications/Decibels.app
```

## Project layout

- `src/` — GJS/TypeScript application sources
- `data/` — Blueprint UI, icons, styles and GResources
- `build-aux/macos/` — app bundle, runtime bundling, distribution and native
  LaunchServices helper
- `README.md` — this file

## Upstream and license

Based on GNOME Decibels 49.6.1. Upstream: <https://gitlab.gnome.org/GNOME/decibels>.
Licensed under the GNU General Public License v3.0; see [LICENSE](LICENSE).
