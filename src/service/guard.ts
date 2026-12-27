import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ConfigError } from "../config/index.js";

// macOS does not let a launchd job read the user's `Documents`, `Desktop`, `Downloads` or iCloud Drive (a privacy rule), and
// this program is usually cloned into one of them. Nothing the service installs or writes, and nothing the plist or the menu
// bar plugin points at, may resolve under them. This is the only file that names the folders: every other file asks
// `refuseBlockedPath` or `blockedFolder`.

/** Folder under the home, and what a message calls it. */
const BLOCKED_FOLDERS: readonly (readonly [string, string])[] = [
  ["Documents", "~/Documents"],
  ["Desktop", "~/Desktop"],
  ["Downloads", "~/Downloads"],
  ["Library/Mobile Documents", "~/Library/Mobile Documents (iCloud Drive)"],
];

/**
 * The path with every symlink resolved as far as the path exists (the rest as written), lower-cased: macOS volumes ignore
 * letter case, so `~/documents` is the same folder.
 */
export function canonicalPath(path: string): string {
  const rest: string[] = [];
  let existing = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(existing), ...rest).toLowerCase();
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return resolve(path).toLowerCase();
      rest.unshift(basename(existing));
      existing = parent;
    }
  }
}

function folderAround(given: string, home: string): string | null {
  for (const [folder, shown] of BLOCKED_FOLDERS) {
    const blocked = canonicalPath(join(home, folder));
    if (given === blocked || given.startsWith(`${blocked}${sep}`)) return shown;
  }
  return null;
}

/** What a message calls the blocked folder of `home` that `path` is or lies under; null when it is under none. */
export function blockedFolder(path: string, home: string): string | null {
  return folderAround(canonicalPath(path), home);
}

function refuseIfBlocked(label: string, path: string, given: string, home: string): void {
  const shown = folderAround(given, home);
  if (shown === null) return;
  throw new ConfigError(
    `${label} is ${path}, which lies under ${shown}: macOS does not let a background job read there. Put it elsewhere (config.json or the matching METER_* variable) and run this again; nothing was changed`,
  );
}

/** Throws a ConfigError (exit 2) when `path` is a blocked folder of `home` or lies under one. `label` names the thing for the message. */
export function refuseBlockedPath(label: string, path: string, home: string): void {
  refuseIfBlocked(label, path, canonicalPath(path), home);
}

/**
 * The same for a FILE the service writes or removes: the folder that holds it is resolved, the file's own name is not. A link in
 * the file's place is no reason to refuse here: install refuses it as a link (`refuseSymlink`, it would write through it) and
 * uninstall takes it away as a link, never following it.
 */
export function refuseBlockedFile(label: string, path: string, home: string): void {
  refuseIfBlocked(label, path, join(canonicalPath(dirname(path)), basename(path).toLowerCase()), home);
}

/**
 * Throws a ConfigError (exit 2) when `path` is a symbolic link: a file install writes there would be written THROUGH the link,
 * into whatever it points at (the usual way to develop a plugin is to link the repository's file into the plugin folder, and
 * the repository's tracked template would be overwritten with the rendered copy). A path that is not there is fine.
 */
export function refuseSymlink(label: string, path: string): void {
  let linked = false;
  try {
    linked = lstatSync(path).isSymbolicLink();
  } catch {
    return;
  }
  if (linked) {
    throw new ConfigError(
      `${label} ${path} is a symbolic link: install would write through it into the file it points at. Remove the link, or let meter make the file; nothing was changed`,
    );
  }
}
