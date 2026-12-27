import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProgram } from "./plugin-program.js";

const RED = " | color=#C0473D,#E08C82";
const TEXT3 = " | color=#5C574F,#A8A29A";
const program = loadProgram();

function menu(extra: Record<string, unknown>, show = ["prompts", "requests", "tokens", "limits"]): string[] {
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
    display: {
      title: { metric: "cost", window: "today", second: null },
      windows: ["today", "last7", "last30"],
      show,
      tokens: "output",
    },
    warnings: [],
    ...extra,
  };
  const argv = [
    JSON.stringify(status),
    "2026-12-01T12:05:00Z",
    "501",
    "com.corlecti.meter",
    "10800",
    "1",
    "1",
    "/x/log",
  ];
  return program.run(argv).split("\n");
}

const CURRENT = {
  fetchedAt: "2026-12-01T12:00:00.000Z",
  windows: [
    { window: "five_hour", utilization: 12.4, resetsAt: "2026-12-01T15:00:00.000Z" },
    { window: "seven_day", utilization: 63, resetsAt: "2026-12-04T12:05:00.000Z" },
  ],
  problem: null,
};

test("current figures: one line with the 7-day and 5-hour use, each window and its reset in the submenu", () => {
  const lines = menu({ limits: CURRENT });
  assert.ok(lines.includes("Plan limits: 7d 63% · 5h 12%"), lines.join("\n"));
  assert.ok(lines.includes(`--5 hours: 12% · resets in 2h${TEXT3}`));
  assert.ok(lines.includes(`--7 days: 63% · resets in 3d${TEXT3}`));
  assert.ok(lines.includes(`--Fetched 5m ago${TEXT3}`));
  assert.equal(lines[0]?.endsWith(RED), false);
});

test("a problem: a red line with the reason and the time since, and the last figures marked with their age", () => {
  const lines = menu({
    limits: { ...CURRENT, problem: { reason: "HTTP 401", since: "2026-12-01T09:05:00.000Z" } },
  });
  assert.ok(lines.includes(`Plan limits: HTTP 401 since 1 Dec 09:05${RED}`), lines.join("\n"));
  assert.ok(lines.includes(`Plan limits: 7d 63% · 5h 12% (as of 5m ago)${TEXT3}`));
});

test("a problem is shown even when the figures are switched off in Display", () => {
  const lines = menu(
    {
      limits: {
        ...CURRENT,
        problem: { reason: "token expired — open Claude Code", since: "2026-12-01T09:05:00.000Z" },
      },
    },
    ["prompts"],
  );
  assert.ok(lines.includes(`Plan limits: token expired — open Claude Code since 1 Dec 09:05${RED}`));
  assert.equal(
    lines.some((line) => line.startsWith("Plan limits: 7d")),
    false,
  );
});

test("the figures follow the show item: off, no figure line; the Display row is there and unchecked", () => {
  const lines = menu({ limits: CURRENT }, ["prompts"]);
  assert.equal(
    lines.some((line) => line.startsWith("Plan limits")),
    false,
  );
  assert.ok(lines.some((line) => line.startsWith("----Plan limits | bash=")));
});

test("without limits in the file (module off): no limits line and no Display row, the menu as before", () => {
  const lines = menu({}, ["prompts", "requests", "tokens"]);
  assert.equal(
    lines.some((line) => line.includes("Plan limits")),
    false,
  );
});

test("a reason with a pipe cannot add SwiftBar parameters", () => {
  const lines = menu({
    limits: { ...CURRENT, problem: { reason: "x | bash=/bin/rm", since: "2026-12-01T09:05:00.000Z" } },
  });
  const line = lines.find((l) => l.startsWith("Plan limits: x"));
  assert.ok(line !== undefined);
  assert.equal(line.split("|").length, 2, line);
});

test("an unknown window or a figure that is not a number is left out", () => {
  const lines = menu({
    limits: {
      fetchedAt: "2026-12-01T12:00:00.000Z",
      windows: [
        { window: "seven_day", utilization: "63", resetsAt: null },
        { window: "five_hour", utilization: 12, resetsAt: null },
        { window: "iguana_necktie", utilization: 5, resetsAt: null },
      ],
      problem: null,
    },
  });
  assert.ok(lines.includes("Plan limits: 5h 12%"), lines.join("\n"));
  assert.ok(lines.includes(`--5 hours: 12%${TEXT3}`));
  assert.equal(
    lines.some((line) => line.includes("iguana")),
    false,
  );
});

