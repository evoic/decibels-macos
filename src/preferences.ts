import Adw from "gi://Adw";
import GObject from "gi://GObject";

import {
  SUPPORTED_AUDIO_FORMATS,
  can_manage_default_application,
  get_default_application_status,
  reset_decibels_default_application,
  set_decibels_as_default_application,
} from "./defaults.js";
import type { DefaultApplicationStatus, HelperResult } from "./defaults.js";

const FORMAT_LIST = SUPPORTED_AUDIO_FORMATS.map((format) => format.label).join(
  ", ",
);

const SWITCH_SUBTITLE = _("Supported formats: ") + FORMAT_LIST;

export class APPreferencesWindow extends Adw.PreferencesWindow {
  static {
    GObject.registerClass(
      {
        GTypeName: "APPreferencesWindow",
      },
      this,
    );
  }

  private readonly default_application_switch: Adw.SwitchRow;
  private readonly default_application_status: Adw.ActionRow;
  private updating = false;
  private pending = false;

  constructor(params?: Partial<Adw.PreferencesWindow.ConstructorProps>) {
    super(params);

    this.set_title(_("Preferences"));
    this.set_search_enabled(false);
    this.set_default_size(520, 440);

    const page = new Adw.PreferencesPage();
    const group = new Adw.PreferencesGroup({
      title: _("Default Application"),
      description: _(
        "Choose which application opens your audio files. macOS asks you to confirm each change.",
      ),
    });

    this.default_application_switch = new Adw.SwitchRow({
      title: _("Use Decibels as the default audio player"),
      subtitle: SWITCH_SUBTITLE,
    });

    const available = can_manage_default_application();

    this.default_application_switch.set_sensitive(available);

    if (!available) {
      this.default_application_switch.set_subtitle(
        _("Available when Decibels runs from its application bundle."),
      );
    }

    this.default_application_switch.connect("notify::active", () => {
      if (this.updating || this.pending) return;

      this.apply_default_application(
        this.default_application_switch.get_active(),
      );
    });

    group.add(this.default_application_switch);

    this.default_application_status = new Adw.ActionRow({
      title: _("Status"),
      subtitle: available
        ? _("Not the default for every supported format")
        : _("Unavailable"),
    });

    this.default_application_status.set_activatable(false);
    group.add(this.default_application_status);

    const formats_row = new Adw.ActionRow({
      title: _("Supported Formats"),
      subtitle: FORMAT_LIST,
    });

    formats_row.set_activatable(false);
    group.add(formats_row);

    page.add(group);
    this.add(page);

    if (available) this.refresh_default_application();
  }

  private refresh_default_application() {
    try {
      const status = get_default_application_status();

      this.updating = true;
      this.default_application_switch.set_active(status.isDefaultForAll);
      this.updating = false;

      this.update_status_row(status);
    } catch (error) {
      console.warn(`Unable to read the default audio player: ${error}`);
    }
  }

  private update_status_row(status: DefaultApplicationStatus) {
    this.default_application_status.set_subtitle(
      status.isDefaultForAll
        ? _("Decibels opens every supported format")
        : _("Some formats still use another application"),
    );
  }

  private apply_default_application(enable: boolean) {
    if (this.pending) return;

    this.pending = true;
    this.default_application_switch.set_sensitive(false);
    this.default_application_switch.set_subtitle(
      _("Waiting for the macOS confirmation…"),
    );

    const on_finished = (result: HelperResult) => {
      this.pending = false;
      this.default_application_switch.set_sensitive(true);
      this.default_application_switch.set_subtitle(SWITCH_SUBTITLE);

      if (result.success) {
        this.add_toast(
          new Adw.Toast({
            title: enable
              ? _("Decibels now opens supported audio files")
              : _("The previous default audio player was restored"),
          }),
        );
      } else {
        console.error(`Unable to change the default audio player: ${result.message}`);

        this.add_toast(
          new Adw.Toast({
            title: _("Could not change the default audio player"),
          }),
        );

        this.updating = true;
        this.default_application_switch.set_active(!enable);
        this.updating = false;
      }

      this.refresh_default_application();
    };

    if (enable) {
      set_decibels_as_default_application(on_finished);
    } else {
      reset_decibels_default_application(on_finished);
    }
  }
}
