import { readStdin, runStatusLine } from "./statusline/run.js";

process.exitCode = await runStatusLine({
  args: process.argv.slice(2),
  stdin: readStdin(),
  now: Date.now(),
  out: (text) => process.stdout.write(text),
});
