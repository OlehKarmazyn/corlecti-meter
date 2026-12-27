import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import type { DashboardData } from "../../src/contract/dashboard.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { whenText } from "../../src/rules/date-text.js";
import { buildLocalData } from "../../src/sinks/dashboard/local.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { openStore, setMeta, upsertRequests } from "../../src/store/index.js";
import { type LimitReading, writeLimitReadings } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import { run, tempEnv } from "../cli/rollup-helpers.js";

// The plan-limit part of the page from readings in a store: the sentence, the card "This limit week" and the curve must all
// be about the week the newest reading belongs to, and about its newest counted reading. Every case is read twice: as the
// local page has it, and as a board gives the same rows.

const HOUR = 3_600_000;

/** `[hour of the week, percent]` of a week that ends at `resetsAt`, as readings of the status line. */
function readings(resetsAt: string, points: readonly (readonly [number, number])[], window = "seven_day") {
  const start = Date.parse(resetsAt) - 168 * HOUR;
  return points.map(([hour, utilization]) => ({
    at: new Date(start + hour * HOUR).toISOString(),
    window,
    utilization,
    resetsAt,
    source: "statusline" as const,
  }));
}

/** A store with these readings. */
function storeOf(rows: readonly LimitReading[]): ReturnType<typeof tempEnv> {
  const env = tempEnv({ timezone: "UTC", limits: { publish: true } });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(
    store,
    ["2026-11-20T10:00:00.000Z", "2026-12-06T10:00:00.000Z", "2026-12-08T10:00:00.000Z"].map((tsUtc) => ({
      tsUtc,
      tool: "claude_code",
      sessionId: `s-${tsUtc}`,
      model: "claude-opus-5-5",
      messageId: `msg_${tsUtc}`,
      requestKey: `req_${tsUtc}`,
      input: 1_000_000,
      output: 0,
      projectRoot: "/work/alpha",
    })),
  );
  writeLimitReadings(store, rows, { tier: null, name: null, origin: null });
  store.close();
  return env;
}

/** The page of a store with these readings, on this Mac and on a board, at `now`. */
function pages(rows: readonly LimitReading[], now: string): Record<"local" | "board", string> {
  return pagesOf(storeOf(rows), now);
}

function pagesOf(env: ReturnType<typeof tempEnv>, now: string): Record<"local" | "board", string> {
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
    const local: DashboardData = {
      ...buildLocalData(reader, config, now, env.dir),
      asOf: { source: "ingest", at: now },
    };
    const { limitWeek: _week, settings: _settings, boards: _boards, folders: _folders, ...table } = local;
    return {
      local: renderPage(model(local)),
      board: renderPage(model({ ...table, asOf: { source: "board", at: now } })),
    };
  } finally {
    reader.close();
  }
}

const plain = (html = ""): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** What the sentence says when the page is made. */
function said(page: string): string {
  const shown = [...page.matchAll(/<div class="verdict[^"]*"([^>]*)>(.*?)<\/div>/gs)].filter(
    (m) => !/ hidden/.test(m[1] ?? ""),
  );
  assert.equal(shown.length, 1);
  return plain(shown[0]?.[2]);
}

/** The card of the week: its range. */
const card = (page: string): string =>
  plain(/data-set-win="week".*?<span class="r">(.*?)<\/span>/s.exec(page)?.[1]);

/** The curve on show: its heading and its week. */
function curve(page: string): string {
  const block = /<div class="week[^"]*" data-week="[^"]*" data-now>.*?<\/nav>/s.exec(page)?.[0];
  return `${plain(/<h3>.*?<\/h3>/.exec(block ?? "")?.[0])}, ${plain(/<span class="wk-label">.*?<\/span>/.exec(block ?? "")?.[0])}`;
}

const both = (all: Record<"local" | "board", string>, read: (page: string) => string): [string, string] => [
  read(all.local),
  read(all.board),
];

