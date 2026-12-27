import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The version of the running program: the first `package.json` at or above `from`. That is the npm package's own beside `dist/`,
 * or, in the copy `meter install` makes, the small one it writes there (`copyApp`). "unknown" when that file names none.
 */
export function programVersion(from: string = dirname(fileURLToPath(import.meta.url))): string {
  for (let dir = from; ; dir = dirname(dir)) {
    let text: string | null = null;
    try {
      text = readFileSync(join(dir, "package.json"), "utf8");
    } catch {
      // not here: one folder up
    }
    if (text !== null) {
      const { version } = JSON.parse(text) as { version?: unknown };
      return typeof version === "string" ? version : "unknown";
    }
    if (dirname(dir) === dir) return "unknown";
  }
}
