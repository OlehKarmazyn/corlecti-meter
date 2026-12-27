import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { readSnapshot, windowCost } from "../../src/rollup/read.js";
import { explainWindow, type FiveHourWindow, fiveHourWindows, listWindows } from "../../src/rollup/window.js";
import {
  insertEvents,
  openStore,
  type RequestInput,
  type SessionInput,
  type Store,
  setMeta,
  upsertRequests,
  upsertSession,
} from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";

// Where a 5-hour window went. The window of these tests resets at 15:00 on 2026-12-01, so it began at 10:00; a million input
// tokens of claude-opus-5-5 cost $4.

const NAMING = { timezone: "UTC", aliases: {}, groups: {} };
const NOW = { now: "2026-12-01T16:00:00.000Z", home: "/Users/you" };
const PLAN = { tier: null, name: null, origin: null } as never;

function newStore(): Store {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-window-")), "m.db"));
  ensurePricingVersion(store);
  return store;
}

let made = 0;
/** One request at `time`: `millions` of input tokens. */
function request(
  session: string,
  time: string,
  millions: number,
  more: Partial<RequestInput> = {},
): RequestInput {
  made += 1;
  return {
    tsUtc: `2026-12-01T${time}:00.000Z`,
    tool: "claude_code",
    sessionId: session,
    model: "claude-opus-5-5",
    messageId: `msg_${made}`,
    requestKey: `req_${made}`,
    input: millions * 1_000_000,
    projectRoot: "/work/app",
    cwd: "/work/app",
    ...more,
  };
}

function session(store: Store, sessionId: string, more: Partial<SessionInput>): void {
  upsertSession(store, { sessionId, tool: "claude_code", projectRoot: "/work/app", ...more });
}

function read(
  store: Store,
  readings: [string, number][],
  more: { resets?: string; source?: string } = {},
): void {
  writeLimitReadings(
    store,
    readings.map(([time, pct]) => ({
      at: `2026-12-01T${time}.000Z`,
      window: "five_hour",
      utilization: pct,
      resetsAt: more.resets ?? "2026-12-01T15:00:00.000Z",
      source: (more.source ?? "manual") as "manual",
    })),
    PLAN,
  );
}

function startedBy(store: Store, child: string, parent: string, via = "subprocess"): void {
  insertEvents(store, [
    {
      type: "started_by",
      tsUtc: "2026-12-01T10:00:00.000Z",
      sessionId: child,
      payload: { parentSessionId: parent, via },
    },
  ]);
}

const newest = (store: Store): FiveHourWindow => fiveHourWindows(store)[0] as FiveHourWindow;
const explain = (store: Store, now = NOW) => explainWindow(store, NAMING, newest(store), now);

test("a window runs the five hours before its reset; a reset that moves by a second is the same window", () => {
  const store = newStore();
  read(store, [["10:10:00", 5]]);
  read(store, [["10:20:00", 9]], { resets: "2026-12-01T14:59:59.000Z" });
  read(store, [["16:00:00", 1]], { resets: "2026-12-01T20:30:00.000Z" });
  const windows = fiveHourWindows(store);
  assert.deepEqual(
    windows.map((w) => [w.startsAt, w.resetsAt, w.readings.length]),
    [
      ["2026-12-01T15:30:00.000Z", "2026-12-01T20:30:00.000Z", 1],
      ["2026-12-01T10:00:00.000Z", "2026-12-01T15:00:00.000Z", 2],
    ],
  );
});

test("a reading from after the reset, left by an idle session, belongs to no window", () => {
  const store = newStore();
  read(store, [["15:20:00", 44]]);
  assert.deepEqual(fiveHourWindows(store), []);
});

