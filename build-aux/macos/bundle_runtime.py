#!/usr/bin/env python3
"""Copy the macOS runtime closure of Decibels into the app bundle.

The app is built against Homebrew, so the executable, the dlopen'd GTK /
libadwaita / GStreamer libraries, the GStreamer plugins, the GdkPixbuf loaders
and the helper tools all point at /opt/homebrew. This script:

  * resolves the transitive dylib closure of every runtime entry point,
  * copies the libraries into Contents/Frameworks,
  * rewrites install names, IDs and rpaths to @executable_path/../Frameworks,
  * reports any remaining Homebrew reference.

It intentionally does not use dylibbundler: that tool erases its output
directory, which is the same directory holding the bundle's libraries.
"""

from __future__ import annotations

import glob
import os
import shutil
import subprocess
import sys

APP = os.path.abspath(sys.argv[1])
BREW = os.path.abspath(sys.argv[2])

CONTENTS = os.path.join(APP, "Contents")
MACOS = os.path.join(CONTENTS, "MacOS")
FRAMEWORKS = os.path.join(CONTENTS, "Frameworks")
RESOURCES = os.path.join(CONTENTS, "Resources")
PLUGINS = os.path.join(RESOURCES, "lib", "gstreamer-1.0")
LOADERS = os.path.join(RESOURCES, "lib", "gdk-pixbuf", "loaders")

GST_PLUGIN_NAMES = [
    "coreelements",
    "playback",
    "typefindfunctions",
    "audioparsers",
    "audioconvert",
    "audioresample",
    "volume",
    "autodetect",
    "osxaudio",
    "mpg123",
    "flac",
    "vorbis",
    "ogg",
    "opus",
    "wavparse",
    "isomp4",
    "libav",
    "id3demux",
    "audiofx",
    "level",
]


