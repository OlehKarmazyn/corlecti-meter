import { execFileSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

// macOS has a `/usr/bin/git` that is no git: it starts the one of Apple's command line tools, and when they are not there it opens
// a window that offers to install them. So before the first git of a run that would start it, `xcode-select -p` is asked, which
// only prints where the tools are. Used by the project resolver and by the `git` check of `meter doctor`.

const STUB = "/usr/bin/git";
export const XCODE_SELECT = "/usr/bin/xcode-select";

function runs(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Whether the `git` of this PATH is that stand-in, itself or through a link; also when the PATH names none. */
export function gitIsStub(path: string | undefined): boolean {
  const found = (path ?? "")
    .split(":")
    .filter((dir) => isAbsolute(dir))
    .map((dir) => join(dir, "git"))
    .find(runs);
  return found === undefined || realpathSync(found) === STUB;
}

/** Whether the command line tools are there. Only `src/cli.ts` passes it on, so no test starts the program. */
export function askXcodeSelect(): boolean {
  try {
    execFileSync(XCODE_SELECT, ["-p"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** What `git rev-parse --local-env-vars` names: the variables that tell git which repository it is in, whatever folder it is asked about. */
const LOCAL_GIT_ENV: ReadonlySet<string> = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
]);

/** The environment of a git that is asked about a folder: without the repository of whoever started Meter (a git hook has one), without questions, in English. */
export function gitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !LOCAL_GIT_ENV.has(name));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
}

/** Whether git may be started, decided at the first git of a run and kept: make one per run. Without `ask` it always may. */
export function gitGate(ask: (() => boolean) | undefined): () => boolean {
  let may: boolean | null = null;
  return () => {
    may ??= ask === undefined || !gitIsStub(process.env.PATH) || ask();
    return may;
  };
}