test("an idle session that repeats an old figure does not make the reading younger: too old to judge", () => {
  // the week of Thu 3 Dec 20:00 to Thu 10 Dec 20:00; the page is made at hour 89, Mon 7 Dec 13:00
  const reset = "2026-12-10T20:00:00.000Z";
  const idle = Array.from({ length: 12 }, (_, i): [number, number] => [44 + i * 4, 10]);
  const page = pages(readings(reset, [[2, 1], [30, 15], [40, 20], ...idle]), "2026-12-07T13:00:00.000Z");
  const old =
    "The last reading is too old to judge It is from Sat 5 Dec, 12:00: 20% used then. The week resets on Thu 10 Dec, 20:00.";
  assert.deepEqual(both(page, said), [old, old]);
  assert.match(plain(page.local), /Not current: stale since 5 Dec, 12:00/);
});

test("a reset that moved earlier: the week before it gives no forecast for the new one", () => {
  // 30% at hour 96 of the week that ends Thu 10 Dec 20:00; then two readings that name Wed 9 Dec 06:00
  const first = readings("2026-12-10T20:00:00.000Z", [
    [2, 1],
    [96, 30],
  ]);
  const second = readings("2026-12-09T06:00:00.000Z", [
    [142, 88],
    [143, 90],
  ]);
  const page = pages([...first, ...second], "2026-12-08T05:10:00.000Z");
  for (const text of both(page, said)) {
    assert.doesNotMatch(text, /lasts|runs out|pace/);
    assert.match(text, /90% used so far\..* The week resets on Wed 9 Dec, 06:00\./);
  }
  assert.deepEqual(both(page, curve), ["This week, 2 Dec – 9 Dec", "This week, 2 Dec – 9 Dec"]);
  assert.deepEqual(both(page, card), ["2 – 8 Dec", "2 – 8 Dec"]);
});

test("a reset that moved later: the sentence, the card and the curve take the new week", () => {
  // until hour 90 the week ends Thu 10 Dec 20:00, then Mon 14 Dec 20:00
  const first = readings("2026-12-10T20:00:00.000Z", [
    [2, 1],
    [90, 30],
  ]);
  const second = readings("2026-12-14T20:00:00.000Z", [
    [2, 2],
    [12, 4],
  ]);
  const page = pages([...first, ...second], "2026-12-08T08:10:00.000Z");
  for (const text of both(page, said)) assert.match(text, /4% used so far.*resets on Mon 14 Dec, 20:00/);
  assert.deepEqual(both(page, card), ["7 – 8 Dec", "7 – 8 Dec"]);
  assert.deepEqual(both(page, curve), ["This week, 7 Dec – 14 Dec", "This week, 7 Dec – 14 Dec"]);
  // the week left behind is not a second running one
  assert.equal(page.local.match(/ · running/g)?.length, 1);
});

// Every surface must name one week and one hour. The histories below count hours from Thu 3 Dec 2026 20:00, when the first week
// began; a reading is [hour, percent, the hour its reset falls on, its source when it is not the status line].
const BEGAN = "2026-12-03T20:00:00.000Z";
const instant = (hour: number): string => new Date(Date.parse(BEGAN) + hour * HOUR).toISOString();

type Reading = [number, number, number, "manual"?];
interface History {
  name: string;
  readings: Reading[];
  now: number;
  /** the reset of the running week, the hour of its newest counted reading, and the hour the pace leads to 100% in */
  reset: number;
  read: number;
  out: number | null;
  /** what every surface says of the week; null: that its reading is too old */
  says: string | null;
}