test("figures older than 2 hours with no problem are marked with their age, never as current", () => {
  const lines = menu({ limits: { ...CURRENT, fetchedAt: "2026-12-01T09:00:00.000Z" } });
  assert.ok(lines.includes(`Plan limits: 7d 63% · 5h 12% (as of 3h ago)${TEXT3}`), lines.join("\n"));
});

test("figures exactly 2 hours old are still current", () => {
  const lines = menu({ limits: { ...CURRENT, fetchedAt: "2026-12-01T10:05:00.000Z" } });
  assert.ok(lines.includes("Plan limits: 7d 63% · 5h 12%"), lines.join("\n"));
});

function titleWith(
  title: { metric: string; window: string; second: string | null },
  limits: unknown,
): string {
  return lineWith(title, limits)
    .replace(RED, "")
    .replace(/( \|)? templateImage=[A-Za-z0-9+/=]+$/, "");
}

function lineWith(title: { metric: string; window: string; second: string | null }, limits: unknown): string {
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
    display: { title, windows: ["today", "last7", "last30"], show: ["prompts"], tokens: "output" },
    warnings: [],
    ...(limits === undefined ? {} : { limits }),
  };
  const argv = [
    JSON.stringify(status),
    "2026-12-01T12:05:00Z",
    "501",
    "com.corlecti.meter",
    "10800",
    "1",
    "1",
    "/x/log",
  ];
  return program.run(argv).split("\n")[0] as string;
}

test("title: a title of limit figures only carries the stacked MTR icon; a title with a cost does not", () => {
  assert.match(
    lineWith({ metric: "limit7d", window: "today", second: null }, CURRENT),
    /^63% \| templateImage=[A-Za-z0-9+/=]+$/,
  );
  assert.match(
    lineWith({ metric: "limit7d", window: "today", second: "limit5h" }, CURRENT),
    /templateImage=/,
  );
  assert.doesNotMatch(
    lineWith({ metric: "cost", window: "last7", second: "limit7d" }, CURRENT),
    /templateImage=/,
  );
});

test("title: a single limit figure is the bare percent, with no period word and no label", () => {
  assert.equal(titleWith({ metric: "limit7d", window: "today", second: null }, CURRENT), "63%");
});

test("title: the 5-hour limit used", () => {
  assert.equal(titleWith({ metric: "limit5h", window: "today", second: null }, CURRENT), "12%");
});

test("title: a limit beside a cost, the period word follows the cost whatever the order", () => {
  assert.equal(
    titleWith({ metric: "cost", window: "last7", second: "limit7d" }, CURRENT),
    "≈ $14 API 7d · 63%",
  );
  assert.equal(
    titleWith({ metric: "limit7d", window: "last7", second: "cost" }, CURRENT),
    "63% · ≈ $14 API 7d",
  );
});

test("title: no limits module is n/a, never 0", () => {
  assert.equal(titleWith({ metric: "limit7d", window: "today", second: null }, undefined), "limit n/a");
});

test("title: a limit figure older than two hours says so", () => {
  const old = { ...CURRENT, fetchedAt: "2026-12-01T08:00:00.000Z" };
  assert.equal(titleWith({ metric: "limit7d", window: "today", second: null }, old), "63% (old)");
});

test("Menu bar offers the limit figures while the limits module is on, and not otherwise", () => {
  const on = menu({ limits: CURRENT });
  assert.ok(
    on.some((line) => line.startsWith("--Plan limit used · 7 days |")),
    on.join("\n"),
  );
  assert.ok(on.some((line) => line.startsWith("--Plan limit used · 5 hours |")));
  const off = menu({});
  assert.equal(
    off.some((line) => line.includes("Plan limit used")),
    false,
  );
});

test("a title of a limit figure only leaves the period rows without a click", () => {
  const lines = (() => {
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
      limits: CURRENT,
      display: {
        title: { metric: "limit7d", window: "today", second: null },
        windows: ["today"],
        show: ["prompts"],
        tokens: "output",
      },
      warnings: [],
    };
    const argv = [
      JSON.stringify(status),
      "2026-12-01T12:05:00Z",
      "501",
      "com.corlecti.meter",
      "10800",
      "1",
      "1",
      "/x/log",
    ];
    return program.run(argv).split("\n");
  })();
  const at = lines.indexOf("Menu bar ›");
  assert.equal(lines[at + 2], `--Today${" | color=#7A7570,#837E75"} checked=true`);
  assert.equal(lines[at + 3], `--7 days | color=#7A7570,#837E75`);
});

test("title: both limits together are labelled, so they can be told apart", () => {
  assert.equal(
    titleWith({ metric: "limit7d", window: "today", second: "limit5h" }, CURRENT),
    "7d 63% · 5h 12%",
  );
});
