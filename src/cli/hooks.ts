import { resolve } from "node:path";
import { configPathOf } from "../config/index.js";
import { runHooksInstall, runHooksUninstall } from "../service/hooks.js";
import { stableNode } from "../service/node-path.js";
import type { Command, CommandContext } from "./index.js";
import { refuseStrayFlags } from "./install.js";

// `meter hooks install|uninstall [--dry-run]` put meter's hooks into Claude Code's settings and take them out again
// (`src/service/hooks.ts`). Unlike the background job a hook can name another config file, so `--config` is taken.

export interface HooksCommandDeps {
  /** the node binary the hooks run; default: the one running now, by a path that outlives its upgrade */
  nodePath?: string;
}

/** The config file of this run, `--config` or the default one, after the refusals the status line has too. */
function configFileOf(command: string, { flags, io }: CommandContext): string {
  const { config, ...rest } = flags;
  refuseStrayFlags(command, rest, io.env);
  return resolve(configPathOf({ path: typeof config === "string" ? config : undefined, env: io.env }));
}

export function hooksCommands(deps: HooksCommandDeps = {}): Command[] {
  const nodePath = deps.nodePath ?? stableNode(process.execPath);
  return [
    {
      name: ["hooks", "install"],
      flags: {},
      zone: false,
      run(context) {
        const { flags, config, io } = context;
        const configPath = configFileOf("hooks install", context);
        const dryRun = flags["dry-run"] === true;
        return runHooksInstall({ config, env: io.env, say: io, dryRun, nodePath, configPath });
      },
    },
    {
      name: ["hooks", "uninstall"],
      flags: {},
      zone: false,
      run(context) {
        const { flags, config, io } = context;
        configFileOf("hooks uninstall", context);
        return runHooksUninstall({ config, env: io.env, say: io, dryRun: flags["dry-run"] === true });
      },
    },
  ];
}
