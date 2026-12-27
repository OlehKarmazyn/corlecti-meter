import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import type { MenuBar } from "./menubar.js";
import { ConfigError, parseMenuBar, type StatusLinePrevious } from "./schema.js";

// The four config writers: `changeTargetProjects` (`meter projects`) changes the `projects` value of ONE target,
// `changeMenuBar` (`meter menubar`) replaces the `menuBar` value, `changeStatusLinePrevious` (`meter statusline`)
// sets or removes `limits.statusLine.previous` and `changeConfigFile` (`meter config set`, `meter map init --write`,
// `meter projects --group|--ungroup`) applies one edit its caller validated; nothing else writes config.json. All keep every
// other key, its value and the order of the keys (the file is re-formatted as 2-space JSON), and the shape of `publish` (an
// object stays an object, an array an array). The file is replaced atomically (a temp file next to it, then a rename), so a
// reader never sees half a file; when the path is a symlink the file it points to is the one replaced (the link stays),
// and the file keeps its mode (a config made private stays private). Before a replace that really happens the current file is
// copied to `<real path>.bak` (same mode, one generation). A file that is not a JSON object is refused by all; a target the
// file does not name is refused by `changeTargetProjects`, which never creates a config; the other two create a missing
// file (no backup then).

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Projects = "all" | string[];

/** One generation of the file as it was before a write: `<path>.bak`, the mode of the original. */
function backUp(path: string): void {
  const copy = `${path}.bak`;
  copyFileSync(path, copy);
  chmodSync(copy, statSync(path).mode & 0o7777);
}

/**
 * Reads the file, hands the target's CURRENT `projects` (as the file says it, `"all"` when the key is absent) to `change`,
 * and writes what `change` returns; null leaves the file untouched. `change` may throw (nothing is written). The caller holds
 * the instance lock around the call, so the read, the decision and the rename are one step: a list decided from a copy read
 * earlier would overwrite another writer's change. Returns what was written, or null.
 */
