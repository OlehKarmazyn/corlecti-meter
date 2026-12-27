import { homedir } from "node:os";
import { ConfigError, configPathOf } from "../config/index.js";
import { nearestName } from "../config/nearest.js";
import { applyFile, type Config, defaultConfig } from "../config/schema.js";
import { boardViews, settableKey, settingsOf, typedValue } from "../config/settings.js";
import { changeConfigFile } from "../config/write.js";
import { OAUTH_USAGE_WORDING } from "../sources/limits/index.js";
import { LockHeldError } from "../store/lock.js";
import type { Command, Io } from "./index.js";
import { withInstanceLock } from "./projects.js";

// `meter config get [key]` and `meter config set <key> <value> [--dry-run] [--yes]`: the one command that reads and
// writes the settings of `src/config/settings.ts`. A set is validated by the schema's own `applyFile` before anything is
// written, keeps every key it does not set, and is read, decided and written under the instance lock.

/** A menu click can land while the hourly sync holds the lock (about 35 s): wait up to a minute, as `meter menubar` does. */
const LOCK_WAIT_MS = 60_000;

const json = (value: unknown): string => JSON.stringify(value);

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function settingValue(config: Config, key: string): unknown {
  return settingsOf(config).find((setting) => setting.key === key)?.value;
}

/** `. Did you mean <key>?` for a word that is near a setting and is none; "" else. */
function didYouMean(config: Config, key: string): string {
  const keys = settingsOf(config).map((setting) => setting.key);
  const near = keys.includes(key) ? null : nearestName(key, keys, 3);
  return near === null ? "" : `. Did you mean ${near}?`;
}

export const OAUTH_YES_LINE = "to turn it on anyway: meter config set limits.oauthUsage true --yes";

export interface ConfigSet {
  configPath: string;
  key: string;
  word: string;
  dryRun: boolean;
  yes: boolean;
  home: string;
  lockDir: string;
  lockWaitMs?: number;
  /** ` Did you mean <key>?` for a key that is no setting */
  near?: string;
}

/** macOS asks with the first notification of a program and does not show it: better a test than a warning. */
const NOTIFY_FIRST =
  "macOS asks for its permission at the first notification. Let it be a test: meter notify test\n";

/** What to add when the number of the speed notice is set while no such notice can come; "" else. */
function speedOff(config: Config): string {
  if (!config.limits.enabled) {
    return "Plan limits are not read, so no notice will come: meter config set limits.enabled true\n";
  }
  if (config.limits.notify.speed) return "";
  return "The notice it belongs to is off: meter config set limits.notify.speed true\n";
}

/**
 * One `config set`; prints its line to `io` and returns the exit code (0 written, already so or dry run; 1 the lock is
 * held; 2 refused). `meter setup` calls it too.
 */
export async function configSet(run: ConfigSet, io: Pick<Io, "out" | "err">): Promise<number> {
  const settable = settableKey(run.key);
  if ("refuse" in settable) {
    io.err(`config set: unexpected argument ${json(run.key)}: ${settable.refuse}${run.near ?? ""}\n`);
    return 2;
  }
  const value = typedValue(settable.kind, run.word);
  if (run.key === "limits.oauthUsage" && value === true && !run.yes) {
    io.err(`${OAUTH_USAGE_WORDING}\n${OAUTH_YES_LINE}\n`);
    return 2;
  }
  const base = defaultConfig(run.home, Intl.DateTimeFormat().resolvedOptions().timeZone);
  let line = "";
  const edit = (file: { [key: string]: unknown }): boolean => {
    const before = applyFile(base, structuredClone(file), run.home);
    let holder: { [key: string]: unknown };
    if (settable.target === null) holder = file;
    else {
      if (file.publish === undefined && settable.target === "default") file.publish = {};
      const publish = file.publish;
      const found = Array.isArray(publish)
        ? publish.find((item) => isObject(item) && item.name === settable.target)
        : settable.target === "default"
          ? publish
          : undefined;
      if (!isObject(found)) {
        throw new ConfigError(`config set: the config has no publish target "${settable.target}"`);
      }
      holder = found;
    }
    const path = [...settable.path];
    const last = path.pop() as string;
    for (const word of path) {
      if (holder[word] === undefined) holder[word] = {};
      const inner = holder[word];
      if (!isObject(inner)) throw new ConfigError(`config set: ${word} is not an object in the config`);
      holder = inner;
    }
    holder[last] = value;
    const after = applyFile(base, structuredClone(file), run.home);
    const old = settingValue(before, run.key);
    const next = settingValue(after, run.key);
    const hint = run.key === "limits.notify.speedPoints" ? speedOff(after) : "";
    if (json(old) === json(next)) {
      line = `${run.key} is already ${json(next)}\n${hint}`;
      return false;
    }
    if (run.dryRun) {
      line = `would set ${run.key}: ${json(old)} → ${json(next)}\n${hint}`;
      return false;
    }
    line = `set ${run.key} = ${json(next)}\n${hint}`;
    const turnsOn = run.key === "notify.asleepMinutes" ? old === null : next === true;
    if (run.key.includes("notify.") && turnsOn) line += NOTIFY_FIRST;
    return true;
  };
  try {
    await withInstanceLock(
      run.lockDir,
      () => changeConfigFile(run.configPath, edit),
      run.lockWaitMs ?? LOCK_WAIT_MS,
    );
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(`${error.message.startsWith("config") ? "" : "config set: "}${error.message}\n`);
      return 2;
    }
    if (!(error instanceof LockHeldError)) throw error;
    io.err(`config set: ${error.message}; another meter run is in progress\n`);
    return 1;
  }
  io.out(line);
  return 0;
}

