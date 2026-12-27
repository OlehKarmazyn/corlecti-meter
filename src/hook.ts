import { readFileSync } from "node:fs";
import { gate, logLine } from "./hook/gate.js";

// What Claude Code runs at a hook (`meter hooks install`): it says that a session is done, has stopped or waits for its
// person. It prints nothing and ends 0 whatever happens: a failure is one line of the job's log. The rest of the program is
// loaded only when the input and the switch leave something to say.

// Claude Code reads what a hook prints; `node:sqlite` would warn
process.removeAllListeners("warning");

try {
  const first = gate(readFileSync(0, "utf8"), process.argv.slice(2), process.env);
  if (!("silent" in first)) {
    const { speak } = await import("./hook/run.js");
    await speak(first.event, first.configPath, process.env);
  }
} catch {
  logLine(process.env, "it failed, and no notice was given");
}
