import { resolveDeps, type ServiceDeps } from "../service/deps.js";
import { runUninstall } from "../service/uninstall.js";
import type { Command } from "./index.js";
import { refuseStrayFlags } from "./install.js";

// `meter uninstall [--dry-run] [--delete-data]`: reverses `install`; the board is never touched and the history (the
// database and its copies) is kept unless `--delete-data` says otherwise. The "asks before deleting the DB" rule is this flag: the
// command has no stdin to ask on.
export function uninstallCommand(deps: ServiceDeps): Command {
  const resolved = resolveDeps(deps);
  return {
    name: ["uninstall"],
    flags: { "delete-data": "boolean" },
    zone: false,
    run({ flags, config, io }) {
      refuseStrayFlags("uninstall", flags, io.env);
      return runUninstall(
        {
          config,
          env: io.env,
          say: io,
          dryRun: flags["dry-run"] === true,
          deleteData: flags["delete-data"] === true,
        },
        resolved,
      );
    },
  };
}