const HISTORIES: History[] = [
  {
    name: "the reset does not move",
    readings: [
      [2, 1, 168],
      [60, 50, 168],
      [80, 80, 168],
    ],
    now: 81,
    reset: 168,
    read: 80,
    out: 100,
    says: "The weekly limit may not last",
  },
  {
    name: "three hours earlier on the same day",
    readings: [
      [2, 1, 168],
      [60, 50, 168],
      [70, 60, 165],
      [90, 80, 165],
    ],
    now: 91,
    reset: 165,
    read: 90,
    out: 113,
    says: "The weekly limit may not last",
  },
  {
    name: "three minutes earlier",
    readings: [
      [2, 1, 168],
      [60, 50, 168],
      [70, 60, 167.95],
      [90, 80, 167.95],
    ],
    now: 91,
    reset: 167.95,
    read: 90,
    out: 112,
    says: "The weekly limit may not last",
  },
  {
    name: "three hours later on the same day",
    readings: [
      [2, 1, 168],
      [60, 50, 168],
      [70, 60, 171],
      [90, 80, 171],
    ],
    now: 91,
    reset: 171,
    read: 90,
    out: 111,
    says: "The weekly limit may not last",
  },
  {
    name: "earlier, to another day",
    readings: [
      [2, 1, 168],
      [60, 50, 168],
      [66, 60, 130],
      [92, 80, 130],
    ],
    now: 93,
    reset: 130,
    read: 92,
    out: 124,
    says: "The weekly limit: it will be close",
  },
  {
    name: "later, to another day",
    readings: [
      [2, 1, 168],
      [90, 80, 168],
      [97, 2, 264],
      [125, 40, 264],
    ],
    now: 126,
    reset: 264,
    read: 125,
    out: 168,
    says: "The weekly limit may not last",
  },
  {
    name: "later, then an idle session repeats the week left behind",
    readings: [
      [2, 1, 168],
      [90, 80, 168],
      [97, 2, 264],
      [125, 40, 264],
      [129.5, 80, 168],
    ],
    now: 130,
    reset: 264,
    read: 125,
    out: 168,
    says: "The weekly limit may not last",
  },
  {
    name: "later, then idle sessions repeat two old figures",
    readings: [
      [2, 1, 168],
      [50, 30, 168],
      [90, 80, 168],
      [97, 2, 264],
      [125, 40, 264],
      [128, 30, 168],
      [129, 80, 168],
    ],
    now: 130,
    reset: 264,
    read: 125,
    out: 168,
    says: "The weekly limit may not last",
  },
  {
    name: "later on the same day, then an idle session repeats the old reset",
    readings: [
      [2, 1, 168],
      [60, 70, 168],
      [70, 75, 171],
      [80, 80, 171],
      [85, 70, 168],
    ],
    now: 86,
    reset: 171,
    read: 80,
    out: 99,
    says: "The weekly limit may not last",
  },
  {
    name: "moved and moved back: a new figure with the old reset",
    readings: [
      [2, 1, 168],
      [60, 50, 168],
      [97, 2, 264],
      [98, 50, 168],
      [100, 70, 168],
      [110, 80, 168],
    ],
    now: 111,
    reset: 168,
    read: 110,
    out: 137,
    says: "The weekly limit may run out on Wed 9 Dec",
  },
  {
    name: "moved back by a typed reading, though its figure is the old one",
    readings: [
      [2, 1, 168],
      [60, 80, 168],
      [97, 2, 264],
      [99, 80, 168, "manual"],
    ],
    now: 100,
    reset: 168,
    read: 99,
    out: 123,
    says: "The weekly limit may run out on Tue 8 Dec",
  },
  {
    name: "a part of the limit is given back",
    readings: [
      [2, 1, 168],
      [60, 70, 168],
      [70, 20, 168, "manual"],
      [79, 29, 168],
      [80, 30, 168],
    ],
    now: 81,
    reset: 168,
    read: 80,
    out: 150,
    says: "The weekly limit may not last",
  },
  {
    name: "the reset moves and the figure falls with it: one reading is enough",
    readings: [
      [2, 1, 168],
      [60, 70, 168],
      [66, 20, 165],
    ],
    now: 67,
    reset: 165,
    read: 66,
    out: 144,
    says: "The weekly limit may not last",
  },
  {
    name: "a part is given back while an idle session repeats the reset of the same day",
    readings: [
      [2, 1, 168],
      [60, 70, 168],
      [70, 74, 171],
      // a session at work after it: five figures, a small step each
      [77, 17, 171],
      [78, 18, 171],
      [79, 19, 171],
      [80, 20, 171],
      [81, 70, 168],
      [82, 21, 171],
    ],
    now: 83,
    reset: 171,
    read: 82,
    out: 162,
    says: "The weekly limit: it will be close",
  },
  {
    name: "an idle session in the running week",
    readings: [
      [2, 1, 168],
      [60, 70, 168],
      [70, 10, 168],
      [80, 10, 168],
    ],
    now: 81,
    reset: 168,
    read: 60,
    out: 85,
    says: "The weekly limit may not last",
  },
  {
    name: "the newest counted reading is a day old",
    readings: [
      [2, 1, 168],
      [72, 60, 168],
    ],
    now: 102,
    reset: 168,
    read: 72,
    out: null,
    says: null,
  },
];

