import { realpathSync } from "node:fs";

// The running Node names itself by its real file, and a version manager puts the version into that path: `brew upgrade` then
// deletes the file that the job, the menu and the status line start. This finds the link that the manager keeps at one place.

/**
 * Where a version manager links the Node it has in use, told from the real file. Only links that need neither the
 * environment of a shell nor the current folder: a launchd job has neither. So no shim of Volta or asdf (it picks a version
 * by the current folder), no `fnm_multishells` folder (it lives as long as one shell), and not the `current` link of nvm (every
 * `nvm use` in any terminal moves it, to a Node that may be too old).
 */
function linksTo(real: string): string[] {
  // the formula's own link comes first: `bin/node` can be given to another formula, with an older Node
  const brew = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/.exec(real);
  if (brew !== null) return [`${brew[1]}/opt/${brew[2]}/bin/node`, `${brew[1]}/bin/node`];
  const fnm = /^(.*)\/node-versions\/[^/]+\/installation\/bin\/node$/.exec(real);
  if (fnm !== null) return [`${fnm[1]}/aliases/default/bin/node`];
  return [];
}

function realFile(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** The path of Node to write into the job, the menu and the status line: a lasting link to the same file, else the file. */
export function stableNode(execPath: string): string {
  const real = realFile(execPath);
  if (real === null) return execPath;
  return linksTo(real).find((link) => realFile(link) === real) ?? real;
}
