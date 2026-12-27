#!/usr/bin/env node
import { nodeProblem } from "./cli/node.js";

// First statements, before anything can load `node:sqlite`: the README runs `node dist/cli.js` without
// `--disable-warning=ExperimentalWarning`, so the one warning of `node:sqlite` itself is taken away from Node's own
// printer. Every other warning still goes to that printer unchanged. `./cli/index.js` is imported dynamically AFTER the
// filter, so it is in place whatever the module loader does with the tick that raises the warning (a static import
// happens to work on Node 22.20 too: this order does not depend on it). The Node check comes before that import too: an older
// Node has no `node:sqlite`. The one static import above loads nothing else.
const [printWarning] = process.listeners("warning");
if (printWarning !== undefined) {
  process.off("warning", printWarning);
  process.on("warning", (warning) => {
    if (warning.name === "ExperimentalWarning" && /sqlite/i.test(warning.message)) return;
    printWarning.call(process, warning);
  });
}

// `meter query | head` closes the output early: the rest has no reader, and the command still ends its work
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

const problem = nodeProblem(process.versions.node);
if (problem !== null) {
  process.stderr.write(`${problem}\n`);
  process.exitCode = 1;
} else {
  const { main } = await import("./cli/index.js");
  const { askXcodeSelect } = await import("./sources/git-tools.js");
  process.exitCode = await main(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    env: process.env,
    gitTools: askXcodeSelect,
  });
}