export const configGet: Command = {
  name: ["config", "get"],
  flags: {},
  positionals: 1,
  zone: false,
  run({ flags, args, config, io }) {
    const settings = settingsOf(config);
    const key = args[0];
    if (key === undefined) {
      if (flags.json === true) {
        io.out(`${JSON.stringify(Object.fromEntries(settings.map((s) => [s.key, s.value])), null, 2)}\n`);
      } else io.out(settings.map((s) => `${s.key} = ${json(s.value)}\n`).join(""));
      return 0;
    }
    const setting = settings.find((s) => s.key === key);
    if (setting === undefined) {
      const settable = settableKey(key);
      io.err(
        `config get: unexpected argument ${json(key)}: ${"refuse" in settable ? settable.refuse : "no such setting"}${didYouMean(config, key)}\n`,
      );
      return 2;
    }
    io.out(
      flags.json === true ? `${JSON.stringify({ [key]: setting.value })}\n` : `${json(setting.value)}\n`,
    );
    return 0;
  },
};

const BOARDS_SCHEMA = "corlecti-meter/boards@1";

/** `meter config boards [--json]`: what each publish target receives, in plain words; reads the config and writes nothing. */
export const configBoards: Command = {
  name: ["config", "boards"],
  flags: {},
  positionals: 0,
  zone: false,
  run({ flags, config, io }) {
    const views = boardViews(config);
    if (flags.json === true) {
      io.out(`${JSON.stringify({ schema: BOARDS_SCHEMA, boards: views }, null, 2)}\n`);
      return 0;
    }
    for (const view of views) {
      if (view.board === false) {
        io.out(
          "no board is configured: nothing is published and the figures stay on this Mac (`meter setup` can make a board)\n",
        );
        continue;
      }
      const kind = view.kind === "file" ? "Folder" : "Corlecti Map board";
      const projects = view.projects === "all" ? "All projects" : `${view.projects.length} chosen projects`;
      io.out(`${view.name} · ${kind} · ${projects} · ${view.enabled ? "publishing" : "off"}\n`);
      for (const item of view.items) {
        io.out(item.sent ? `  ✓ ${item.label}\n` : `  — ${item.label}: ${item.why}\n`);
      }
      io.out("\n");
    }
    return 0;
  },
};

export function configSetCommand(lockWaitMs = LOCK_WAIT_MS): Command {
  return {
    name: ["config", "set"],
    flags: { yes: "boolean" },
    positionals: 2,
    zone: false,
    run({ flags, args, config, io }) {
      const [key, word] = args;
      if (key === undefined) {
        io.err("config set: expected `meter config set <key> <value>`\n");
        return 2;
      }
      const settable = settableKey(key);
      if (word === undefined && !("refuse" in settable)) {
        io.err(`config set: expected a value: meter config set ${key} <value>\n`);
        return 2;
      }
      return configSet(
        {
          near: didYouMean(config, key),
          configPath: configPathOf({ path: flags.config as string | undefined, env: io.env }),
          key,
          word: word ?? "",
          dryRun: flags["dry-run"] === true,
          yes: flags.yes === true,
          home: io.env.HOME || homedir(),
          lockDir: config.lockDir,
          lockWaitMs,
        },
        io,
      );
    },
  };
}

export const configSetDefault: Command = configSetCommand();