test("the points are shared by cost, a session and everything it started count together", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:05", 1),
    request("run-1", "10:10", 2),
    request("run-2", "10:15", 4),
    request("other", "10:20", 1, { projectRoot: "/work/shop", cwd: "/work/shop" }),
  ]);
  session(store, "top", { firstTs: "2026-12-01T09:40:00.000Z", lastTs: "2026-12-01T10:05:00.000Z" });
  startedBy(store, "run-1", "top");
  startedBy(store, "run-2", "run-1");
  read(store, [["11:00:00", 40]]);
  const { families, window, totals } = explain(store);
  assert.equal(window.used_points, 40);
  assert.deepEqual(
    families.map((f) => [f.session_id, f.project, f.points, f.share_pct, f.cost_usd, f.sessions.length]),
    [
      ["top", "app", 35, 87.5, 28, 3],
      ["other", "shop", 5, 12.5, 4, 1],
    ],
  );
  assert.equal(families[0]?.started_at, "2026-12-01T09:40:00.000Z");
  assert.deepEqual(
    families[0]?.sessions.map((s) => [s.session_id, s.points, s.cost_usd, s.started_by]),
    [
      ["run-2", 20, 16, { session_id: "run-1", via: "subprocess" }],
      ["run-1", 10, 8, { session_id: "top", via: "subprocess" }],
      ["top", 5, 4, null],
    ],
  );
  assert.deepEqual(totals, {
    cost_usd: 32,
    cost_without_points_usd: 0,
    requests: 4,
    sessions: 4,
    unpriced_tokens: 0,
  });
});

test("a root that did nothing in the window still names the family", () => {
  const store = newStore();
  upsertRequests(store, [request("top", "08:00", 9), request("run", "10:10", 1)]);
  session(store, "top", { projectRoot: "/work/base", firstTs: "2026-12-01T08:00:00.000Z" });
  startedBy(store, "run", "top");
  read(store, [["11:00:00", 10]]);
  const { families } = explain(store);
  assert.deepEqual(
    families.map((f) => [f.session_id, f.project, f.cost_usd, f.sessions.map((s) => s.session_id)]),
    [["top", "base", 4, ["run"]]],
  );
});

test("sub-agents and the main thread are told apart, and the two caches", () => {
  const store = newStore();
  upsertRequests(store, [
    request("s", "10:05", 1, { cacheW1h: 1000 }),
    request("s", "10:05", 3, { agentId: "a1", cacheW5m: 500 }),
  ]);
  read(store, [["11:00:00", 16]]);
  const [family] = explain(store).families;
  // $4 of input and 1 000 tokens of the 1-hour cache; $12 of input and 500 tokens of the 5-minute cache
  assert.equal(family?.cost_usd, 16.01);
  assert.equal(family?.subagent_cost_usd, 12);
  assert.equal(family?.cache_write_1h, 1000);
  assert.equal(family?.cache_write_5m, 500);
});

test("the steps say when it burned and who burned it; their points add up to the used ones", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("b", "10:15", 5), request("a", "10:15", 1)]);
  read(store, [
    ["10:10:10", 7],
    ["10:20:05", 26.4],
    ["10:30:00", 26.4],
  ]);
  const { steps, window } = explain(store);
  assert.deepEqual(steps, [
    {
      from: "2026-12-01T10:00:00.000Z",
      to: "2026-12-01T10:10:00.000Z",
      points: 7,
      cost_usd: 4,
      top_session_id: "a",
    },
    {
      from: "2026-12-01T10:10:00.000Z",
      to: "2026-12-01T10:20:00.000Z",
      points: 19.4,
      cost_usd: 24,
      top_session_id: "b",
    },
    {
      from: "2026-12-01T10:20:00.000Z",
      to: "2026-12-01T10:30:00.000Z",
      points: 0,
      cost_usd: 0,
      top_session_id: null,
    },
  ]);
  assert.equal(window.used_points, 26.4);
});

