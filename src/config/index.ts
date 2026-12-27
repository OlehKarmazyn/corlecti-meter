import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { readLeniently } from "./lenient.js";
import { applyFile, type Config, ConfigError, defaultConfig, resolvePath } from "./schema.js";

export type { MenuBar } from "./menubar.js";
export {
  type Config,
  ConfigError,
  type PublishTarget,
  parseMenuBar,
  type Remote,
  sameBoardId,
  type TableSwitches,
} from "./schema.js";

export interface LoadOptions {
  /** config file path; default ~/.config/corlecti-meter/config.json */
  path?: string;
  env?: Record<string, string | undefined>;
  /** values given by command-line flags; they beat env, config and defaults */
  flags?: { db?: string };
  /** go on without the keys this program does not know (`readLeniently`) instead of refusing them */
  lenient?: boolean;
}

const ENV_PATHS = [
  ["METER_DB", "dbPath"],
  ["METER_STATUS", "statusPath"],
  ["METER_APP_DIR", "appDir"],
  ["METER_LOCK_DIR", "lockDir"],
] as const;

/** Where the config file is: the explicit path, else `~/.config/corlecti-meter/config.json`. */
export function configPathOf(options: Pick<LoadOptions, "path" | "env"> = {}): string {
  const env = options.env ?? process.env;
  return options.path ?? `${env.HOME || homedir()}/.config/corlecti-meter/config.json`;
}

/** The path of the copy the writers leave next to the real file (see `write.ts`), or null when there is none. */
function backupOf(path: string): string | null {
  try {
    const copy = `${realpathSync(path)}.bak`;
    return existsSync(copy) ? copy : null;
  } catch {
    return null;
  }
}

/**
 * Precedence: flag > env > config file > default. A missing file at the default path means defaults; an explicit
 * `path` that is missing, or any unreadable or invalid file, fails closed. `lenient` is for the background job.
 */
export function loadConfig(options: LoadOptions = {}): Config {
  const env = options.env ?? process.env;
  const home = env.HOME || homedir();
  const path = configPathOf(options);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  let config = defaultConfig(home, timezone);
  let raw: string | null = null;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (options.path !== undefined || (error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new ConfigError(`config: cannot read ${path}: ${(error as Error).message}`);
    }
  }
  if (raw !== null) {
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new ConfigError(`config: ${path} is not valid JSON`);
      }
      config = (options.lenient === true ? readLeniently : applyFile)(config, parsed, home);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      const copy = backupOf(path);
      if (copy === null) throw error;
      throw new ConfigError(`${error.message}. A copy from before meter's last change is at ${copy}.`);
    }
  }
  for (const [name, key] of ENV_PATHS) {
    const value = env[name];
    if (value) config[key] = resolvePath(value, home, name);
  }
  if (options.flags?.db !== undefined) {
    config.dbPath = resolvePath(options.flags.db, home, "--db");
    // `--db` is a scratch store: its status.json goes beside it, so a run on a temp db never overwrites the menu bar's
    // real file. Only METER_STATUS (or `status --out`) names another place on purpose.
    if (!env.METER_STATUS) config.statusPath = `${dirname(config.dbPath)}/status.json`;
  }
  return config;
}
