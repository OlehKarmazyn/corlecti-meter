import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderPlugin, withProgram } from "../../src/service/plugin.js";
import { menuSource } from "../../src/sinks/dashboard/bundle.js";

// What the installed script holds: the compiled `menu/` with its rules, run by the JavaScript of macOS, which may be as old as
// that of macOS 12.

const program = menuSource();
const VALUES = {
  node: "/opt/meter/bin/node",
  cli: "/opt/meter/app/cli.js",
  status: "/opt/meter/status.json",
  label: "com.corlecti.meter",
  staleAfterSeconds: 10800,
  logPath: "/opt/meter/sync.err.log",
  spool: "/opt/meter/spool/last.json",
  lock: "/opt/meter/meter.lock",
};

test("the program uses nothing that an older macOS refuses", () => {
  const newer: [string, RegExp][] = [
    [".at(", /\.at\(/],
    ["Object.hasOwn", /Object\.hasOwn\b/],
    ["findLast", /\.findLast(Index)?\(/],
    ["toSorted", /\.toSorted\(/],
    ["toReversed", /\.toReversed\(/],
    ["structuredClone", /\bstructuredClone\(/],
    ["a class static block", /\bstatic\s*\{/],
  ];
  assert.deepEqual(
    newer.filter(([, pattern]) => pattern.test(program)).map(([name]) => name),
    [],
  );
});

test("the program is one script: no import or export is left, and no line ends the script's quoted text", () => {
  assert.doesNotMatch(program, /^\s*(import|export)\b/m);
  assert.doesNotMatch(program, /^JS$/m);
  assert.match(program, /^function run\(argv\) \{$/m);
});

test("no string of the program spans lines, so leaving out indentation changes no text of the menu", () => {
  const open = program
    .split("\n")
    .filter((line) => (line.match(/`/g)?.length ?? 0) % 2 === 1 || line.endsWith("\\"));
  assert.deepEqual(open, []);
  assert.doesNotMatch(program, /^(\s|\/\/|\/\*)/m);
});

test("each rule the menu takes is in the program once", () => {
  for (const name of ["resetsMeet", "windowOver", "idleAfterGrant", "figureIsOld", "modelScope"]) {
    assert.equal(program.split(`function ${name}(`).length, 2, name);
  }
});

test("the script gets the program as it stands, dollar signs and all", () => {
  const rendered = renderPlugin(readFileSync("swiftbar/corlecti-meter.1m.sh", "utf8"), VALUES);
  const inside = /<<'JS'\n([\s\S]*?)\nJS\n/.exec(rendered)?.[1] ?? "";
  const filled = program
    .trimEnd()
    .split("__LOCK__")
    .join(VALUES.lock)
    .split("__NODE__")
    .join(VALUES.node)
    .split("__CLI__")
    .join(VALUES.cli);
  assert.equal(inside, filled);
  assert.equal(
    withProgram("a\n__PROGRAM__\nb", () => "const x = '$&$1';\n"),
    "a\nconst x = '$&$1';\nb",
  );
});

test("a path that looks like a placeholder is put in as it is", () => {
  const rendered = renderPlugin('NODE="__NODE__" CLI="__CLI__"', {
    ...VALUES,
    node: "/opt/__CLI__/bin/node",
    cli: "/opt/a__b__/c&d/cli.js",
  });
  assert.equal(rendered, 'NODE="/opt/__CLI__/bin/node" CLI="/opt/a__b__/c&d/cli.js"');
});

test("a script that would still hold a placeholder is refused", () => {
  assert.throws(() => renderPlugin('X="__SOMETHING_NEW__"', VALUES), /still holds __SOMETHING_NEW__/);
});

test("a program with a line that would end it early is refused", () => {
  assert.throws(() => withProgram("__PROGRAM__", () => "a();\nJS\nb();"), /would end it early/);
});
