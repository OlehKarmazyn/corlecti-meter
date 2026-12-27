import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProgram } from "./plugin-program.js";

// `unknownSettings` of status.json: the job met a key it does not know, goes on reading and publishes nothing. The menu says so
// with both causes (an update that `meter install` did not follow, a typing error) and offers no switch: every one would refuse.

const RED = " | color=#C0473D,#E08C82";
const GREY = " | color=#7A7570,#837E75";
const TEXT3 = " | color=#5C574F,#A8A29A";
const program = loadProgram();

const BOARD = {
  name: "board",
  mapUrl: "https://map.example.test/board/1",
  lastPublishAt: null,
  projects: [{ name: "alpha", cost30: 3, on: true }],
  projectsMode: "list",
  items: [{ key: "publish.board.byHour", label: "Requests by hour", on: true, sent: true }],
  lastRun: { at: "2026-12-01T03:00:00.000Z", outcome: "ok" },
};

function menu(extra: Record<string, unknown>): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-12-01T12:00:00.000Z",
    timezone: "UTC",
    today: { cost_usd: 8 },
    last7: { cost_usd: 14 },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-12-01T12:00:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    targets: [BOARD],
    limits: { fetchedAt: null, windows: [], problem: null, publish: false },
    configPath: "/Users/you/.config/corlecti-meter/config.json",
    warnings: [],
    ...extra,
  };
  const words = ["2026-12-01T12:05:00Z", "501", "com.corlecti.meter", "10800", "1", "1", "/x/log"];
  return program.run([JSON.stringify(status), ...words]).split("\n");
}

const UNKNOWN = { unknownSettings: ["limits.notify.asleep: unknown key", "config.notfy: unknown key"] };

test("an unknown setting: a red line with the keys, meter install for an update, config.json for a typing error", () => {
  const lines = menu(UNKNOWN);
  assert.ok(lines[0]?.endsWith(RED));
  const at = lines.indexOf(`Nothing is published: a setting is not known to this copy of Meter${RED}`);
  assert.equal(at, 2, lines.join("\n"));
  assert.deepEqual(lines.slice(at + 1, at + 6), [
    `--limits.notify.asleep: unknown key${TEXT3}`,
    `--config.notfy: unknown key${TEXT3}`,
    `--After an update: run "meter install" in Terminal${TEXT3}`,
    `--A typing error: correct config.json, then Sync now${TEXT3}`,
    '--Open config.json | bash=/usr/bin/open param1="/Users/you/.config/corlecti-meter/config.json" terminal=false',
  ]);
  assert.ok(lines[at + 6]?.startsWith("--Sync now | "));
});

test("a board that got nothing for nine hours is then not a job that has not run", () => {
  assert.ok(menu({}).some((line) => line.startsWith("Out of date")));
  assert.equal(
    menu(UNKNOWN).some((line) => line.startsWith("Out of date")),
    false,
  );
});

test("a status.json nobody rewrites is late all the same", () => {
  const lines = menu({ ...UNKNOWN, generatedAt: "2026-12-01T06:00:00.000Z" });
  assert.ok(lines.some((line) => line.startsWith("Out of date")));
});

test("no switch can be clicked while a setting is unknown; the page, the map and Sync now can", () => {
  const before = menu({}).filter((line) =>
    / config set "|" menubar |projects "\$2"|notify test| setup'/.test(line),
  );
  assert.ok(before.length > 10, "the control");
  const lines = menu(UNKNOWN);
  assert.deepEqual(
    lines.filter((line) => / config set "|" menubar |projects "\$2"|notify test| setup'/.test(line)),
    [],
  );
  assert.ok(lines.includes(`----Publish to this board${GREY} checked=true`), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("Open dashboard | bash=")));
  assert.ok(lines.some((line) => line.startsWith("--Open map | href=")));
  assert.ok(lines.some((line) => line.startsWith("Sync now | bash=")));
});

test("with no target left the menu does not say that no board is configured", () => {
  const boardless = { name: "default", board: false, mapUrl: null, lastPublishAt: null, projects: [] };
  const said = (lines: string[]) => lines.some((line) => line.includes("No board configured"));
  assert.equal(said(menu({ targets: [boardless] })), true);
  assert.equal(said(menu({ ...UNKNOWN, targets: [boardless] })), false);
});

test("the text of an unknown key can plant neither a line nor a parameter, and a long one is cut", () => {
  const lines = menu({
    unknownSettings: ["config.a | bash=/bin/rm\nb: unknown key", `config.${"x".repeat(500)}: unknown key`, 7],
  });
  const odd = lines.filter((line) => line.includes("/bin/rm"));
  assert.equal(odd.length, 1);
  assert.equal(odd[0]?.split("|").length, 2);
  assert.ok(lines.some((line) => line === `--config.${"x".repeat(112)}…${TEXT3}`));
});

test("an empty or odd list says nothing", () => {
  for (const unknownSettings of [[], null, "x", [7]]) {
    assert.ok(!menu({ unknownSettings }).join("\n").includes("Nothing is published"));
  }
});
