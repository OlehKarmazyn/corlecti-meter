// How the background job reads a config that is newer than itself. After an update the installed copy stays the old one until
// `meter install`, and it may meet a key of the new version. It cannot ask, and it must not guess: the key may be there to hold
// something back. So it leaves the key out, names it in `unknownSettings`, and with that nothing is published. A key it does
// know with a value it cannot take is refused as everywhere.

import { applyFile, type Config, ConfigError, UnknownSettingError } from "./schema.js";

type Steps = readonly (string | number)[];
type Holder = Record<string | number, unknown>;

/** Takes the thing at `at` out of `file`; a list that has nothing left goes too, so that its default counts. */
function leaveOut(file: unknown, at: Steps): boolean {
  let holder = file as Holder;
  for (const step of at.slice(0, -1)) holder = holder[step] as Holder;
  const last = at.at(-1);
  if (last === undefined || !Object.hasOwn(holder, last)) return false;
  if (!Array.isArray(holder)) return delete holder[last];
  holder.splice(Number(last), 1);
  return holder.length > 0 || leaveOut(file, at.slice(0, -1));
}

/** The publish target or the remote that `at` lies in, or `at` itself when it lies in neither. */
function unitOf(file: Holder, at: Steps): Steps {
  if (at[0] === "remotes") return at.slice(0, 2);
  if (at[0] === "publish") return at.slice(0, Array.isArray(file.publish) ? 2 : 1);
  return at;
}

/** Whether the target at `unit` can still be read; a further unknown key in it has its own turn. */
function targetStands(base: Config, file: Holder, unit: Steps, home: string): boolean {
  const target = unit.length === 1 ? file.publish : [(file.publish as unknown[])[Number(unit[1])]];
  try {
    applyFile(base, { publish: target }, home);
    return true;
  } catch (error) {
    if (error instanceof UnknownSettingError) return true;
    if (error instanceof ConfigError) return false;
    throw error;
  }
}

/**
 * `applyFile` without what this program does not know. A remote with an unknown key is left out whole (the key may say what not
 * to copy from it), and so is a target that cannot be read without its unknown key. The question to the usage endpoint, the one
 * other request the job makes to a server, is held back like the publishing.
 */
export function readLeniently(base: Config, file: unknown, home: string): Config {
  const rest = structuredClone(file);
  const unknown: string[] = [];
  for (;;) {
    try {
      const config = applyFile(base, rest, home);
      if (unknown.length === 0) return config;
      config.limits.oauthUsage = false;
      return { ...config, unknownSettings: unknown };
    } catch (error) {
      if (!(error instanceof UnknownSettingError)) throw error;
      const { at } = error;
      const unit = unitOf(rest as Holder, at);
      if (!leaveOut(rest, at[0] === "remotes" ? unit : at)) throw error;
      if (at[0] === "publish" && at.length > unit.length && !targetStands(base, rest as Holder, unit, home)) {
        leaveOut(rest, unit);
      }
      unknown.push(error.message);
    }
  }
}
