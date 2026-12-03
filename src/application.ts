import Adw from "gi://Adw";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import GObject from "gi://GObject";
import Gtk from "gi://Gtk?version=4.0";

import { MPRIS } from "./mpris.js";
import { Window } from "./window.js";
import { APMediaStream } from "./stream.js";
import { IS_MACOS } from "./defaults.js";
import { APPreferencesWindow } from "./preferences.js";
import { APShortcutsWindow } from "./shortcuts.js";
import {
  stop_system_appearance_watcher,
  watch_system_appearance,
} from "./theme.js";

export class Application extends Adw.Application {
  static {
    GObject.registerClass(this);
  }

  mpris: MPRIS;

  constructor() {
    super({
      application_id: pkg.name,
      resource_base_path: "/org/gnome/Decibels",
      flags: Gio.ApplicationFlags.HANDLES_OPEN,
    });

    this.mpris = new MPRIS();

    this.connect("shutdown", () => stop_system_appearance_watcher());

    GLib.set_application_name(_("Audio Player"));
    GLib.setenv("PULSE_PROP_application.icon_name", pkg.name, true);
    Gtk.Window.set_default_icon_name(pkg.name);

    this.connect(
      "notify::active-window",
      this.active_window_changed_cb.bind(this),
    );

    this.add_action_entries([
      {
        name: "new-window",
        activate: () => {
          this.present_new_window();
        },
      },
      {
        name: "about",
        activate: () => {
          this.show_about_dialog_cb();
        },
      },
      {
        name: "preferences",
        activate: () => {
          const window = new APPreferencesWindow({ application: this });
          window.present();
        },
      },
    ]);

    this.set_accels_for_action("app.new-window", ["<Control>n"]);
    this.set_accels_for_action("app.quit", ["<Control>q"]);
    this.set_accels_for_action("app.preferences", ["<Control>comma"]);
    this.set_accels_for_action("app.shortcuts", ["<Control>question"]);
    this.set_accels_for_action("win.open-file", ["<Control>o"]);

    if (IS_MACOS) {
      // GTK's native macOS menu bar exposes app.about, app.preferences and
      // app.quit; the accelerators below are also shown in that menu.
      this.set_accels_for_action("app.new-window", [
        "<Meta>n",
        "<Control>n",
      ]);
      this.set_accels_for_action("app.quit", ["<Meta>q", "<Control>q"]);
      this.set_accels_for_action("app.preferences", [
        "<Meta>comma",
        "<Control>comma",
      ]);
      this.set_accels_for_action("app.shortcuts", [
        "<Meta>question",
        "<Control>question",
      ]);
      this.set_accels_for_action("win.open-file", ["<Meta>o", "<Control>o"]);
    }
  }

  private quitting = false;

  /**
   * Quit only after every playing window has faded its audio out. Cmd+Q, the
   * macOS application menu and the Dock's Quit item all activate app.quit.
   */
  private quit_gracefully() {
    if (this.quitting) return;

    const playing = this.get_windows()
      .filter((window): window is Window => window instanceof Window)
      .filter((window) => window.stream?.prepared && window.stream?.playing);

    if (playing.length === 0) {
      this.quit();
      return;
    }

    this.quitting = true;
    let pending = playing.length;

    for (const window of playing) {
      window.stream.fade_out_and_stop(() => {
        pending -= 1;
        if (pending === 0) this.quit();
      });
    }
  }

  private configure_about(about: Adw.AboutDialog | Adw.AboutWindow) {
    about.set_version(pkg.version);
    about.set_developers([
      "Angelo Verlain https://vixalien.com",
      "David Keller https://gitlab.com/BlobCodes",
    ]);
    about.set_artists(["kramo https://kramo.page"]);
    about.set_designers(["Allan Day"]);
    /* Translators: Replace "translator-credits" with your names, one name per line */
    about.set_translator_credits(_("translator-credits"));
  }