export function changeTargetProjects(
  configPath: string,
  target: string,
  change: (current: Projects) => Projects | null,
): Projects | null {
  let path: string;
  let raw: string;
  try {
    path = realpathSync(configPath);
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new ConfigError(`config: cannot read ${configPath}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`config: ${path} is not valid JSON`);
  }
  if (!isObject(parsed)) throw new ConfigError(`config: ${path} is not a JSON object`);
  const { publish } = parsed;
  const holder = Array.isArray(publish)
    ? publish.find((item) => isObject(item) && item.name === target)
    : isObject(publish) && target === "default"
      ? publish
      : undefined;
  if (!isObject(holder)) {
    throw new ConfigError(`config: ${path} has no publish target "${target}"; add it to config.json first`);
  }
  const current = holder.projects ?? "all";
  if (current !== "all" && !(Array.isArray(current) && current.every((name) => typeof name === "string"))) {
    throw new ConfigError(`config: ${path}: projects of "${target}" must be "all" or a list of names`);
  }
  const next = change(current as Projects);
  if (next === null) return null;
  holder.projects = next;
  backUp(path);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(parsed, null, 2)}\n`);
    // the temp file starts with the umask's mode, the config may have been made stricter (or looser) on purpose
    chmodSync(temp, statSync(path).mode & 0o7777);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return next;
}

/**
 * The writer of `meter menubar`: replaces the `menuBar` value of the config and nothing else (other keys, their
 * values and their order stay; a new `menuBar` is appended). Same discipline as above: atomic temp + rename, a symlink is
 * followed, the file keeps its mode, a file that is not a JSON object is refused. Unlike above a MISSING file is created
 * (parent folders too) holding only `menuBar`, mode 0600, because the menu must work for an owner who never wrote a config.
 * `change` gets the resolved current value (defaults filled in) and returns the next one; it may throw (nothing is written).
 * The caller holds the instance lock. A change that leaves the resolved value as it is writes nothing. Returns the value.
 */
export function changeMenuBar(configPath: string, change: (current: MenuBar) => MenuBar): MenuBar {
  let path = configPath;
  let parsed: { [key: string]: unknown } = {};
  let mode = 0o600;
  let raw: string | null = null;
  try {
    path = realpathSync(configPath);
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // only "there is no file" starts a new one; a dangling link or any other failure is refused
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT" && lstatOrNull(configPath) === null;
    if (!missing) throw new ConfigError(`config: cannot read ${configPath}: ${(error as Error).message}`);
  }
  if (raw !== null) {
    try {
      const value: unknown = JSON.parse(raw);
      if (!isObject(value)) throw new ConfigError(`config: ${path} is not a JSON object`);
      parsed = value;
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigError(`config: ${path} is not valid JSON`);
    }
    mode = statSync(path).mode & 0o7777;
  }
  const next = change(parseMenuBar(parsed.menuBar));
  if (raw !== null && JSON.stringify(next) === JSON.stringify(parseMenuBar(parsed.menuBar))) return next;
  parsed.menuBar = next;
  if (raw !== null) backUp(path);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    if (raw === null) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(parsed, null, 2)}\n`);
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return next;
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Sets one target's `projects` to `projects`, whatever it was. */
export function writeTargetProjects(path: string, target: string, projects: Projects): void {
  changeTargetProjects(path, target, () => projects);
}

/**
 * The writer of `meter statusline install|uninstall`: sets `limits.statusLine.previous` to the status line install
 * wrapped (verbatim), or with null removes it (then `limits.statusLine`, then `limits` when nothing else is left in them).
 * Every other key, its value and its order stay. The discipline of `changeMenuBar`: atomic temp + rename, a symlink is
 * followed, the mode is kept, `.bak` before a replace, a missing file is created (0600) only to set a value, a file that is
 * not a JSON object or a `limits` that is not one is refused, a change that changes nothing writes nothing. The caller holds
 * the instance lock.
 */
export function changeStatusLinePrevious(configPath: string, previous: StatusLinePrevious | null): void {
  let path = configPath;
  let parsed: { [key: string]: unknown } = {};
  let mode = 0o600;
  let raw: string | null = null;
  try {
    path = realpathSync(configPath);
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT" && lstatOrNull(configPath) === null;
    if (!missing) throw new ConfigError(`config: cannot read ${configPath}: ${(error as Error).message}`);
  }
  if (raw !== null) {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new ConfigError(`config: ${path} is not valid JSON`);
    }
    if (!isObject(value)) throw new ConfigError(`config: ${path} is not a JSON object`);
    parsed = value;
    mode = statSync(path).mode & 0o7777;
  }
  if (parsed.limits !== undefined && !isObject(parsed.limits)) {
    throw new ConfigError(`config: ${path}: limits is not an object; nothing was changed`);
  }
  const limits: { [key: string]: unknown } = isObject(parsed.limits) ? parsed.limits : {};
  if (limits.statusLine !== undefined && !isObject(limits.statusLine)) {
    throw new ConfigError(`config: ${path}: limits.statusLine is not an object; nothing was changed`);
  }
  const statusLine: { [key: string]: unknown } = isObject(limits.statusLine) ? limits.statusLine : {};
  if (JSON.stringify(statusLine.previous ?? null) === JSON.stringify(previous)) return;
  if (previous === null) {
    delete statusLine.previous;
    if (Object.keys(statusLine).length === 0) delete limits.statusLine;
    if (Object.keys(limits).length === 0) delete parsed.limits;
  } else {
    statusLine.previous = previous;
    limits.statusLine = statusLine;
    parsed.limits = limits;
  }
  if (raw !== null) backUp(path);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    if (raw === null) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(parsed, null, 2)}\n`);
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * The writer of `meter config set`, `meter map init --write` and `meter projects --group|--ungroup`: hands the parsed file (an empty object when there is
 * none) to `edit`, which changes it in place and returns whether it changed anything; `edit` validates the result itself and
 * may throw (nothing is written). Every key `edit` does not touch keeps its value and its order. The discipline of
 * `changeMenuBar`: atomic temp + rename, a symlink is followed, the mode is kept, `.bak` before a replace, a missing file is
 * created (0600, parent folders too) only when `edit` changed something, a file that is not a JSON object is refused, a
 * change that changes nothing writes nothing. The caller holds the instance lock. Returns whether the file was written.
 */
export function changeConfigFile(
  configPath: string,
  edit: (file: { [key: string]: unknown }) => boolean,
): boolean {
  let path = configPath;
  let parsed: { [key: string]: unknown } = {};
  let mode = 0o600;
  let raw: string | null = null;
  try {
    path = realpathSync(configPath);
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT" && lstatOrNull(configPath) === null;
    if (!missing) throw new ConfigError(`config: cannot read ${configPath}: ${(error as Error).message}`);
  }
  if (raw !== null) {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new ConfigError(`config: ${path} is not valid JSON`);
    }
    if (!isObject(value)) throw new ConfigError(`config: ${path} is not a JSON object`);
    parsed = value;
    mode = statSync(path).mode & 0o7777;
  }
  if (!edit(parsed)) return false;
  if (raw !== null) backUp(path);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    if (raw === null) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(parsed, null, 2)}\n`);
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return true;
}