test("points given back count as used, and are named", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("a", "11:30", 1)]);
  read(store, [
    ["10:10:00", 80],
    ["11:00:00", 20],
    ["12:00:00", 35],
  ]);
  const { window, steps, families } = explain(store);
  assert.equal(window.used_points, 95);
  assert.equal(window.given_back_points, 60);
  assert.deepEqual(
    steps.map((s) => s.points),
    [80, 0, 15],
  );
  assert.equal(families[0]?.points, 95);
});

test("an idle session's lower figure in the status line gives nothing back", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1)]);
  read(
    store,
    [
      ["10:10:00", 10],
      ["10:20:00", 25],
      ["10:30:00", 60],
      ["10:31:00", 10],
      ["10:32:00", 25],
      ["10:40:00", 62],
      ["10:50:00", 64],
    ],
    { source: "statusline" },
  );
  const { window, steps } = explain(store);
  assert.equal(window.used_points, 64);
  assert.equal(window.given_back_points, 0);
  assert.deepEqual(
    steps.map((s) => s.points),
    [10, 15, 35, 2, 2],
  );
});

test("cost after the newest reading has no points, and is named", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("b", "12:30", 2)]);
  read(store, [["11:00:00", 10]]);
  const { families, totals } = explain(store);
  assert.deepEqual(
    families.map((f) => [f.session_id, f.points, f.cost_usd]),
    [
      ["a", 10, 4],
      ["b", null, 8],
    ],
  );
  assert.equal(totals.cost_usd, 12);
  assert.equal(totals.cost_without_points_usd, 8);
});

test("a session is null in points and share only when nothing of it was measured; a small measured part is 0", () => {
  const store = newStore();
  upsertRequests(store, [
    request("big", "10:05", 5),
    request("small", "10:06", 0.001),
    request("late", "12:30", 2),
    request("both", "10:07", 1),
    request("both", "12:31", 1),
    request("late-run", "12:32", 1),
  ]);
  startedBy(store, "late-run", "both");
  read(store, [["11:00:00", 10]]);
  const { families } = explain(store);
  assert.deepEqual(
    families.map((f) => [f.session_id, f.points, f.share_pct]),
    [
      ["big", 8.3, 83.3],
      ["both", 1.7, 16.7],
      ["small", 0, 0],
      ["late", null, null],
    ],
  );
  assert.deepEqual(
    families[1]?.sessions.map((s) => [s.session_id, s.points, s.share_pct, s.cost_usd]),
    [
      ["both", 1.7, 16.7, 8],
      ["late-run", null, null, 4],
    ],
  );
});

test("work after 100% (extra usage) takes no part of the points", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("b", "12:30", 9)]);
  read(store, [
    ["11:00:00", 100],
    ["13:00:00", 100],
  ]);
  const { families, window, totals } = explain(store);
  assert.equal(window.full_at, "2026-12-01T11:00:00.000Z");
  assert.equal(window.read_at, "2026-12-01T13:00:00.000Z");
  assert.deepEqual(
    families.map((f) => [f.session_id, f.points]),
    [
      ["a", 100],
      ["b", null],
    ],
  );
  assert.equal(totals.cost_without_points_usd, 36);
});

test("a running window ends now, and says so", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("later", "12:30", 9)]);
  read(store, [["11:00:00", 10]]);
  const { window, totals } = explain(store, { now: "2026-12-01T11:30:00.000Z", home: "/Users/you" });
  assert.equal(window.running, true);
  assert.equal(totals.cost_usd, 4);
  assert.equal(explain(store).window.running, false);
});

test("a request in the minute of the reset is of the next window", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:00", 1), request("b", "15:00", 1), request("c", "09:59", 1)]);
  read(store, [["11:00:00", 10]]);
  assert.deepEqual(
    explain(store).families.map((f) => f.session_id),
    ["a"],
  );
});

