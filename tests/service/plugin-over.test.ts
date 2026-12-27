import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProgram } from "./plugin-program.js";

// A limit window whose reset has passed says nothing about now. The menu may be reading a status.json of hours ago, or the
// status line's last word of yesterday evening: it leaves such a figure out everywhere, as `meter limits` does.

const TEXT3 = " | color=#5C574F,#A8A29A";
const program = loadProgram();

/** The menu at 08:00 UTC on 2 December; `spool` is the status line's last.json. */
function menu(limits: unknown, options: { title?: string; second?: string; spool?: unknown } = {}): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-12-02T07:55:00.000Z",
    timezone: "UTC",
    today: { cost_usd: 8 },
    last7: { cost_usd: 14 },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-12-02T07:55:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    display: {
      title: { metric: options.title ?? "cost", window: "today", second: options.second ?? null },
      windows: ["today"],
      show: ["limits"],
      tokens: "output",
    },
    limits,
    warnings: [],
  };
  const spool = options.spool === undefined ? "" : JSON.stringify(options.spool);
  return program
    .run([
      JSON.stringify(status),
      "2026-12-02T08:00:00Z",
      "501",
      "com.corlecti.meter",
      "10800",
      "1",
      "1",
      "/x/log",
      "",
      "",
      spool,
      "",
    ])
    .split("\n");
}

const five = (utilization: number, resetsAt: string | null) => ({
  window: "five_hour",
  utilization,
  resetsAt,
});
const week = (utilization: number, resetsAt: string | null) => ({
  window: "seven_day",
  utilization,
  resetsAt,
});
const limits = (...windows: unknown[]) => ({
  fetchedAt: "2026-12-02T07:50:00.000Z",
  windows,
  problem: null,
});
const seconds = (iso: string) => Date.parse(iso) / 1000;

test("a 5-hour window that ended in the night is left out: only the week has a figure", () => {
  const lines = menu(limits(five(92, "2026-12-02T03:00:00.000Z"), week(40, "2026-12-04T12:00:00.000Z")));
  assert.ok(lines.includes("Plan limits: 7d 40%"), lines.join("\n"));
  assert.ok(lines.includes(`--5 hours: no current reading${TEXT3}`), lines.join("\n"));
  assert.ok(!lines.join("\n").includes("92%"));
});

test("a week that has been reset is left out, with its forecast", () => {
  const lines = menu({
    ...limits(five(12, "2026-12-02T11:00:00.000Z"), week(96, "2026-12-02T06:00:00.000Z")),
    forecast: { verdict: "short", text: "It may not last.", resetsAt: "2026-12-02T06:00:00.000Z" },
  });
  assert.ok(lines.includes("Plan limits: 5h 12%"), lines.join("\n"));
  assert.ok(lines.includes(`--7 days: no current reading${TEXT3}`), lines.join("\n"));
  assert.ok(!lines.join("\n").includes("96%"));
  assert.ok(!lines.join("\n").includes("may not last"));
});

test("a reset at this very moment is over, one a second ahead is not", () => {
  assert.ok(
    menu(limits(five(92, "2026-12-02T08:00:00.000Z"))).includes(`Plan limits: no current reading${TEXT3}`),
  );
  assert.ok(menu(limits(five(92, "2026-12-02T08:00:01.000Z"))).includes("Plan limits: 5h 92%"));
});

test("the title says n/a for a window that is over, alone and beside the other one", () => {
  const over = limits(five(92, "2026-12-02T03:00:00.000Z"), week(40, "2026-12-04T12:00:00.000Z"));
  assert.ok((menu(over, { title: "limit5h" })[0] ?? "").startsWith("limit n/a |"));
  assert.ok((menu(over, { title: "limit5h", second: "limit7d" })[0] ?? "").startsWith("5h n/a · 7d 40% |"));
});

test("with every window over the menu says so, in the plan limits line and in Settings", () => {
  const lines = menu(limits(five(92, "2026-12-02T03:00:00.000Z"), week(96, "2026-12-02T06:00:00.000Z")));
  assert.ok(lines.includes(`Plan limits: no current reading${TEXT3}`), lines.join("\n"));
  assert.ok(lines.includes(`--Limits: no current reading${TEXT3}`), lines.join("\n"));
  assert.ok(!/9[26]%/.test(lines.join("\n")));
});

test("the status line's last word about a window that is over does not come back", () => {
  const lines = menu(limits(week(40, "2026-12-04T12:00:00.000Z")), {
    title: "limit5h",
    spool: {
      five_hour: {
        at: "2026-12-02T07:59:00.000Z",
        used_pct: 92,
        resets_at: seconds("2026-12-02T03:00:00.000Z"),
      },
    },
  });
  assert.ok(lines.includes("Plan limits: 7d 40%"), lines.join("\n"));
  assert.ok(!lines.join("\n").includes("92%"));
});

test("a fresh status-line reading takes the place of a window that is over", () => {
  const lines = menu(limits(five(92, "2026-12-02T03:00:00.000Z")), {
    spool: {
      five_hour: {
        at: "2026-12-02T07:59:00.000Z",
        used_pct: 4,
        resets_at: seconds("2026-12-02T12:00:00.000Z"),
      },
    },
  });
  assert.ok(lines.includes("Plan limits: 5h 4%"), lines.join("\n"));
});

test("a status-line reading whose reset cannot be one is passed over: the figures of status.json stand", () => {
  for (const resets_at of [1e20, 1e300, -1, 0, Date.parse("2026-12-04T12:00:00.000Z"), "soon"]) {
    const lines = menu(limits(week(40, "2026-12-04T12:00:00.000Z")), {
      spool: { seven_day: { at: "2026-12-02T07:59:00.000Z", used_pct: 12, resets_at } },
    });
    assert.ok(lines.includes("Plan limits: 7d 40%"), `${resets_at}: ${lines.join("\n")}`);
  }
});

test("a reading that names no reset is shown, as the store shows it", () => {
  assert.ok(menu(limits(five(12, null))).includes("Plan limits: 5h 12%"));
});

test("a model's own weekly limit has its row, under the name of the model", () => {
  const scoped = (window: string, utilization: number) => ({
    window,
    utilization,
    resetsAt: "2026-12-04T12:00:00.000Z",
  });
  const lines = menu(
    limits(
      week(40, "2026-12-04T12:00:00.000Z"),
      scoped("seven_day_fable", 71),
      scoped("seven_day_big_model", 5),
      scoped("seven_day_opus", 9),
    ),
  );
  assert.ok(lines.includes(`--7 days Fable: 71% · resets in 2d${TEXT3}`), lines.join("\n"));
  assert.ok(lines.includes(`--7 days Big model: 5% · resets in 2d${TEXT3}`), lines.join("\n"));
  assert.ok(lines.includes(`--7 days Opus: 9% · resets in 2d${TEXT3}`), lines.join("\n"));
});

test("a scoped window whose name is no plain word is left out", () => {
  const odd = { window: "seven_day_x | bash=/bin/rm", utilization: 5, resetsAt: null };
  assert.ok(
    !menu(limits(week(40, null), odd))
      .join("\n")
      .includes("/bin/rm"),
  );
});
