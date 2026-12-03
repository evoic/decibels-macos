import Gio from "gi://Gio";
import GLib from "gi://GLib";

/**
 * Audio formats that Decibels can open and that the application bundle
 * declares in its CFBundleDocumentTypes.
 *
 * macOS associates the default opener with a document's Uniform Type
 * Identifier, so the bundled helper resolves each extension to its UTI before
 * it changes the LaunchServices handler.
 */
export const SUPPORTED_AUDIO_FORMATS = [
  { extension: "mp3", label: "MP3" },
  { extension: "m4a", label: "M4A" },
  { extension: "m4b", label: "M4B" },
  { extension: "aac", label: "AAC" },
  { extension: "flac", label: "FLAC" },
  { extension: "ogg", label: "OGG" },
  { extension: "opus", label: "Opus" },
  { extension: "wav", label: "WAV" },
  { extension: "aiff", label: "AIFF" },
  { extension: "aif", label: "AIFF" },
  { extension: "ape", label: "APE" },
  { extension: "wv", label: "WavPack" },
  { extension: "mp2", label: "MP2" },
] as const;

export type DefaultApplicationStatus = {
  isDefaultForAll: boolean;
  defaultCount: number;
  totalCount: number;
};

export type HelperResult = {
  success: boolean;
  message: string;
  stdout: string;
};

type HandlerEntry = {
  extension: string;
  contentType: string;
  handler: string | null;
};

// SystemVersion.plist is present on every macOS installation and absent on
// other platforms; GLib does not expose a reliable platform identifier here.
export const IS_MACOS = GLib.file_test(
  "/System/Library/CoreServices/SystemVersion.plist",
  GLib.FileTest.EXISTS,
);

const CONFIG_DIRECTORY = GLib.build_filenamev([
  GLib.get_user_config_dir(),
  "decibels",
]);
const CONFIG_FILE = GLib.build_filenamev([
  CONFIG_DIRECTORY,
  "default-application.ini",
]);

export function macos_helper_path(): string | null {
  const bundle = GLib.getenv("DECIBELS_MACOS_BUNDLE");

  if (!bundle) return null;

  const path = GLib.build_filenamev([bundle, "MacOS", "decibels-defaults"]);

  return GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE) ? path : null;
}

/**
 * True when the app runs from the macOS bundle that ships the LaunchServices
 * helper. Running the sources directly keeps the feature hidden instead of
 * failing with a missing-helper error.
 */
export function can_manage_default_application() {
  return IS_MACOS && macos_helper_path() !== null;
}

function run_helper(args: string[]): {
  status: number;
  stdout: string;
  stderr: string;
} {
  const helper = macos_helper_path();

  if (!helper) throw new Error("The Decibels LaunchServices helper is missing.");

  const subprocess = Gio.Subprocess.new(
    [helper, ...args],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
  );
  const [, stdout, stderr] = subprocess.communicate_utf8(null, null);

  return {
    status: subprocess.get_exit_status(),
    stdout: stdout ?? "",
    stderr: stderr ?? "",
  };
}

/**
 * Run the helper without blocking the main loop. The helper waits for the
 * macOS confirmation panel, which can stay open until the user answers it.
 */
function run_helper_async(
  args: string[],
  on_finished: (result: HelperResult) => void,
) {
  const helper = macos_helper_path();

  if (!helper) {
    on_finished({
      success: false,
      message: "The Decibels LaunchServices helper is missing.",
      stdout: "",
    });
    return;
  }

  const subprocess = Gio.Subprocess.new(
    [helper, ...args],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
  );

  subprocess.communicate_utf8_async(null, null, (source, result) => {
    const process = source as Gio.Subprocess;

    try {
      const [, stdout, stderr] = process.communicate_utf8_finish(result as Gio.AsyncResult);
      const status = process.get_exit_status();

      on_finished({
        success: status === 0,
        message:
          status === 0
            ? ""
            : stderr.trim() || "macOS did not confirm the change.",
        stdout: stdout ?? "",
      });
    } catch (error) {
      on_finished({ success: false, message: String(error), stdout: "" });
    }
  });
}