test("a model without a price has its tokens named and no cost, never $0", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("b", "10:06", 2, { model: "some-new-model" })]);
  read(store, [["11:00:00", 10]]);
  const { families, totals } = explain(store);
  const b = families.find((f) => f.session_id === "b");
  assert.deepEqual([b?.points, b?.share_pct, b?.cost_usd, b?.unpriced_tokens], [null, null, null, 2_000_000]);
  assert.equal(totals.unpriced_tokens, 2_000_000);
  assert.equal(families.find((f) => f.session_id === "a")?.points, 10);
});

test("points without any work Meter knows: no family, and the points stay", () => {
  const store = newStore();
  read(store, [["11:00:00", 30]]);
  const { families, window, totals } = explain(store);
  assert.deepEqual(families, []);
  assert.equal(window.used_points, 30);
  assert.equal(totals.cost_usd, 0);
});

test("the parts add up to the tenth of a point and to the cent, and the cost is the one of windowCost", () => {
  const store = newStore();
  const sessions = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"];
  upsertRequests(
    store,
    sessions.flatMap((s, i) => [
      request(s, `10:0${i}`, 0.0333 * (i + 1)),
      request(s, `10:1${i}`, 0.0177, { agentId: "x", model: "claude-sonnet-5-5" }),
    ]),
  );
  // Claude Code's own figure of a session covers requests before the window as well
  upsertRequests(store, [request("s1", "09:00", 0.5)]);
  session(store, "s1", {
    firstTs: "2026-12-01T09:00:00.000Z",
    lastTs: "2026-12-01T10:10:00.000Z",
    ccCostUsd: 3.21,
    ccModelUsage: JSON.stringify({
      "claude-opus-5-5": { costUSD: 3 },
      "claude-haiku-5-5": { costUSD: 0.21 },
    }),
  });
  startedBy(store, "s3", "s2");
  startedBy(store, "s4", "s2");
  read(store, [["11:00:00", 33.3]]);
  const { families, totals } = explain(store);
  const tenths = (list: { points: number | null }[]) =>
    list.reduce((a, x) => a + Math.round((x.points ?? 0) * 10), 0);
  const cents = (list: { cost_usd: number | null }[]) =>
    list.reduce((a, x) => a + Math.round((x.cost_usd ?? 0) * 100), 0);
  assert.equal(tenths(families), 333);
  assert.equal(cents(families), Math.round((totals.cost_usd ?? 0) * 100));
  for (const family of families) {
    assert.equal(tenths(family.sessions), Math.round((family.points ?? 0) * 10));
    assert.equal(cents(family.sessions), Math.round((family.cost_usd ?? 0) * 100));
  }
  const same = windowCost(store, readSnapshot(store, "UTC"), {
    from: "2026-12-01T10:00:00.000Z",
    to: "2026-12-01T14:59:00.000Z",
  });
  assert.equal(totals.cost_usd, Math.round(same.costUsd * 100) / 100);
});

test("the list has the newest windows with their heaviest session", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("b", "10:06", 3)]);
  read(store, [["11:00:00", 40]]);
  read(store, [["16:00:00", 1]], { resets: "2026-12-01T20:30:00.000Z" });
  const { windows } = listWindows(store, NAMING, fiveHourWindows(store), NOW);
  assert.deepEqual(
    windows.map((w) => [
      w.starts_at,
      w.used_points,
      w.cost_usd,
      w.top?.session_id ?? null,
      w.top?.points ?? null,
    ]),
    [
      ["2026-12-01T15:30:00.000Z", 1, 0, null, null],
      ["2026-12-01T10:00:00.000Z", 40, 16, "b", 30],
    ],
  );
});