for (const h of HISTORIES) {
  test(`one week and one hour on every surface: ${h.name}`, async () => {
    const env = storeOf(
      h.readings.map(([hour, utilization, reset, source]) => ({
        at: instant(hour),
        window: "seven_day",
        utilization,
        resetsAt: instant(reset),
        source: source ?? "statusline",
      })),
    );
    const now = instant(h.now);
    const page = pagesOf(env, now);
    const when = (hour: number): string => whenText(instant(hour), "UTC", now.slice(0, 10));

    for (const text of both(page, said)) {
      assert.ok(text.includes(`on ${when(h.reset)}.`), text);
      if (h.says === null) assert.match(text, /too old to judge/);
      else assert.ok(text.startsWith(`${h.says} `), text);
    }

    const started = when(h.reset - 168).replace(/,.*/, "");
    for (const range of both(page, card)) {
      assert.match(range, new RegExp(`^${started.split(" ")[1]} `), `the card says ${range}`);
    }

    for (const block of both(
      page,
      (p) => /<div class="week[^"]*" data-week="[^"]*" data-now>.*?<\/svg>/s.exec(p)?.[0] ?? "",
    )) {
      assert.ok(block.includes(`data-week="${instant(h.reset).slice(0, 10)}"`));
      const dot = /class="wk-dot" cx="([\d.]+)"/.exec(block)?.[1];
      // the plot has 4 units per hour; the hour is told to a tenth
      assert.ok(Math.abs(Number(dot) / 4 - (h.read - (h.reset - 168))) <= 0.051, `the point is at ${dot}`);
      // on show, not hidden: the clock of the page ends it with the sentence's verdict
      assert.equal(/<g class="wk-fore[^>]*(?<! hidden)><line class="wk-proj"/.test(block), h.out !== null);
    }

    const status = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, now);
    const { limits } = JSON.parse(status.out) as {
      limits: {
        windows: { resetsAt: string }[];
        forecast?: { verdict: string; text: string; resetsAt: string };
      };
    };
    assert.equal(limits.windows[0]?.resetsAt, instant(h.reset));
    assert.equal(limits.forecast?.text ?? null, h.says);
    assert.equal(limits.forecast?.resetsAt, h.says === null ? undefined : instant(h.reset));

    const reader = openReader(env.db);
    assert.ok(reader);
    const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
    const local = buildLocalData(reader, config, now, env.dir);
    const running = local.limits?.filter((row) => row.complete === false);
    reader.close();
    assert.equal(local.limitWeek?.startsAt, instant(h.reset - 168));
    assert.deepEqual(
      running?.map((row) => row.week_end),
      [instant(h.reset).slice(0, 10)],
    );
  });
}

test("the moved reset has passed: no week runs, though the one left behind would still end later", async () => {
  const rows = [
    [2, 1, 168],
    [60, 50, 168],
    [66, 60, 130],
    [92, 80, 130],
    [130.5, 50, 168],
  ].map(([hour = 0, utilization = 0, reset = 0]) => ({
    at: instant(hour),
    window: "seven_day",
    utilization,
    resetsAt: instant(reset),
    source: "statusline" as const,
  }));
  const env = storeOf(rows);
  const page = pagesOf(env, instant(131));
  const reset =
    "The week has reset since the last reading The reset was on Wed 9 Dec, 06:00. The next reading starts a new forecast.";
  assert.deepEqual(both(page, said), [reset, reset]);
  for (const p of [page.local, page.board]) assert.doesNotMatch(p, / · running|wk-dot|wk-proj/);
  const status = await run(
    ["status", "--dry-run", "--db", env.db, "--config", env.config],
    env,
    instant(131),
  );
  assert.doesNotMatch(status.out, /"forecast"/);
});

