import type { Config } from "../config/index.js";
import { NotAStoreError } from "../store/migrate.js";
import { readPinnedTimezone } from "../store/rollup.js";
import { lookAt, openReader, type Reader } from "../store/sources.js";

// The one place that decides which time zone a run uses. Config `timezone` wins when the config file sets it;
// otherwise the zone pinned in the store (`meta.timezone`, written by the first ingest); otherwise the system zone.
// `main()` calls it once, so every command (ingest, rollup, status, query, report, publish, sync) reads
// the same `config.timezone`.

export function effectiveTimezone(
  config: Config,
  pinned: string | null,
): Pick<Config, "timezone" | "timezoneSource"> {
  if (config.timezoneSource === "config" || pinned === null) {
    return { timezone: config.timezone, timezoneSource: config.timezoneSource };
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: pinned });
  } catch {
    throw new Error(
      `store meta.timezone "${pinned}" is not a known time zone; set timezone in the config file`,
    );
  }
  return { timezone: pinned, timezoneSource: "store" };
}

const pinnedIn = (reader: Reader | null): string | null =>
  reader === null ? null : readPinnedTimezone(reader);

function pinnedOf(dbPath: string): string | null {
  const reader = openReader(dbPath);
  try {
    return pinnedIn(reader);
  } finally {
    reader?.close();
  }
}

/**
 * `config` with the effective zone. Reads the store read-only (no store, or not a meter store: nothing pinned); `look`: by a
 * short look that leaves no file beside it.
 */
export function resolveTimezone(config: Config, options: { look: boolean } = { look: false }): Config {
  if (config.timezoneSource === "config") return config;
  let pinned: string | null = null;
  try {
    pinned = options.look ? lookAt(config.dbPath, pinnedIn) : pinnedOf(config.dbPath);
  } catch (error) {
    if (!(error instanceof NotAStoreError)) throw error; // the command itself names a foreign file
  }
  return { ...config, ...effectiveTimezone(config, pinned) };
}