test("a step is about ten minutes: readings a minute apart are joined, and the family with the most in all of it is named", () => {
  const store = newStore();
  upsertRequests(store, [
    request("a", "10:01", 1),
    request("b", "10:03", 0.6),
    request("b", "10:05", 0.6),
    request("b", "10:07", 0.6),
  ]);
  read(
    store,
    [
      ["10:02:00", 4],
      ["10:04:00", 6],
      ["10:06:00", 8],
      ["10:08:00", 10],
      ["10:12:00", 11],
    ],
    { source: "statusline" },
  );
  assert.deepEqual(explain(store).steps, [
    {
      from: "2026-12-01T10:00:00.000Z",
      to: "2026-12-01T10:08:00.000Z",
      points: 10,
      cost_usd: 11.2,
      top_session_id: "b",
    },
    {
      from: "2026-12-01T10:08:00.000Z",
      to: "2026-12-01T10:12:00.000Z",
      points: 1,
      cost_usd: 0,
      top_session_id: null,
    },
  ]);
});

test("points used while Meter saw no work are named, and no session gets them", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:25", 1)]);
  read(store, [
    ["10:10:00", 60],
    ["10:20:00", 60],
    ["10:30:00", 61],
  ]);
  const { window, families } = explain(store);
  assert.equal(window.used_points, 61);
  assert.equal(window.unseen_points, 60);
  assert.deepEqual(
    families.map((f) => [f.session_id, f.points, f.share_pct]),
    [["a", 1, 100]],
  );
});

test("a reading that comes a little after the work is no sign of other use", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:09", 1)]);
  read(store, [
    ["10:10:00", 5],
    ["10:20:00", 7],
  ]);
  const { window, families } = explain(store);
  assert.equal(window.unseen_points, 0);
  assert.equal(families[0]?.points, 7);
});

test("work done at 100% has no points, also when points are given back later", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:30", 1), request("extra", "11:30", 3), request("a", "12:30", 1)]);
  read(store, [
    ["11:00:00", 100],
    ["12:00:00", 30],
    ["13:00:00", 60],
  ]);
  const { window, families, totals } = explain(store);
  assert.equal(window.used_points, 130);
  assert.equal(totals.cost_without_points_usd, 12);
  assert.deepEqual(
    families.map((f) => [f.session_id, f.points]),
    [
      ["a", 130],
      ["extra", null],
    ],
  );
});

test("nothing with a price: every cost is null, never 0", () => {
  const store = newStore();
  upsertRequests(store, [
    request("a", "10:05", 1, { model: "some-new-model" }),
    request("a", "10:05", 1, { model: "some-new-model", agentId: "x" }),
  ]);
  read(store, [["11:00:00", 10]]);
  const { families, steps, totals } = explain(store);
  assert.equal(totals.cost_usd, null);
  assert.deepEqual([families[0]?.cost_usd, families[0]?.subagent_cost_usd], [null, null]);
  assert.equal(steps[0]?.cost_usd, null);
  assert.equal(listWindows(store, NAMING, fiveHourWindows(store), NOW).windows[0]?.cost_usd, null);
});

test("a reset that moves by minutes is the same window, up to its latest reset", () => {
  const store = newStore();
  read(store, [["11:00:00", 10]]);
  read(store, [["12:00:00", 20]], { resets: "2026-12-01T15:03:00.000Z" });
  assert.deepEqual(
    fiveHourWindows(store).map((w) => [w.startsAt, w.readings.length]),
    [["2026-12-01T10:03:00.000Z", 2]],
  );
});

const spanOf = (w: FiveHourWindow) => [
  w.startsAt.slice(11, 16),
  w.resetsAt.slice(11, 16),
  w.readings.map((r) => r.pct),
];

test("a limit reset before its time ends its window there: the work after it is the next window's alone", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:30", 1), request("b", "12:30", 2)]);
  read(store, [["11:00:00", 40]]);
  read(store, [["11:59:20", 74]]);
  read(store, [["12:40:00", 6]], { resets: "2026-12-01T17:00:00.000Z" });
  // an idle session still prints the window that is over
  read(store, [["12:50:00", 74]], { source: "statusline" });
  assert.deepEqual(fiveHourWindows(store).map(spanOf), [
    ["12:00", "17:00", [6]],
    ["10:00", "12:00", [40, 74]],
  ]);
  const { windows } = listWindows(store, NAMING, fiveHourWindows(store), NOW);
  assert.deepEqual(
    windows.map((w) => [w.used_points, w.cost_usd]),
    [
      [6, 8],
      [74, 4],
    ],
  );
});