def run(args: list[str], check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(args, check=check, text=True, capture_output=True)


def otool_deps(path: str) -> list[str]:
    result = run(["otool", "-L", path], check=False)
    deps: list[str] = []
    for line in result.stdout.splitlines()[1:]:
        line = line.strip()
        if not line:
            continue
        dep = line.split(" (compatibility")[0].strip()
        # Some Mach-O bundles (for example the GdkPixbuf loaders) list their
        # own LC_ID_DYLIB at the top of otool -L; it is not a dependency.
        if dep and os.path.basename(dep) != os.path.basename(path):
            deps.append(dep)
    return deps


def otool_rpaths(path: str) -> list[str]:
    result = run(["otool", "-l", path], check=False)
    lines = result.stdout.splitlines()
    rpaths: list[str] = []
    for index, line in enumerate(lines):
        if line.strip().startswith("cmd LC_RPATH"):
            for following in lines[index + 1 : index + 5]:
                value = following.strip()
                if value.startswith("path "):
                    rpaths.append(value[5:].split(" (offset")[0].strip())
                    break
    return rpaths


def build_index() -> dict[str, str]:
    index: dict[str, str] = {}

    def add(path: str) -> None:
        real = os.path.realpath(path)
        if os.path.isfile(real):
            index.setdefault(os.path.basename(path), real)
            index.setdefault(os.path.basename(real), real)

    for path in glob.glob(os.path.join(BREW, "lib", "*")):
        add(path)
    for path in glob.glob(os.path.join(BREW, "Cellar", "*", "*", "lib", "*")):
        add(path)
    return index


INDEX = build_index()


def resolve_dep(dep: str, current: str) -> str | None:
    if dep.startswith("@executable_path/"):
        return None
    if dep.startswith("@loader_path/"):
        candidate = os.path.join(
            os.path.dirname(os.path.realpath(current)), dep[len("@loader_path/") :]
        )
        return os.path.realpath(candidate) if os.path.exists(candidate) else None
    if dep.startswith("@rpath/"):
        return INDEX.get(os.path.basename(dep))
    if dep.startswith(BREW) or dep.startswith("/usr/local/Cellar"):
        if os.path.exists(dep):
            return os.path.realpath(dep)
        return INDEX.get(os.path.basename(dep))
    return None


COLLECTED: dict[str, str] = {}
VISITED: set[str] = set()
ROOTS: list[tuple[str, str]] = []
ROOT_SOURCES: set[str] = set()


def collect(path: str) -> None:
    real = os.path.realpath(path)
    if real in VISITED:
        return
    VISITED.add(real)

    for dep in otool_deps(real):
        source = resolve_dep(dep, real)
        if source is None:
            continue
        if source.startswith("/usr/lib") or source.startswith("/System"):
            continue

        # Keep the name used in the load command (for example the unversioned
        # libicui18n.79.dylib symlink); the resolved file may be a more
        # specific versioned name.
        name = os.path.basename(dep)
        if name in COLLECTED:
            if COLLECTED[name] != source:
                print(
                    f"warning: basename collision for {name}: "
                    f"{COLLECTED[name]} vs {source}",
                    file=sys.stderr,
                )
            continue
        COLLECTED[name] = source
        collect(source)


def add_root(source: str, destination: str) -> None:
    real = os.path.realpath(source)
    if not os.path.isfile(real):
        sys.exit(f"error: missing runtime file {source}")
    ROOTS.append((real, destination))
    ROOT_SOURCES.add(real)
    collect(real)


def prepare() -> None:
    for directory in (MACOS, FRAMEWORKS, PLUGINS, LOADERS):
        os.makedirs(directory, exist_ok=True)

    add_root(os.path.join(BREW, "bin", "gjs"), "MacOS/decibels-gjs")
    scanner_candidates = [
        os.path.join(BREW, "libexec", "gstreamer-1.0", "gst-plugin-scanner"),
        *glob.glob(
            os.path.join(
                BREW, "Cellar", "gstreamer", "*", "libexec", "gstreamer-1.0",
                "gst-plugin-scanner",
            )
        ),
    ]
    scanner = next((path for path in scanner_candidates if os.path.isfile(path)), None)
    if scanner is None:
        sys.exit("error: could not find gst-plugin-scanner")
    add_root(scanner, "MacOS/gst-plugin-scanner")
    add_root(
        os.path.join(BREW, "bin", "gdk-pixbuf-query-loaders"),
        "MacOS/gdk-pixbuf-query-loaders",
    )

    for library in (
        "libgtk-4.1.dylib",
        "libadwaita-1.0.dylib",
        "libgstreamer-1.0.0.dylib",
        "libgstplay-1.0.0.dylib",
        "libgstaudio-1.0.0.dylib",
        "libgstpbutils-1.0.0.dylib",
        "libgstbase-1.0.0.dylib",
        "libgstvideo-1.0.0.dylib",
        "libgsttag-1.0.0.dylib",
    ):
        add_root(os.path.join(BREW, "lib", library), f"Frameworks/{library}")

    for plugin in GST_PLUGIN_NAMES:
        name = f"libgst{plugin}.dylib"
        add_root(
            os.path.join(BREW, "lib", "gstreamer-1.0", name),
            f"Resources/lib/gstreamer-1.0/{name}",
        )

    loader_dir = os.path.join(BREW, "lib", "gdk-pixbuf-2.0", "2.10.0", "loaders")
    for loader in glob.glob(os.path.join(loader_dir, "*")):
        if os.path.isfile(loader):
            add_root(
                loader,
                f"Resources/lib/gdk-pixbuf/loaders/{os.path.basename(loader)}",
            )


def copy_runtime() -> list[str]:
    fixed: list[str] = []

    for name, source in COLLECTED.items():
        destination = os.path.join(FRAMEWORKS, name)
        shutil.copy2(source, destination)
        os.chmod(destination, 0o755)

    for source, relative in ROOTS:
        destination = os.path.join(CONTENTS, relative)
        shutil.copy2(source, destination)
        os.chmod(destination, 0o755)
        if relative.startswith("MacOS/"):
            continue
        fixed.append(destination)

    fixed.extend(
        os.path.join(FRAMEWORKS, name) for name in COLLECTED
    )
    return fixed


def fix_binary(path: str, set_id: bool) -> None:
    real = os.path.realpath(path)

    for dep in otool_deps(real):
        name = os.path.basename(dep)
        if (
            name in COLLECTED
            or dep.startswith(BREW)
            or dep.startswith("@rpath/")
            or dep.startswith("@loader_path/")
        ):
            new_dep = f"@executable_path/../Frameworks/{name}"
            if dep != new_dep:
                run(["install_name_tool", "-change", dep, new_dep, real], check=False)

    if set_id:
        new_id = f"@executable_path/../Frameworks/{os.path.basename(real)}"
        run(["install_name_tool", "-id", new_id, real], check=False)

    for rpath in otool_rpaths(real):
        if "/opt/homebrew" in rpath or "Cellar" in rpath or rpath.startswith("@loader_path"):
            run(["install_name_tool", "-delete_rpath", rpath, real], check=False)

    if "@executable_path/../Frameworks" not in otool_rpaths(real):
        run(
            ["install_name_tool", "-add_rpath", "@executable_path/../Frameworks", real],
            check=False,
        )


def fix_all(fixed_paths: list[str]) -> None:
    for path in fixed_paths:
        fix_binary(path, set_id=True)

    for executable in (
        "MacOS/decibels-gjs",
        "MacOS/gst-plugin-scanner",
        "MacOS/gdk-pixbuf-query-loaders",
    ):
        fix_binary(os.path.join(CONTENTS, executable), set_id=False)


def verify(fixed_paths: list[str]) -> None:
    leaks: list[str] = []
    framework_prefix = "@executable_path/../Frameworks/"

    for path in fixed_paths + [
        os.path.join(CONTENTS, "MacOS/decibels-gjs"),
        os.path.join(CONTENTS, "MacOS/gst-plugin-scanner"),
        os.path.join(CONTENTS, "MacOS/gdk-pixbuf-query-loaders"),
    ]:
        for dep in otool_deps(path):
            if dep.startswith(BREW) or dep.startswith("/usr/local/Cellar"):
                leaks.append(f"{path}: {dep}")
            elif dep.startswith("@rpath/"):
                leaks.append(f"{path}: unresolved {dep}")
            elif dep.startswith(framework_prefix):
                name = dep[len(framework_prefix) :]
                if not os.path.isfile(os.path.join(FRAMEWORKS, name)):
                    leaks.append(f"{path}: missing {name}")

    if leaks:
        print("error: Homebrew references remain:", file=sys.stderr)
        for leak in leaks:
            print(f"  {leak}", file=sys.stderr)
        sys.exit(1)


def main() -> None:
    prepare()
    fixed = copy_runtime()
    fix_all(fixed)
    verify(fixed)
    print(f"bundled {len(COLLECTED)} libraries and {len(ROOTS)} runtime entries")


if __name__ == "__main__":
    main()
