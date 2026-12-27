import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Exec } from "../secrets/index.js";
import { stableNode } from "./node-path.js";

/**
 * What `install` and `uninstall` need from the outside. `exec` is the ONE runner for `launchctl` and `security` and has no
 * default: only the registration in `src/cli/index.ts` passes the real one, so a test cannot reach the machine by forgetting it.
 * The rest default to what the running process says.
 */
export interface ServiceDeps {
  exec: Exec;
  /** the node binary the job runs; default: the one running now, by a path that outlives its upgrade (`stableNode`) */
  nodePath?: string;
  /** the build to copy; default: the `dist/` this code runs from */
  distDir?: string;
  uid?: number;
  /** the plugin template; default: `swiftbar/corlecti-meter.1m.sh` beside `dist/` */
  pluginSource?: string;
  /** a pause of `ms` milliseconds; default: a real timer */
  wait?: (ms: number) => Promise<void>;
}

export interface ResolvedDeps {
  exec: Exec;
  nodePath: string;
  distDir: string;
  uid: number | null;
  pluginSource: string;
  wait: (ms: number) => Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export function resolveDeps(deps: ServiceDeps): ResolvedDeps {
  if (typeof deps?.exec !== "function") {
    throw new TypeError(
      "install/uninstall need an exec runner; there is no default (it would run launchctl for real)",
    );
  }
  const distDir = resolve(deps.distDir ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  return {
    exec: deps.exec,
    nodePath: deps.nodePath ?? stableNode(process.execPath),
    distDir,
    uid: deps.uid ?? process.getuid?.() ?? null,
    pluginSource: deps.pluginSource ?? join(distDir, "..", "swiftbar", "corlecti-meter.1m.sh"),
    wait: deps.wait ?? sleep,
  };
}