test("a window named from a little before the last reading of the old one begins after that reading", () => {
  const store = newStore();
  read(store, [["11:00:00", 40]]);
  read(store, [["12:04:20", 80]]);
  read(store, [["12:10:00", 1]], { resets: "2026-12-01T17:00:00.000Z" });
  assert.deepEqual(fiveHourWindows(store).map(spanOf), [
    ["12:05", "17:00", [1]],
    ["10:00", "12:05", [40, 80]],
  ]);
});

test("a limit reset in the first hour of its window begins another one, though the two resets are near", () => {
  const store = newStore();
  read(store, [["10:10:00", 12]]);
  read(store, [["10:28:00", 40]]);
  read(store, [["10:40:00", 2]], { resets: "2026-12-01T15:30:00.000Z" });
  read(store, [["10:50:00", 5]], { resets: "2026-12-01T15:30:00.000Z" });
  read(store, [["10:55:00", 40]], { source: "statusline" });
  assert.deepEqual(fiveHourWindows(store).map(spanOf), [
    ["10:30", "15:30", [2, 5]],
    ["10:00", "10:30", [12, 40]],
  ]);
});

/** The logs were last read, to the end, at `time`. */
function logsRead(store: Store, time: string): void {
  setMeta(store, "last_ingest_at", `2026-12-01T${time}.000Z`);
}

test("use after the logs were last read is not known yet: no session gets it and it is not unseen", () => {
  const store = newStore();
  upsertRequests(store, [request("old", "10:05", 1), request("old", "10:55", 1)]);
  read(store, [
    ["10:10:00", 4],
    ["10:58:00", 6],
    ["11:03:00", 20],
    ["11:13:00", 38],
  ]);
  logsRead(store, "10:58:00");
  const { window, families, steps, totals } = explain(store);
  assert.deepEqual(
    [window.used_points, window.not_read_points, window.unseen_points, window.logs_read_at],
    [38, 32, 0, "2026-12-01T10:58:00.000Z"],
  );
  assert.equal(window.not_read_from, "2026-12-01T10:58:00.000Z");
  assert.deepEqual(
    families.map((f) => [f.session_id, f.points]),
    [["old", 6]],
  );
  assert.equal(totals.cost_without_points_usd, 0);
  // what such a step cost is not known, so it is not $0
  assert.deepEqual(
    steps.map((s) => [s.to.slice(11, 16), s.points, s.cost_usd]),
    [
      ["10:10", 4, 4],
      ["10:58", 2, 4],
      ["11:13", 32, null],
    ],
  );
});

test("the reading that comes with a read of the logs is explained by it", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1)]);
  read(store, [["10:11:30", 5]]);
  logsRead(store, "10:10:00");
  const { window, families } = explain(store);
  assert.deepEqual([window.not_read_points, window.not_read_from, families[0]?.points], [0, null, 5]);
});

test("logs last read before the window began: nothing of it is known yet", () => {
  const store = newStore();
  read(store, [["10:20:00", 12]]);
  logsRead(store, "09:00:00");
  const { window, families } = explain(store);
  assert.deepEqual([window.used_points, window.not_read_points, window.unseen_points], [12, 12, 0]);
  assert.equal(window.not_read_from, "2026-12-01T10:00:00.000Z");
  assert.deepEqual(families, []);
});

test("work logged between the last reading that is explained and the read of the logs has a cost and no percent yet", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("a", "10:15", 2)]);
  read(store, [
    ["10:10:00", 5],
    ["10:30:00", 25],
  ]);
  logsRead(store, "10:20:00");
  const { window, families, totals } = explain(store);
  assert.deepEqual([window.not_read_points, families[0]?.points, families[0]?.cost_usd], [20, 5, 12]);
  assert.equal(totals.cost_without_points_usd, 8);
});

