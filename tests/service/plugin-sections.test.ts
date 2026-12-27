import assert from "node:assert/strict";
import { test } from "node:test";
import { MENU_WINDOWS, METRICS, SHOW_ITEMS, TOKEN_MODES } from "../../src/config/menubar.js";
import { TOP_KEYS } from "../../src/config/schema.js";
import * as menu from "../../src/menu/figures.js";
import { menuSource } from "../../src/sinks/dashboard/bundle.js";
import { loadProgram } from "./plugin-program.js";

// The menu knows a refused config.json by the first word of the job log's last line, the section of the setting. Its list of
// sections is a copy of the config's own, so every one of them is tried here.

const program = loadProgram();

/** The menu of a status.json four hours old, with `line` as the last line of a job log written after it. */
function late(line: string): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-12-01T08:00:00.000Z",
    today: { cost_usd: 8 },
    last7: { cost_usd: 14 },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-12-01T08:00:00.000Z",
    warnings: [],
  };
  const logTime = String(Date.parse("2026-12-01T11:55:00Z") / 1000);
  return program
    .run([
      JSON.stringify(status),
      "2026-12-01T12:00:00Z",
      "501",
      "com.corlecti.meter",
      "10800",
      "1",
      "1",
      "/x/log",
      line,
      logTime,
      "",
      "",
    ])
    .split("\n");
}

const isRefusal = (line: string): boolean =>
  late(line).some((row) => row.startsWith("Settings file has an error"));

test("the menu's list of sections is the config's own, no more and no less", () => {
  const listed = /const keyed =\s*\/\^\(([A-Za-z|]+)\)/.exec(menuSource())?.[1]?.split("|") ?? [];
  assert.deepEqual(listed.sort(), ["config", ...TOP_KEYS].sort());
});

test("a bad setting of limits or groups is a settings error, not a job that has not run", () => {
  assert.ok(isRefusal("limits.enabled: expected true or false"));
  assert.ok(isRefusal("limits.notify.speedPoints: expected a whole number from 5 to 100"));
  assert.ok(isRefusal("limits: expected an object"));
  assert.ok(isRefusal('groups.shop: "/work/*/a" has a "*" before its end; only a trailing "*" is allowed'));
  assert.ok(isRefusal("groups: expected an object"));
});

test("a line of the job's own limits stage is no settings error", () => {
  assert.equal(isRefusal("limits: Keychain refused; the last figures are kept"), false);
});

test("the menu knows every word that `meter menubar` takes", () => {
  assert.deepEqual(menu.METRICS, [...METRICS]);
  assert.deepEqual(menu.WINDOWS, [...MENU_WINDOWS]);
  assert.deepEqual(menu.SHOW_ITEMS, [...SHOW_ITEMS]);
  assert.deepEqual(menu.TOKEN_MODES, [...TOKEN_MODES]);
});
