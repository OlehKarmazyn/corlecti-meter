import { ConfigError, configPathOf } from "../config/index.js";
import { stableNode } from "../service/node-path.js";
import { runStatusLineInstall, runStatusLineUninstall } from "../service/statusline.js";
import { readStdin, runStatusLine } from "../statusline/run.js";
import type { Command } from "./index.js";
import { refuseStrayFlags } from "./install.js";

// `meter statusline [--text] [--chain <cmd>]` runs the status-line entry with this config's store (the same as
// `node <appDir>/statusline.js --db <dbPath>`); `meter statusline install|uninstall [--dry-run]` put it into Claude Code's
// `statusLine` and take it out again (`src/service/statusline.ts`).

export interface StatusLineCommandDeps {
  /** the node binary the installed line runs; default: the one running now, by a path that outlives its upgrade */
  nodePath?: string;
  /** stdin of `meter statusline`; default: the process's */
  stdin?: () => Uint8Array;
}

export function statuslineCommands(deps: StatusLineCommandDeps = {}): Command[] {
  const nodePath = deps.nodePath ?? stableNode(process.execPath);
  const stdin = deps.stdin ?? readStdin;
  return [
    {
      name: ["statusline"],
      flags: { text: "boolean", chain: "string" },
      zone: false,
      rawOutput: true,
      run({ flags, config, io }) {
        if (flags.text === true && typeof flags.chain === "string") {
          throw new ConfigError(
            "statusline: --text and --chain do not go together: the chained command prints the line",
          );
        }
        if (flags.json === true)
          throw new ConfigError("statusline: has no JSON output; --json is not accepted");
        const args = flags["dry-run"] === true ? [] : ["--db", config.dbPath];
        if (flags.text === true) args.push("--text");
        if (typeof flags.chain === "string") args.push("--chain", flags.chain);
        return runStatusLine({ args, stdin: stdin(), now: Date.now(), out: io.out });
      },
    },
    {
      name: ["statusline", "install"],
      flags: {},
      zone: false,
      run({ flags, config, io }) {
        refuseStrayFlags("statusline install", flags, io.env);
        return runStatusLineInstall({
          config,
          env: io.env,
          say: io,
          dryRun: flags["dry-run"] === true,
          nodePath,
          configPath: configPathOf({ env: io.env }),
        });
      },
    },
    {
      name: ["statusline", "uninstall"],
      flags: {},
      zone: false,
      run({ flags, config, io }) {
        refuseStrayFlags("statusline uninstall", flags, io.env);
        return runStatusLineUninstall({
          config,
          env: io.env,
          say: io,
          dryRun: flags["dry-run"] === true,
          configPath: configPathOf({ env: io.env }),
        });
      },
    },
  ];
}