test("logs that are not read at all, by the config, are never waited for", () => {
  const store = newStore();
  read(store, [["11:00:00", 12]]);
  logsRead(store, "09:00:00");
  const config = { ...NAMING, sources: { claudeCode: { enabled: false } } };
  const { window } = explainWindow(store, config, newest(store), NOW);
  assert.deepEqual([window.not_read_points, window.unseen_points], [0, 12]);
});

test("a year of readings is cut into its windows at once", () => {
  const store = newStore();
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  const five = 5 * 3_600_000;
  const readings = Array.from({ length: 100_000 }, (_, i) => {
    const at = start + i * 180_000;
    return {
      at: new Date(at).toISOString(),
      window: "five_hour",
      utilization: i % 100,
      resetsAt: new Date(start + (Math.floor((at - start) / five) + 1) * five).toISOString(),
      source: "statusline" as const,
    };
  });
  writeLimitReadings(store, readings, PLAN);
  const began = performance.now();
  const windows = fiveHourWindows(store);
  const took = performance.now() - began;
  assert.equal(windows.length, 1000);
  assert.equal(windows[0]?.readings.length, 100);
  assert.ok(took < 2000, `${Math.round(took)} ms`);
});

test("two windows whose readings are mixed stay two", () => {
  const store = newStore();
  read(store, [["11:00:00", 10]], { resets: "2026-12-01T15:00:00.000Z" });
  read(store, [["11:10:00", 3]], { resets: "2026-12-01T18:00:00.000Z" });
  read(store, [["11:20:00", 20]], { resets: "2026-12-01T15:00:00.000Z" });
  assert.deepEqual(
    fiveHourWindows(store).map((w) => [w.resetsAt.slice(11, 16), w.readings.map((r) => r.pct)]),
    [
      ["18:00", [3]],
      ["15:00", [10, 20]],
    ],
  );
});

test("only the commands about sessions and the local page read what is known of single sessions, and only the commands the names", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".ts"),
  );
  const readers = (module: string) =>
    files.filter((file) => readFileSync(join("src", file), "utf8").includes(module)).sort();
  assert.deepEqual(readers("rollup/window.js"), ["cli/window.ts", "sinks/dashboard/local.ts"]);
  assert.deepEqual(readers("store/window.js"), ["cli/waiting.ts", "rollup/session.ts", "rollup/window.ts"]);
  assert.deepEqual(readers("/families.js"), [
    "cli/waiting.ts",
    "hook/run.ts",
    "rollup/session-list.ts",
    "rollup/session.ts",
    "rollup/window.ts",
    "store/session.ts",
  ]);
  assert.deepEqual(readers("/title.js"), [
    "cli/query.ts",
    "cli/session.ts",
    "cli/window.ts",
    "sources/claude-code/detail.ts",
    "sources/claude-code/live.ts",
  ]);
  assert.deepEqual(readers("/detail.js"), ["cli/session.ts"]);
  // a neighbour in `rollup/` names it without its folder
  const near = readers('"./session.js"').filter((file) => file.startsWith("rollup/"));
  assert.deepEqual([...readers("rollup/session.js"), ...near].sort(), ["cli/session.ts"]);
  assert.deepEqual(readers("/session-list.js"), ["cli/query.ts"]);
  assert.deepEqual(readers("/window.js"), [
    "cli/index.ts",
    "cli/waiting.ts",
    "cli/window.ts",
    "rollup/limits-back.ts",
    "rollup/session-list.ts",
    "rollup/session.ts",
    "rollup/window.ts",
    "sinks/dashboard/local.ts",
    "sinks/dashboard/web/panels.ts",
    "sinks/dashboard/web/views.ts",
  ]);
});
