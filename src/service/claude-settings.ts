import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { ConfigError } from "../config/index.js";
import { namesTwice, setKey } from "./json-key.js";

// Claude Code's user settings file: where it is, whether meter may write it, and the one way it is written. Three of its keys
// are meter's to change, each after a yes: `statusLine` (`statusline.ts`), `cleanupPeriodDays` (`keep-chats.ts`) and, of
// `hooks`, meter's own elements (`hooks.ts`).

/** Why the settings file is not written: the caller prints it with the line to add by hand. */
export class Refusal extends Error {}

export type Json = { [key: string]: unknown };

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Claude Code's user settings: `$CLAUDE_CONFIG_DIR/settings.json` when that is set, else `~/.claude/settings.json`. */
export function settingsPathOf(env: Record<string, string | undefined>): string {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() ?? "";
  if (configDir !== "") {
    if (!isAbsolute(configDir)) {
      throw new ConfigError(`CLAUDE_CONFIG_DIR "${configDir}" is not an absolute path; nothing was changed`);
    }
    return join(configDir, "settings.json");
  }
  const home = env.HOME?.trim() ?? "";
  if (!isAbsolute(home)) throw new ConfigError("HOME is not an absolute path; nothing was changed");
  return join(home, ".claude", "settings.json");
}

/** The keys meter writes. */
export type SettingKey = "statusLine" | "cleanupPeriodDays" | "hooks";

/**
 * Throws a Refusal when meter may not write `key` into the file: it is a link, its folder (resolved) or a parent of it holds
 * `.git`, its text would not be the same bytes when written again, or it names the key twice.
 */
export function refuseUnsafe({ path, raw, exact }: Settings, key: SettingKey): void {
  let linked = false;
  try {
    linked = lstatSync(path).isSymbolicLink();
  } catch {
    // not there: fine
  }
  if (linked) {
    throw new Refusal(
      `${path} is a symbolic link: meter does not write through it into the file it points at (perhaps a repository shared with another machine)`,
    );
  }
  let dir = realpathSync(dirname(path));
  for (;;) {
    if (existsSync(join(dir, ".git"))) {
      throw new Refusal(`${path} lies in the git work tree ${dir}: meter does not change a tracked file`);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (!exact) {
    throw new Refusal(`${path} holds bytes that are not UTF-8 text, and meter would change them`);
  }
  if (raw !== null && namesTwice(raw, key)) throw new Refusal(`${path} names "${key}" twice`);
}

export interface Settings {
  path: string;
  /** null: there is no file */
  raw: string | null;
  /** the text of `raw` encodes to the bytes of the file */
  exact: boolean;
  parsed: Json;
  mode: number;
}

export function readSettings(path: string): Settings {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { path, raw: null, exact: true, parsed: {}, mode: 0o600 };
    throw new Refusal(`cannot read ${path}: ${(error as Error).message}`);
  }
  const raw = bytes.toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Refusal(`${path} is not valid JSON`);
  }
  if (!isObject(parsed)) throw new Refusal(`${path} is not a JSON object`);
  const exact = Buffer.from(raw, "utf8").equals(bytes);
  return { path, raw, exact, parsed, mode: statSync(path).mode & 0o7777 };
}

/** The copy of the file as it was before a write, beside it. */
export const backupOf = (path: string): string => `${path}.meter-backup`;

/** Sets one key (undefined removes it) and leaves every other byte of the file as it was; written as `writeText` does. */
export function writeSetting(
  settings: Settings,
  key: SettingKey,
  value: unknown,
  options: { backup: boolean } = { backup: true },
): void {
  const { path, raw } = settings;
  let next: string;
  try {
    next = raw === null ? `${setKey("{}", key, value)}\n` : setKey(raw, key, value);
  } catch (error) {
    throw new Refusal(`${path}: ${(error as Error).message}`);
  }
  writeText(settings, next, options);
}

/**
 * Puts `next` in the file's place: a copy first, then temp + rename, the mode kept. `backup: false` keeps the copy an earlier
 * write made, which is the file before that write.
 */
export function writeText(settings: Settings, next: string, options: { backup: boolean }): void {
  const { path, mode, raw } = settings;
  if (raw !== null && options.backup) {
    copyFileSync(path, backupOf(path));
    chmodSync(backupOf(path), mode);
  }
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, next, { mode });
    chmodSync(temp, mode); // the umask may have taken a bit away
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