// Somebody who works from Monday to Friday, with the status line as the only source: the last reading is of Friday 18:05 and the
// page is opened on Sunday. The week began on Wed 2 Dec 2026, 20:00.
const SUNDAY = "2026-12-06T10:00:00.000Z";
const FRIDAY = "2026-12-04T18:05:00.000Z";

/** That week, 60% used; the logs were read at `logsRead` and hold one more request at `work`. */
function quietWeek(logsRead: string, work: string): ReturnType<typeof tempEnv> {
  const env = tempEnv({ timezone: "UTC" });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: work,
      tool: "claude_code",
      sessionId: "s-1",
      model: "claude-opus-5-5",
      messageId: "msg_1",
      requestKey: "req_1",
      input: 1_000_000,
      output: 0,
      projectRoot: "/work/alpha",
    },
  ]);
  writeLimitReadings(
    store,
    [
      ["2026-12-03T09:00:00.000Z", 5],
      [FRIDAY, 60],
    ].map(([at, utilization]) => ({
      at: String(at),
      window: "seven_day",
      utilization: Number(utilization),
      resetsAt: "2026-12-09T20:00:00.000Z",
      source: "statusline" as const,
    })),
    { tier: null, name: null, origin: null },
  );
  setMeta(store, "last_ingest_at", logsRead);
  store.close();
  return env;
}

/** The local page and `status.json` of it on Sunday. */
async function onSunday(env: ReturnType<typeof tempEnv>) {
  const status = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, SUNDAY);
  return { page: pagesOf(env, SUNDAY).local, limits: JSON.parse(status.out).limits };
}

test("a day off: the figure still stands while the logs hold no use since, and the page and the menu judge the week from it", async () => {
  const { page, limits } = await onSunday(quietWeek("2026-12-06T09:55:00.000Z", "2026-12-04T18:04:00.000Z"));
  // 60% at hour 85.9 of the week: 117% at the reset
  assert.equal(
    said(page),
    "The weekly limit may not last 60% used, nothing since Fri 4 Dec, 18:05 as far as this Mac knows. 51% of the week is gone. At this pace it is used up before the week resets on Wed 9 Dec, 20:00.",
  );
  assert.match(page, /<g class="wk-fore hot"[^>]*(?<! hidden)>/);
  assert.match(page, /<span>even pace: 51%<\/span>/);
  assert.doesNotMatch(page, /Not current: stale/);
  assert.equal(limits.forecast.text, "The weekly limit may not last");
  assert.deepEqual(limits.idle, { since: FRIDAY, until: "2026-12-06T09:55:00.000Z" });
  assert.equal(limits.problem, null);
});

test("a day off: work a few minutes after the reading is part of it, and the time named is the work's", async () => {
  const { page, limits } = await onSunday(quietWeek("2026-12-06T09:55:00.000Z", "2026-12-04T18:12:00.000Z"));
  assert.match(said(page), /nothing since Fri 4 Dec, 18:12 as far as this Mac knows/);
  assert.equal(limits.idle.since, "2026-12-04T18:12:00.000Z");
});

for (const [name, logsRead, work] of [
  ["the logs hold use after the reading", "2026-12-06T09:55:00.000Z", "2026-12-05T11:00:00.000Z"],
  ["the logs were not read since", "2026-12-04T18:10:00.000Z", "2026-12-04T18:04:00.000Z"],
] as const) {
  test(`a reading of Friday is too old on Sunday when ${name}`, async () => {
    const { page, limits } = await onSunday(quietWeek(logsRead, work));
    assert.match(
      said(page),
      /^The last reading is too old to judge It is from Fri 4 Dec, 18:05: 60% used then\./,
    );
    assert.match(page, /Not current: stale/);
    assert.equal(limits.forecast, undefined);
    assert.equal(limits.idle, undefined);
    assert.equal(limits.problem.reason, "stale");
  });
}
