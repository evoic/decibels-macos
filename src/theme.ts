import Adw from "gi://Adw";
import Gio from "gi://Gio";
import GLib from "gi://GLib";

import { IS_MACOS, macos_helper_path } from "./defaults.js";

let monitor: Gio.FileMonitor | null = null;
let pending_read: number | null = null;
let reading = false;

function apply_color_scheme(dark: boolean) {
  const manager = Adw.StyleManager.get_default();

  if (!manager) return;

  manager.set_color_scheme(
    dark ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT,
  );
}

/**
 * Read the settled macOS appearance once.
 *
 * This used to run a long-lived watcher process, but macOS registered that
 * child as a background task and showed a "running in the background"
 * notification. Instead the global preferences file is monitored and a
 * short-lived helper reads the value only when it changes.
 */
function read_theme() {
  const helper = macos_helper_path();

  if (!helper || reading) return;

  reading = true;

  try {
    const subprocess = Gio.Subprocess.new(
      [helper, "read-theme"],
      Gio.SubprocessFlags.STDOUT_PIPE,
    );

    subprocess.communicate_utf8_async(null, null, (source, result) => {
      reading = false;

      try {
        const [, stdout] = (source as Gio.Subprocess).communicate_utf8_finish(
          result,
        );
        const value = stdout.trim();

        if (value === "dark") {
          apply_color_scheme(true);
        } else if (value === "light") {
          apply_color_scheme(false);
        }
      } catch (error) {
        console.warn(`Unable to read the macOS appearance: ${error}`);
      }
    });
  } catch (error) {
    reading = false;
    console.warn(`Unable to start the macOS appearance helper: ${error}`);
  }
}

export function watch_system_appearance() {
  if (!IS_MACOS || monitor) return;

  // AppleInterfaceStyle lives in the global preferences domain. Watching the
  // file avoids spawning a persistent process; cfprefsd updates it before the
  // distributed notification handlers can read the new value.
  const preferences = Gio.File.new_for_path(
    GLib.build_filenamev([
      GLib.get_home_dir(),
      "Library",
      "Preferences",
      ".GlobalPreferences.plist",
    ]),
  );

  try {
    monitor = preferences.monitor_file(Gio.FileMonitorFlags.NONE, null);
  } catch (error) {
    console.warn(`Unable to watch the macOS appearance: ${error}`);
    return;
  }

  monitor.connect("changed", () => {
    if (pending_read !== null) GLib.source_remove(pending_read);

    // Let cfprefsd finish writing before asking for the new value.
    pending_read = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
      pending_read = null;
      read_theme();
      return GLib.SOURCE_REMOVE;
    });
  });

  read_theme();
}

export function stop_system_appearance_watcher() {
  monitor?.cancel();
  monitor = null;

  if (pending_read !== null) {
    GLib.source_remove(pending_read);
    pending_read = null;
  }
}
