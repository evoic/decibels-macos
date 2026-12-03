import Adw from "gi://Adw";
import GObject from "gi://GObject";

import { IS_MACOS } from "./defaults.js";

export class APEmptyState extends Adw.Bin {
  static {
    GObject.registerClass(
      {
        GTypeName: "APEmptyState",
        Template: "resource:///org/gnome/Decibels/empty.ui",
        InternalChildren: ["statusPage"],
      },
      this,
    );
  }

  declare private readonly _statusPage: Adw.StatusPage;

  constructor(params?: Partial<Adw.Bin.ConstructorProps>) {
    super(params);
    // macOS has no icon theme containing the symbolic application icon, and
    // the full-colour application icon is what users see for the app in
    // Finder. Keep the symbolic variant on platforms where it is installed.
    this._statusPage.icon_name = IS_MACOS ? pkg.name : `${pkg.name}-symbolic`;
  }
}
