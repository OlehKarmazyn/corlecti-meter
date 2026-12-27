import { readFileSync } from "node:fs";
import { renderPlugin } from "../../src/service/plugin.js";

// The menu is built by one JavaScript program, the compiled src/menu/, which the installed swiftbar/corlecti-meter.1m.sh holds
// and runs with /usr/bin/osascript.
// It uses nothing of the macOS runner, so a test can run the very same text in-process and call it a million times, which an
// osascript start per call (50 ms) would not allow. The tests that run the script itself stay in plugin.test.ts.

export interface Program {
  /** the menu text, as the script prints it, from the texts of its files and the arguments in one list (`menu` of the program) */
  run(argv: string[]): string;
  /** the plugin's own decision whether a project name may carry a click */
  clickable(name: unknown): boolean;
}

export const NODE = "/opt/meter/bin/node";
export const CLI = "/opt/meter/Application Support/app/cli.js";

/**
 * The program of the installed plugin (the placeholders filled in as `meter install` does). `intl` replaces members of the
 * program's `Intl`: a test can give it another grapheme segmenter, or none.
 */
export function loadProgram(
  intl: { Segmenter?: unknown } = { Segmenter: Intl.Segmenter },
  template = "swiftbar/corlecti-meter.1m.sh",
): Program {
  const installed = renderPlugin(readFileSync(template, "utf8"), {
    node: NODE,
    cli: CLI,
    status: "/opt/meter/status.json",
    label: "com.corlecti.meter",
    staleAfterSeconds: 10800,
    logPath: "/opt/meter/sync.err.log",
    spool: "/opt/meter/spool/last.json",
    lock: "/opt/meter/meter.lock",
  });
  const match = /IFS= read -r -d '' PROGRAM <<'JS'\n([\s\S]*?)\nJS\n/.exec(installed);
  if (match === null) throw new Error("the plugin has no JavaScript program in the expected place");
  return new Function("Intl", `${match[1]}\nreturn { run: menu, clickable };`)({
    ...Intl,
    DateTimeFormat: Intl.DateTimeFormat,
    ...intl,
  }) as Program;
}