  private show_about_dialog_cb() {
    const appdata = `/org/gnome/Decibels/${pkg.name}.metainfo.xml`;
    // The appdata release entries use major.minor (for example 49.6), while
    // the project version may contain a patch level (49.6.1).
    const release_version = pkg.version
      .split("-")[0]
      .split(".")
      .slice(0, 2)
      .join(".");

    if (IS_MACOS) {
      // Adw.AboutDialog is a window-wide overlay on macOS, like the built-in
      // shortcuts dialog; a regular window keeps the native traffic lights
      // clear of the dialog surface.
      const about_window = Adw.AboutWindow.new_from_appdata(
        appdata,
        release_version,
      );
      this.configure_about(about_window);
      about_window.set_transient_for(this.get_active_window());
      about_window.set_modal(true);
      about_window.present();
      return;
    }

    const about_dialog = Adw.AboutDialog.new_from_appdata(
      appdata,
      release_version,
    );
    this.configure_about(about_dialog);
    about_dialog.present(this.get_active_window());
  }

  private present_new_window() {
    const window = new Window({ application: this });
    if (pkg.name.endsWith("Devel")) window.add_css_class("devel");
    window.present();

    return window;
  }

  private new_stream_listener: [APMediaStream, number] | null = null;

  private cleanup_stream_listener() {
    if (!this.new_stream_listener) return;

    const [stream, listener_id] = this.new_stream_listener;
    stream.disconnect(listener_id);
    this.new_stream_listener = null;
  }

  private switch_mpris_stream(stream: APMediaStream) {
    this.mpris.switch_stream(stream);
    if (!this.mpris.started) this.mpris.start();
    this.cleanup_stream_listener();
  }

  private active_window_changed_cb() {
    const window = this.active_window;

    if (!(window instanceof Window) || !window.stream) return;

    const stream = window.stream;

    if (stream.media_info) {
      this.switch_mpris_stream(stream);
    } else {
      // this stream has not yet loaded a track. switch to it as soon as it
      // loads a track to avoid showing "Unknown File" as playing
      this.new_stream_listener = [
        stream,
        stream.connect("notify::media-info", () => {
          this.switch_mpris_stream(stream);
        }),
      ];
    }
  }

  vfunc_startup(): void {
    super.vfunc_startup();

    // GtkApplication installs its own app.quit action during startup. Replace
    // it so Cmd+Q, the macOS application menu and the Dock's Quit item all run
    // the audio fade-out before quitting.
    if (this.has_action("quit")) this.remove_action("quit");

    this.add_action_entries([
      {
        name: "quit",
        activate: () => {
          this.quit_gracefully();
        },
      },
    ]);

    watch_system_appearance();

    if (!IS_MACOS) return;

    // Adw.Application creates app.shortcuts from shortcuts-dialog.ui. That
    // dialog is a window-wide overlay on macOS and its tall sheet covers the
    // native traffic lights, so replace it with a regular shortcuts window.
    if (this.has_action("shortcuts")) this.remove_action("shortcuts");

    this.add_action_entries([
      {
        name: "shortcuts",
        activate: () => {
          const parent = this.get_active_window();
          const window = new APShortcutsWindow({ application: this });

          if (parent && parent !== window) window.set_transient_for(parent);

          window.present();
        },
      },
    ]);
  }

  vfunc_activate(): void {
    this.present_new_window();
  }

  vfunc_open(files: Gio.File[], _hint: string): void {
    const is_single_file = files.length === 1,
      window = this.get_active_window() as Window;

    if (is_single_file && window && !window.stream?.media_info) {
      // we are opening a single file, and the current window has no file open,
      // so open the file in the window
      void window.load_file(files[0]);
      return;
    }

    for (const file of files) {
      const window = this.present_new_window();
      // only autoplay when only one file is opened
      void window.load_file(file, is_single_file);
    }
  }
}
