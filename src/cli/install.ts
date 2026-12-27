import { ConfigError } from "../config/index.js";
import { resolveDeps, type ServiceDeps } from "../service/deps.js";
import { runInstall } from "../service/install.js";
import { notifierMade } from "../service/notifier.js";
import { askedLine, SAMPLE, sendNotice } from "../service/notify.js";
import { noticesOn } from "./checks.js";
import type { Command, CommandContext } from "./index.js";

/** The environment variables that move a path of the config (`ENV_PATHS` of src/config/index.ts): the job does not get them. */
const PATH_VARIABLES = ["METER_DB", "METER_STATUS", "METER_APP_DIR", "METER_LOCK_DIR"];

/**
 * The job reads the default config file and has no flags and no `METER_*` paths, so the flags `--db` and `--config` and the path
 * variables would make this install differ from what runs: the plugin would read a file the job never writes.
 */
export function refuseStrayFlags(
  command: string,
  flags: CommandContext["flags"],
  env: Record<string, string | undefined>,
): void {
  for (const flag of ["db", "config"]) {
    if (flags[flag] !== undefined) {
      throw new ConfigError(
        `${command}: --${flag} is not accepted: the background job reads ~/.config/corlecti-meter/config.json and takes no flags; set it there`,
      );
    }
  }
  for (const name of PATH_VARIABLES) {
    if (env[name]) {
      throw new ConfigError(
        `${command}: ${name} is set in this shell, and the background job will not have it: unset it, or set the path in ~/.config/corlecti-meter/config.json; nothing was changed`,
      );
    }
  }
  if (flags.json === true) throw new ConfigError(`${command}: has no JSON output; --json is not accepted`);
}

// `meter install [--dry-run]`: the app copy, the launchd job and the menu bar plugin. `deps.exec` is required and is the
// only way anything is run (see `ServiceDeps`); `src/cli/index.ts` is the one place that passes the real one.
export function installCommand(deps: ServiceDeps): Command {
  const resolved = resolveDeps(deps);
  return {
    name: ["install"],
    flags: {},
    zone: false,
    async run({ flags, config, io }) {
      refuseStrayFlags("install", flags, io.env);
      const dryRun = flags["dry-run"] === true;
      const first = !notifierMade(config.appDir);
      const code = await runInstall({ config, env: io.env, say: io, dryRun }, resolved);
      // macOS asks for its permission with the first notice of a new app and never shows that one: it must not be a warning
      if (dryRun || !first || !noticesOn(config).show) return code;
      if (!notifierMade(config.appDir)) return code;
      try {
        await sendNotice({ config, env: io.env, exec: resolved.exec }, "app", SAMPLE);
        io.out(`${askedLine("app")}\n`);
      } catch {
        io.out("No test notification could be shown. Try it later: meter notify test\n");
      }
      return code;
    },
  };
}
