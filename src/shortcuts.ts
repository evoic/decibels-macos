import Adw from "gi://Adw";
import Gdk from "gi://Gdk?version=4.0";
import GObject from "gi://GObject";
import Gtk from "gi://Gtk?version=4.0";

type ShortcutItem = {
  title: string;
  accelerator?: string;
  action?: string;
};

type ShortcutSection = {
  title: string;
  items: ShortcutItem[];
};

const SHORTCUT_SECTIONS: ShortcutSection[] = [
  {
    title: C_("shortcut window", "General"),
    items: [
      { title: _("Show Shortcuts"), action: "app.shortcuts" },
      { title: _("New Window"), action: "app.new-window" },
      { title: _("Quit"), action: "app.quit" },
    ],
  },
  {
    title: C_("shortcut window", "Player"),
    items: [
      { title: _("Open File"), action: "win.open-file" },
      { title: _("Pause/Play"), accelerator: "space" },
      { title: _("Go Back 10 Seconds"), accelerator: "Left" },
      { title: _("Go Forward 10 Seconds"), accelerator: "Right" },
    ],
  },
  {
    title: C_("shortcut window", "Playback Rate"),
    items: [
      { title: _("Increase Playback Rate"), accelerator: "<Ctrl>plus plus" },
      { title: _("Decrease Playback Rate"), accelerator: "<Ctrl>minus minus" },
      { title: _("Reset Playback Rate"), accelerator: "<Ctrl>0 0" },
    ],
  },
];

function resolve_accelerator(item: ShortcutItem): string | null {
  if (item.accelerator) return item.accelerator;
  if (!item.action) return null;

  const application = Gtk.Application.get_default() as Gtk.Application | null;

  if (!application) return null;

  const [accelerator] = application.get_accels_for_action(item.action);

  return accelerator ?? null;
}

/**
 * Shortcut reference presented in a regular window.
 *
 * Adw.Application's built-in app.shortcuts dialog is a window-wide overlay;
 * on macOS it is drawn below the native window controls, so a tall dialog
 * overlaps the traffic lights. A separate NSWindow gets its own controls and
 * avoids the overlap.
 */
export class APShortcutsWindow extends Adw.Window {
  static {
    GObject.registerClass(
      {
        GTypeName: "APShortcutsWindow",
      },
      this,
    );
  }

  constructor(params?: Partial<Adw.Window.ConstructorProps>) {
    super(params);

    this.set_title(_("Keyboard Shortcuts"));
    this.set_default_size(560, 620);
    this.set_modal(true);

    const toolbar = new Adw.ToolbarView();
    toolbar.add_top_bar(new Adw.HeaderBar());

    const page = new Adw.PreferencesPage();

    for (const section of SHORTCUT_SECTIONS) {
      const group = new Adw.PreferencesGroup({ title: section.title });

      for (const item of section.items) {
        const row = new Adw.ActionRow({ title: item.title });
        const accelerator = resolve_accelerator(item);

        if (accelerator) {
          row.add_suffix(new Gtk.ShortcutLabel({ accelerator }));
        }

        group.add(row);
      }

      page.add(group);
    }

    toolbar.set_content(page);
    this.set_content(toolbar);

    const keys = new Gtk.EventControllerKey();

    keys.connect("key-pressed", (_controller, keyval) => {
      if (keyval !== Gdk.KEY_Escape) return Gdk.EVENT_PROPAGATE;

      this.close();
      return Gdk.EVENT_STOP;
    });
    this.add_controller(keys);
  }
}