function run_commands_async(
  commands: string[][],
  on_finished: (result: HelperResult) => void,
) {
  let index = 0;

  const next = () => {
    if (index >= commands.length) {
      on_finished({ success: true, message: "", stdout: "" });
      return;
    }

    const command = commands[index++];

    run_helper_async(command, (result) => {
      if (result.success) {
        next();
      } else {
        on_finished(result);
      }
    });
  };

  next();
}

function parse_handler_entries(output: string): HandlerEntry[] {
  return output
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const [extension = "", contentType = "-", handler = "-"] = line.split("\t");

      return {
        extension,
        contentType,
        handler: handler === "-" ? null : handler,
      };
    });
}

function list_handler_entries(): HandlerEntry[] {
  const result = run_helper([
    "list",
    ...SUPPORTED_AUDIO_FORMATS.map((format) => format.extension),
  ]);

  if (result.status !== 0 && result.stdout.length === 0) {
    throw new Error(result.stderr.trim() || "Unable to read the current handler.");
  }

  return parse_handler_entries(result.stdout);
}

export function get_default_application_status(): DefaultApplicationStatus {
  const entries = list_handler_entries().filter(
    (entry) => entry.contentType !== "-",
  );
  const defaultCount = entries.filter(
    (entry) => entry.handler === pkg.name,
  ).length;

  return {
    isDefaultForAll: entries.length > 0 && defaultCount === entries.length,
    defaultCount,
    totalCount: entries.length,
  };
}

function save_previous_handlers(entries: HandlerEntry[]) {
  const key_file = new GLib.KeyFile();

  for (const entry of entries) {
    if (entry.handler && entry.handler !== pkg.name) {
      key_file.set_string("handlers", entry.extension, entry.handler);
    }
  }

  GLib.mkdir_with_parents(CONFIG_DIRECTORY, 0o755);
  key_file.save_to_file(CONFIG_FILE);
}

function load_previous_handlers(): Map<string, string> {
  const handlers = new Map<string, string>();

  if (!GLib.file_test(CONFIG_FILE, GLib.FileTest.EXISTS)) return handlers;

  try {
    const key_file = new GLib.KeyFile();
    key_file.load_from_file(CONFIG_FILE, GLib.KeyFileFlags.NONE);

    const [keys] = key_file.get_keys("handlers");

    for (const extension of keys) {
      handlers.set(extension, key_file.get_string("handlers", extension));
    }
  } catch (error) {
    // A missing "handlers" group simply means there was nothing to remember.
    console.debug(`No previous default handlers: ${error}`);
  }

  return handlers;
}

function remove_previous_handlers() {
  const file = Gio.File.new_for_path(CONFIG_FILE);

  if (file.query_exists(null)) file.delete(null);
}

export function set_decibels_as_default_application(
  on_finished: (result: HelperResult) => void,
) {
  try {
    save_previous_handlers(list_handler_entries());
  } catch (error) {
    on_finished({ success: false, message: String(error), stdout: "" });
    return;
  }

  run_helper_async(
    [
      "set",
      pkg.name,
      ...SUPPORTED_AUDIO_FORMATS.map((format) => format.extension),
    ],
    on_finished,
  );
}

export function reset_decibels_default_application(
  on_finished: (result: HelperResult) => void,
) {
  let previous: Map<string, string>;

  try {
    previous = load_previous_handlers();
  } catch (error) {
    on_finished({ success: false, message: String(error), stdout: "" });
    return;
  }

  const reset_extensions: string[] = [];
  const restore_extensions = new Map<string, string[]>();

  for (const format of SUPPORTED_AUDIO_FORMATS) {
    const previous_handler = previous.get(format.extension);

    if (!previous_handler) {
      reset_extensions.push(format.extension);
      continue;
    }

    const extensions = restore_extensions.get(previous_handler) ?? [];
    extensions.push(format.extension);
    restore_extensions.set(previous_handler, extensions);
  }

  const commands: string[][] = [];

  for (const [handler, extensions] of restore_extensions) {
    commands.push(["set", handler, ...extensions]);
  }

  if (reset_extensions.length > 0) {
    commands.push(["reset", pkg.name, ...reset_extensions]);
  }

  if (commands.length === 0) {
    on_finished({ success: true, message: "", stdout: "" });
    return;
  }

  run_commands_async(commands, (result) => {
    if (result.success) remove_previous_handlers();
    on_finished(result);
  });
}
