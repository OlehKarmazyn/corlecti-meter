import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ConfigError } from "../config/index.js";
import { programVersion } from "./version.js";

// The installed copy of the program: the files of `dist/` plus one `package.json`. Install writes these names and uninstall
// removes these names, never anything else in the folder. A marker file, written FIRST, says the folder is install's own: an
// appDir that already holds something and has no marker is somebody's folder, and neither command touches it. Written first,
// it is there even when an install dies half-way, so the rerun and uninstall still own what was copied.

/** The marker: JSON `{"files": [...]}`, the names install is about to write. */
export const APP_MARKER = ".corlecti-meter-install";

/** The file Finder writes into a folder the owner looked at: not "something in the folder" for the foreign check, and removed with the folder. */
export const FINDER_FILE = ".DS_Store";

/**
 * `package.json` of the copy: `dist/` is ES modules and the repository's package.json, which says so, is not under it. It also
 * holds the version, which `meter --version` of the copy reads there.
 */
const appPackageJson = (): string => `${JSON.stringify({ type: "module", version: programVersion() })}\n`;

/** Every regular file below `root`, relative with `/`, sorted; symlinks and other kinds are not part of a build. */
export function listFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), name);
      else if (entry.isFile()) found.push(name);
    }
  };
  try {
    if (!statSync(root).isDirectory()) throw new Error("not a directory");
    walk(root, "");
  } catch {
    throw new ConfigError(`no build at ${root}: run \`npm run build\` first; nothing was changed`);
  }
  return found.sort();
}

/** The names the install marker lists; null when there is no marker or it is not what install writes. */
export function readMarker(appDir: string): string[] | null {
  try {
    const marker = JSON.parse(readFileSync(join(appDir, APP_MARKER), "utf8")) as { files?: unknown };
    const files = marker.files;
    return Array.isArray(files) && files.every((file) => typeof file === "string")
      ? (files as string[])
      : null;
  } catch {
    return null;
  }
}

/** Whether `appDir` holds something that no install marker vouches for: somebody's folder. A folder that is not there, is empty or holds only Finder's file is not. */
export function isForeignApp(appDir: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(appDir);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  return entries.some((entry) => entry !== FINDER_FILE) && readMarker(appDir) === null;
}

/** Throws a ConfigError (exit 2) for a foreign `appDir`: install would overwrite files of the owner's and uninstall would delete them. */
export function refuseForeignApp(appDir: string): void {
  if (isForeignApp(appDir)) {
    throw new ConfigError(
      `appDir ${appDir} is not empty and was not made by meter install (it has no ${APP_MARKER}): install would overwrite files of yours and uninstall would delete them. Empty it, or set another appDir in config.json; nothing was changed`,
    );
  }
}

/** A name below the app folder. The marker is a file on disk, so what it says is checked before anything is removed by it. */
export const staysInside = (name: string): boolean =>
  name !== "" && name !== APP_MARKER && !name.startsWith("/") && !name.split("/").includes("..");

/**
 * Writes, first, the marker that lists what is about to be written, then copies the build to `appDir` (overwriting) and writes
 * the `package.json`. A file of the version before that this build does not have goes last; until it is gone the marker names
 * it, so an install that dies half-way loses track of nothing.
 */
export function copyApp(distDir: string, appDir: string, files: string[]): void {
  const old = (readMarker(appDir) ?? []).filter((file) => !files.includes(file) && staysInside(file));
  const mark = (names: string[]): void =>
    writeFileSync(join(appDir, APP_MARKER), `${JSON.stringify({ files: names })}\n`);
  mkdirSync(appDir, { recursive: true });
  mark([...files, ...old]);
  for (const file of files) {
    if (file === "package.json") continue;
    mkdirSync(dirname(join(appDir, file)), { recursive: true });
    copyFileSync(join(distDir, file), join(appDir, file));
  }
  writeFileSync(join(appDir, "package.json"), appPackageJson());
  if (old.length === 0) return;
  removeApp(appDir, old);
  mark(files);
}

export interface RemovedApp {
  removed: number;
  /** files in `appDir` that the plan does not name: they stay, and so does the folder that holds them */
  kept: string[];
}

/**
 * Removes the named files, then every folder of them that is empty (deepest first) and `appDir` itself when it is. A folder
 * that holds nothing but Finder's `.DS_Store` counts as empty: the file goes with it.
 */
export function removeApp(appDir: string, files: string[]): RemovedApp {
  let removed = 0;
  for (const file of files) {
    try {
      rmSync(join(appDir, file));
      removed++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const dirs = new Set<string>();
  for (const file of files) {
    for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) dirs.add(dir);
  }
  const deepestFirst = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length);
  for (const dir of [...deepestFirst, "."]) removeFolderIfEmpty(join(appDir, dir));
  return { removed, kept: leftovers(appDir) };
}

function removeFolderIfEmpty(dir: string): void {
  try {
    const entries = readdirSync(dir);
    // unlink takes a link away without following it, and refuses a folder of that name
    if (entries.length === 1 && entries[0] === FINDER_FILE) unlinkSync(join(dir, FINDER_FILE));
    rmdirSync(dir);
  } catch {
    // not empty, or not there: either way it stays
  }
}

function leftovers(appDir: string): string[] {
  try {
    return listFiles(appDir);
  } catch {
    return [];
  }
}
