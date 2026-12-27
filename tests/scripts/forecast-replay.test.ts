import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// `node scripts/forecast-replay.mjs` measures the forecast on made-up weeks (after `npm run build`); docs/forecast.md has the figures of
// a full run. Here a few weeks: it runs, the same seed gives the same figures, and the rule is no worse than that page says.

function replay(...args: string[]) {
  return spawnSync(process.execPath, [join(process.cwd(), "scripts/forecast-replay.mjs"), ...args], {
    encoding: "utf8",
  });
}

/** The figures of the table row that starts with `name`, in percent or hours. */
function row(text: string, name: string): number[] {
  const line = text.split("\n").find((l) => l.startsWith(`| ${name} |`)) ?? "";
  return line
    .split("|")
    .slice(2, -1)
    .map((cell) => Number.parseInt(cell, 10));
}

test("forecast replay: the rule holds on a few made-up weeks, and the same seed gives the same figures", () => {
  const made = replay("--weeks", "150", "--seed", "7");
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /^150 made-up weeks, seed 7; \d+% of them end before the reset$/m);
  assert.equal(replay("--weeks", "150", "--seed", "7").stdout, made.stdout);
  const [lasts = 0, short = 0, close = 100] = row(made.stdout, "6");
  assert.ok(lasts >= 80, made.stdout);
  assert.ok(short >= 55, made.stdout);
  assert.ok(close <= 35, made.stdout);
  // one notice in ten weeks that last, seven in ten of those that end early
  assert.ok((row(made.stdout, "comes in weeks that last (false alarms)")[0] ?? 100) <= 20, made.stdout);
  assert.ok((row(made.stdout, "comes in weeks that end early")[0] ?? 0) >= 60, made.stdout);
});

test("forecast replay: docs/forecast.md has the tables of the script, row by row", () => {
  const page = readFileSync("docs/forecast.md", "utf8");
  const names = replay("--weeks", "1")
    .stdout.split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| ---"))
    .map((line) => line.split("|")[1]?.trim());
  assert.ok(names.length > 10);
  for (const name of names) assert.ok(page.includes(`\n| ${name} |`), name);
});

test("forecast replay: an argument it does not know is refused", () => {
  assert.equal(replay("--week", "3").status, 2);
  assert.equal(replay("--weeks", "0").status, 2);
});
