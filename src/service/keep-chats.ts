import { existsSync } from "node:fs";
import { dirname } from "node:path";
import {
  Refusal,
  readSettings,
  refuseUnsafe,
  type Settings,
  settingsPathOf,
  writeSetting,
} from "./claude-settings.js";

// How long Claude Code keeps chats: `cleanupPeriodDays` of its user settings. Meter keeps its figures either way, so the time
// matters only to a person who reopens old chats. `meter setup` may make it longer after a yes; nothing here makes it shorter,
// because Claude Code then deletes chats.

/** What Claude Code uses when no settings file names a time. */
export const DEFAULT_KEEP_DAYS = 30;

/** The longest time `setup` writes: ten years. */
export const MAX_KEEP_DAYS = 3650;

/** The settings an organization puts on a Mac; they win over the user's. */
export const MANAGED_SETTINGS = "/Library/Application Support/ClaudeCode/managed-settings.json";

export interface KeepChats {
  /** the user settings file; what `CLAUDE_CONFIG_DIR` holds when that is no absolute path */
  path: string;
  /** the time that counts; null: the value there is not one Claude Code takes */
  days: number | null;
  /** the user settings file names a value (a usable one or not) */
  set: boolean;
  /** the managed settings name the time, so the user's has no effect */
  managed: boolean;
  /** false: the user settings file is there and is not a JSON object */
  readable: boolean;
  /** why meter does not write the user settings file; null: it may */
  refusal: string | null;
}

const isDays = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

const daysOf = (value: unknown): number | null =>
  value === undefined ? DEFAULT_KEEP_DAYS : isDays(value) ? value : null;

function managedDays(path: string): number | null {
  try {
    const value = readSettings(path).parsed.cleanupPeriodDays;
    return isDays(value) ? value : null;
  } catch {
    return null;
  }
}

function writable(path: string): Settings {
  if (!existsSync(dirname(path))) {
    throw new Refusal(`${dirname(path)} is not there: Claude Code has not run as this user`);
  }
  const settings = readSettings(path);
  refuseUnsafe(settings, "cleanupPeriodDays");
  return settings;
}

/** The time as it stands; reads the two settings files and writes nothing. */
export function readKeepChats(
  env: Record<string, string | undefined>,
  managedPath: string = MANAGED_SETTINGS,
): KeepChats {
  const managed = managedDays(managedPath);
  let path: string;
  try {
    path = settingsPathOf(env);
  } catch (error) {
    // a CLAUDE_CONFIG_DIR that is no path: nobody can say which file counts
    return {
      path: env.CLAUDE_CONFIG_DIR ?? "",
      days: managed,
      set: false,
      managed: managed !== null,
      readable: false,
      refusal: (error as Error).message,
    };
  }
  let value: unknown;
  let readable = true;
  try {
    value = readSettings(path).parsed.cleanupPeriodDays;
  } catch {
    readable = false;
  }
  let refusal: string | null = null;
  try {
    writable(path);
  } catch (error) {
    refusal = (error as Error).message;
  }
  return {
    path,
    days: managed ?? daysOf(value),
    set: value !== undefined,
    managed: managed !== null,
    readable,
    refusal,
  };
}

/**
 * Writes a longer time into the user settings; throws a Refusal for a file meter does not write and for a time that is not
 * longer. The caller holds the instance lock.
 */
export function raiseKeepChats(
  env: Record<string, string | undefined>,
  days: number,
  options: { backup: boolean },
): void {
  const settings = writable(settingsPathOf(env));
  const now = daysOf(settings.parsed.cleanupPeriodDays);
  if (now !== null && days <= now) {
    throw new Refusal(`chats are kept for ${now} days already, and meter never shortens that`);
  }
  writeSetting(settings, "cleanupPeriodDays", days, options);
}

/** `meter uninstall`'s line: the time stays, whoever set it, with how to change it; null when the user settings name none. */
export function keptChatsLine(env: Record<string, string | undefined>, verb: string): string | null {
  // the user's own file alone: the managed one is not meter's to speak of here
  const { path, days, set } = readKeepChats(env, "");
  if (!set || days === null) return null;
  return `${verb} how long Claude Code keeps chats: ${days} days. To change it, edit cleanupPeriodDays in ${path}; a shorter time deletes older chats\n`;
}
