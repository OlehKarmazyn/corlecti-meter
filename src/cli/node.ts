// The one check that runs before anything else of the program is loaded: `node:sqlite` is missing (or behind a flag) on an
// older Node, and importing it there ends in a stack trace; from 22.15 and 23.10 it opens a database by URL, which the meter uses. No import here, so the entry may load this file on any Node.

/** One line that says why this Node cannot run the meter, or null when it can (22.15, 23.10 or later). */
export function nodeProblem(version: string): string | null {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major > 23 || (major === 23 && minor >= 10) || (major === 22 && minor >= 15)) return null;
  return `Corlecti Meter needs Node 22.15 or later; this is Node ${version}. Install a newer Node, then run the command again.`;
}
