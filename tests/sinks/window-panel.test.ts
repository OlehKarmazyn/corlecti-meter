import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import type {
  DashboardData,
  DashboardWindow,
  DashboardWindowFamily,
  DashboardWindowUse,
} from "../../src/contract/dashboard.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { explainWindow, fiveHourWindows } from "../../src/rollup/window.js";
import { buildLocalData, localPage } from "../../src/sinks/dashboard/local.js";
import { interact } from "../../src/sinks/dashboard/web/interact.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { packData, unpackData } from "../../src/sinks/dashboard/web/pack.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { NO_VIEWS, type PageViews, pageViews } from "../../src/sinks/dashboard/web/views.js";
import { win5Blocks, win5Panel, win5Runs, win5Say } from "../../src/sinks/dashboard/web/window.js";
import { insertEvents, openStore, type Store, setMeta, upsertRequests } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { run, tempEnv } from "../cli/rollup-helpers.js";

// "Where the 5-hour limit went" on the local page. The window of the store tests resets at 15:00 on 2026-12-01, so it began at
// 10:00; a million input tokens of claude-opus-5-5 cost $4.

const NOW = "2026-12-01T16:00:00.000Z";

function request(session: string, tsUtc: string, millions: number, project = "app") {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId: session,
    model: "claude-opus-5-5",
    messageId: `msg_${session}_${tsUtc}`,
    requestKey: `req_${session}_${tsUtc}`,
    input: millions * 1_000_000,
    projectRoot: `/work/${project}`,
    cwd: `/work/${project}`,
  };
}

function reading(store: Store, at: string, pct: number, resetsAt: string): void {
  writeLimitReadings(store, [{ at, window: "five_hour", utilization: pct, resetsAt, source: "manual" }], {
    tier: null,
    name: null,
    origin: null,
  } as never);
}

function startedBy(store: Store, child: string, parent: string): void {
  insertEvents(store, [
    {
      type: "started_by",
      tsUtc: "2026-12-01T10:00:00.000Z",
      sessionId: child,
      payload: { parentSessionId: parent, via: "subprocess" },
    },
  ]);
}

/** The page's data of a store that `fill` writes, and whatever else a test reads from that store. */
function localData(fill: (store: Store) => void, config: Record<string, unknown> = {}) {
  const env = tempEnv(config);
  const store = openStore(env.db);
  ensurePricingVersion(store);
  fill(store);
  store.close();
  const reader = openReader(env.db);
  assert.ok(reader);
  const loaded = loadConfig({ path: env.config, env: { HOME: env.dir } });
  return { env, reader, config: loaded, data: buildLocalData(reader, loaded, NOW, env.dir) };
}

/** One family of 12 sessions (`root` and 11 runs) and 9 more families, all before the reading of 77% at 14:00. */
function crowded(store: Store): void {
  upsertRequests(store, [
    request("root", "2026-12-01T10:05:00.000Z", 0.1),
    ...Array.from({ length: 11 }, (_, i) =>
      request(`run-${i}`, `2026-12-01T10:${10 + i}:00.000Z`, 1 + i / 7),
    ),
    ...Array.from({ length: 9 }, (_, i) =>
      request(`other-${i}`, `2026-12-01T11:${10 + i}:00.000Z`, 0.3 + i / 11, "shop"),
    ),
  ]);
  for (let i = 0; i < 11; i++) startedBy(store, `run-${i}`, "root");
  reading(store, "2026-12-01T10:30:00.000Z", 50, "2026-12-01T15:00:00.000Z");
  reading(store, "2026-12-01T14:00:00.000Z", 77, "2026-12-01T15:00:00.000Z");
}

const tenths = (parts: (number | null)[]): number =>
  parts.reduce<number>((sum, points) => sum + Math.round((points ?? 0) * 10), 0);
const whole = (parts: (number | null)[]): number =>
  parts.reduce<number>((sum, cents) => sum + (cents ?? 0), 0);

// ---- the field --------------------------------------------------------------------------------------------------------

test("window panel: 8 families and 10 sessions are listed, and what is cut off adds up to the tenth and to the cent", () => {
  const { data, reader } = localData(crowded);
  reader.close();
  const [window] = data.windows as [DashboardWindow];
  assert.equal(window.families.length, 8);
  assert.equal(window.rest?.count, 2);
  const [family] = window.families as [DashboardWindowFamily];
  assert.equal(family.id, "root");
  assert.equal(family.runs, 11);
  assert.equal(family.sessions.length, 10);
  assert.equal(family.sessions[0]?.id, "root", "the lightest of them, and still listed: it names the family");
  assert.equal(family.rest?.count, 2);
  assert.equal(
    tenths([...family.sessions.map((s) => s.points), family.rest?.points ?? null]),
    tenths([family.points]),
  );
  assert.equal(whole([...family.sessions.map((s) => s.cents), family.rest?.cents ?? null]), family.cents);
  assert.equal(
    tenths([...window.families.map((f) => f.points), window.rest?.points ?? null, window.unseen]),
    770,
  );
  assert.equal(whole([...window.families.map((f) => f.cents), window.rest?.cents ?? null]), window.cents);
  assert.equal(window.families[1]?.runs, 0);
  assert.deepEqual(window.families[1]?.sessions, []);
});

test("window panel: of 21 windows the newest 20 are on the page", () => {
  const { data, reader } = localData((store) => {
    upsertRequests(store, [request("s", "2026-11-25T10:00:00.000Z", 1)]);
    for (let i = 0; i < 21; i++) {
      const reset = Date.parse("2026-12-01T15:00:00.000Z") - i * 6 * 3_600_000;
      reading(store, new Date(reset - 3_600_000).toISOString(), 5, new Date(reset).toISOString());
    }
  });
  reader.close();
  assert.equal(data.windows?.length, 20);
  assert.equal(data.windows?.[0]?.resetsAt, "2026-12-01T15:00:00.000Z");
  assert.equal(data.windows?.[19]?.resetsAt, "2026-11-26T21:00:00.000Z");
});

test("window panel: the figures are the ones of meter window", () => {
  const { data, reader, config, env } = localData(crowded);
  const [found] = fiveHourWindows(reader);
  assert.ok(found);
  const theirs = explainWindow(reader, config, found, { now: NOW, home: env.dir });
  reader.close();
  const [ours] = data.windows as [DashboardWindow];
  assert.deepEqual(
    [ours.startsAt, ours.resetsAt, ours.readAt, ours.fullAt, ours.used, ours.givenBack, ours.unseen],
    [
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T15:00:00.000Z",
      theirs.window.read_at,
      null,
      77,
      theirs.window.given_back_points,
      theirs.window.unseen_points,
    ],
  );
  assert.equal(ours.cents, Math.round((theirs.totals.cost_usd ?? 0) * 100));
  assert.equal(ours.centsWithoutPoints, Math.round(theirs.totals.cost_without_points_usd * 100));
  assert.deepEqual(
    ours.steps.map((s) => [s.to, s.points, s.cents]),
    theirs.steps.map((s) => [s.to, s.points, Math.round((s.cost_usd ?? 0) * 100)]),
  );
  assert.deepEqual(
    ours.families.map((f) => [f.id, f.project, f.points, f.cents, f.began]),
    theirs.families
      .slice(0, 8)
      .map((f) => [f.session_id, f.project, f.points, Math.round((f.cost_usd ?? 0) * 100), f.first_at]),
  );
  assert.equal(ours.steps[0]?.most, "app root");
  assert.equal(ours.steps[1]?.most, "shop other-8");
});

test("window panel: a model without a price is null in the field, never 0", () => {
  const { data, reader } = localData((store) => {
    upsertRequests(store, [{ ...request("s", "2026-12-01T10:05:00.000Z", 1), model: "some-new-model" }]);
    reading(store, "2026-12-01T10:10:00.000Z", 60, "2026-12-01T15:00:00.000Z");
  });
  reader.close();
  const window = data.windows?.[0];
  assert.equal(window?.cents, null);
  assert.equal(window?.steps[0]?.cents, null);
  assert.deepEqual([window?.families[0]?.points, window?.families[0]?.cents], [null, null]);
  assert.equal(window?.unpricedTokens, 1_000_000);
});

test("window panel: no field with the limits off, without a 5-hour reading, or without a store", () => {
  const off = localData(crowded, { limits: { enabled: false } });
  off.reader.close();
  assert.equal("windows" in off.data, false);
  const unread = localData((store) => upsertRequests(store, [request("s", "2026-12-01T10:05:00.000Z", 1)]));
  unread.reader.close();
  assert.equal("windows" in unread.data, false);
  assert.equal("windows" in buildLocalData(null, off.config, NOW, "/Users/you"), false);
});

// ---- the block --------------------------------------------------------------------------------------------------------

const use = (over: Partial<DashboardWindowUse> = {}): DashboardWindowUse => ({
  id: "1a2b3c4d-0000-4000-8000-000000000001",
  project: "trail-map",
  host: null,
  began: "2026-11-12T06:05:00.000Z",
  points: 64,
  cents: 4_810,
  subagentCents: 0,
  ...over,
});

const family = (over: Partial<DashboardWindowFamily> = {}): DashboardWindowFamily => ({
  ...use(),
  runs: 0,
  sessions: [],
  rest: null,
  ...over,
});

/** 07:20 to 12:20 UTC (08:20 to 13:20 in Warsaw), full at 09:53 there. */
const made = (over: Partial<DashboardWindow> = {}): DashboardWindow => ({
  startsAt: "2026-11-12T07:20:00.000Z",
  resetsAt: "2026-11-12T12:20:00.000Z",
  readAt: "2026-11-12T08:53:00.000Z",
  fullAt: "2026-11-12T08:53:00.000Z",
  used: 100,
  givenBack: 0,
  unseen: 0,
  notRead: 0,
  notReadFrom: null,
  logsReadAt: null,
  cents: 7_515,
  centsWithoutPoints: 0,
  unpricedTokens: 0,
  steps: [{ to: "2026-11-12T08:53:00.000Z", points: 100, cents: 7_515, most: "trail-map 1a2b3c4d" }],
  families: [family()],
  rest: null,
  ...over,
});

const ZONE = "Europe/Warsaw";
const DAY = "2026-11-12";
const block = (window: DashboardWindow): string =>
  win5Blocks([window], ZONE, DAY).get(window.startsAt)?.() ?? "";
const plain = (html: string): string =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

test("window panel: the sentence says when the limit was used and what took the most of it", () => {
  assert.equal(
    win5Say(made({ families: [family({ runs: 37 })] }), ZONE),
    "100% used by 09:53: the largest part, ≈64.0%, went to one session of trail-map and its 37 runs.",
  );
  assert.equal(
    win5Say(made({ fullAt: null, used: 40, families: [family({ runs: 1, points: 30 })] }), ZONE),
    "40% used by 09:53: the largest part, ≈30.0%, went to one session of trail-map and its run.",
  );
  assert.equal(
    win5Say(made({ fullAt: null, used: 40, families: [family({ points: 30, host: "mini" })] }), ZONE),
    "40% used by 09:53: the largest part, ≈30.0%, went to one session of trail-map (mini).",
  );
});

test("window panel: running with nothing used and no work: one sentence and no fold", () => {
  const html = block(
    made({
      fullAt: null,
      used: 0,
      cents: 0,
      families: [],
      steps: [{ to: "2026-11-12T08:53:00.000Z", points: 0, cents: 0, most: null }],
    }),
  );
  assert.equal(plain(html), "0% used by 09:53.");
  assert.doesNotMatch(html, /<details/);
});

test("window panel: running with work and no points yet: the fold is there with the note on that work", () => {
  const html = block(
    made({
      fullAt: null,
      used: 0,
      cents: 500,
      centsWithoutPoints: 500,
      families: [family({ points: 0, cents: 500 })],
      steps: [{ to: "2026-11-12T08:53:00.000Z", points: 0, cents: 0, most: null }],
    }),
  );
  assert.match(plain(html), /^0% used by 09:53\. By time and session/);
  assert.match(
    plain(html),
    /\$5\.00 of the work came after the newest reading \(09:53\): it has no percent yet\./,
  );
  assert.doesNotMatch(html, /Fastest/);
});

test("window panel: points and no work Meter saw", () => {
  const window = made({
    fullAt: null,
    used: 22,
    unseen: 22,
    cents: 0,
    families: [],
    steps: [{ to: "2026-11-12T08:53:00.000Z", points: 22, cents: 0, most: null }],
  });
  assert.equal(win5Say(window, ZONE), "22% used by 09:53, while Meter saw no work.");
  const html = block(window);
  assert.doesNotMatch(html, /<table/);
  assert.match(html, /aria-label="08:20 – 09:53: \+22%, no work in these minutes"/);
  assert.match(
    plain(html),
    /22% was used while Meter saw no work: on claude\.ai or on a computer Meter does not read\./,
  );
});

test("window panel: a part used unseen that is larger than any session's is the one the sentence names", () => {
  assert.equal(
    win5Say(made({ fullAt: null, used: 61, unseen: 60, families: [family({ points: 1 })] }), ZONE),
    "61% used by 09:53: the largest part, 60%, while Meter saw no work.",
  );
});

test("window panel: with a model without a price no session's percent is in the sentence, and no session in Fastest", () => {
  const window = made({
    unpricedTokens: 50_000_000,
    cents: 4,
    families: [family({ project: "tiny", points: 100, cents: 4 }), family({ points: null, cents: null })],
  });
  assert.equal(
    win5Say(window, ZONE),
    "100% used by 09:53, partly by models without a price. Of the priced work, one session of tiny cost the most.",
  );
  assert.equal(
    win5Say({ ...window, families: [family({ project: "tiny", points: 100, cents: 4, runs: 3 })] }, ZONE),
    "100% used by 09:53, partly by models without a price. Of the priced work, one session of tiny and its 3 runs cost the most.",
  );
  const text = plain(block(window));
  assert.match(text, /Fastest: \+100% from 08:20 to 09:53\./);
});

test("window panel: a session is not said to have cost the most when another one cost more", () => {
  const dearer = made({
    unpricedTokens: 1000,
    centsWithoutPoints: 850,
    families: [family({ cents: 100 }), family({ points: null, cents: 900 })],
  });
  assert.equal(win5Say(dearer, ZONE), "100% used by 09:53, partly by models without a price.");
  const cut = made({
    unpricedTokens: 1000,
    centsWithoutPoints: 850,
    families: [family({ cents: 100 })],
    rest: { count: 2, points: 1, cents: 900 },
  });
  assert.equal(win5Say(cut, ZONE), "100% used by 09:53, partly by models without a price.");
});

test("window panel: the unseen part comes before models without a price when it is the largest", () => {
  const window = (unseen: number) =>
    made({
      fullAt: null,
      used: 60,
      unseen,
      cents: null,
      unpricedTokens: 1000,
      families: [family({ points: null, cents: null })],
    });
  assert.equal(
    win5Say(window(57), ZONE),
    "60% used by 09:53: the largest part, 57%, while Meter saw no work.",
  );
  assert.equal(win5Say(window(3), ZONE), "60% used by 09:53, mostly by models without a price.");
  assert.equal(win5Say(window(0), ZONE), "60% used by 09:53, by models without a price.");
  // 35 unseen of 75: the models without a price may have used up to 40
  const unsure = made({
    fullAt: null,
    used: 75,
    unseen: 35,
    unpricedTokens: 1000,
    families: [family({ points: 30 }), family({ points: 10, cents: 5 })],
  });
  assert.match(win5Say(unsure, ZONE), /^75% used by 09:53, partly by models without a price\./);
});

test("window panel: a model without a price took it and the priced work came later: sentence, note and rows agree", () => {
  const html = block(
    made({
      fullAt: null,
      used: 60,
      cents: 400,
      centsWithoutPoints: 400,
      unpricedTokens: 1000,
      families: [
        family({ project: "later", points: null, cents: 400 }),
        family({ project: "big", points: null, cents: null }),
      ],
      steps: [{ to: "2026-11-12T08:53:00.000Z", points: 60, cents: null, most: null }],
    }),
  );
  const text = plain(html);
  assert.match(text, /^60% used by 09:53, by models without a price\./);
  assert.match(
    text,
    /1000 tokens are of a model without a price\. What they used is in no session&#39;s percent\./,
  );
  assert.doesNotMatch(text, /too high|≈0\.0%/);
  assert.match(text, /later 12 Nov, 07:05 · 1a2b3c4d n\/a \$4\.00/);
  assert.match(text, /Models without a price ≈60\.0% n\/a Total 60% \$4\.00/);
});

test("window panel: the points Meter saw no work for are a row above the total, and the note does not repeat them", () => {
  const html = block(made({ unseen: 36, families: [family()], rest: null }));
  const text = plain(html);
  assert.match(text, /Used while Meter saw no work 36% Total 100%/);
  assert.doesNotMatch(text, /≈36%|36% was used/);
  assert.match(text, /Meter does not see claude\.ai or a computer it does not read\./);
  const none = plain(block(made()));
  assert.doesNotMatch(none, /Used while Meter saw no work|Models without a price|does not see/);
});

/** 40% by 09:53, 26 of them after the logs were last read at 09:35. */
const unread = (over: Partial<DashboardWindow> = {}): DashboardWindow =>
  made({
    fullAt: null,
    used: 40,
    notRead: 26,
    notReadFrom: "2026-11-12T08:35:00.000Z",
    logsReadAt: "2026-11-12T08:35:00.000Z",
    families: [family({ points: 14 })],
    steps: [
      { to: "2026-11-12T08:35:00.000Z", points: 14, cents: 300, most: "trail-map 1a2b3c4d" },
      { to: "2026-11-12T08:53:00.000Z", points: 26, cents: null, most: null },
    ],
    ...over,
  });

test("window panel: use after the logs were last read is one line, a row of the table, and no session's", () => {
  const html = block(unread());
  const text = plain(html);
  assert.match(
    text,
    /26% was used since the logs were last read at 09:35: run &quot;meter dashboard --refresh&quot; to see by what\./,
  );
  assert.match(text, /Used since the logs were last read 26% Total 40%/);
  assert.doesNotMatch(text, /while Meter saw no work|Not known|does not see/);
  assert.match(html, /aria-label="09:35 – 09:53: \+26%, the logs are not read yet"/);
  assert.match(text, /Fastest: \+26% from 09:35 to 09:53\./);
  assert.doesNotMatch(plain(block(made())), /last read/);
});

test("window panel: the sentence blames no session when the largest part is not read yet", () => {
  assert.equal(
    win5Say(unread(), ZONE),
    "40% used by 09:53: the largest part, 26%, came after the logs were last read at 09:35.",
  );
  assert.equal(
    win5Say(unread({ notRead: 40, families: [] }), ZONE),
    "40% used by 09:53, all of it after the logs were last read at 09:35.",
  );
  assert.equal(
    win5Say(unread({ notRead: 10, families: [family({ points: 30 })] }), ZONE),
    "40% used by 09:53: the largest part, ≈30.0%, went to one session of trail-map.",
  );
  assert.equal(
    win5Say(unread({ notRead: 10, unseen: 25, families: [family({ points: 5 })] }), ZONE),
    "40% used by 09:53: the largest part, 25%, while Meter saw no work.",
  );
  assert.equal(
    win5Say(unread({ notRead: 15, unseen: 25, families: [], cents: 0 }), ZONE),
    "40% used by 09:53: the largest part, 25%, while Meter saw no work.",
  );
  assert.equal(
    win5Say(
      unread({
        notRead: 10,
        cents: null,
        unpricedTokens: 5,
        families: [family({ points: null, cents: null })],
      }),
      ZONE,
    ),
    "40% used by 09:53, mostly by models without a price.",
  );
});

test("window panel: logs last read on another day are said with that day", () => {
  assert.equal(
    win5Say(unread({ notRead: 40, logsReadAt: "2026-11-10T08:35:00.000Z", families: [] }), ZONE),
    "40% used by 09:53, all of it after the logs were last read at 2026-11-10 09:35.",
  );
});

test("window panel: work around the last read of the logs is not said to be after the newest reading", () => {
  const text = plain(block(unread({ centsWithoutPoints: 250 })));
  assert.match(
    text,
    /\$2\.50 of the work has no percent yet: it was done shortly before the logs were last read, or at 100%\./,
  );
  assert.doesNotMatch(text, /after the newest reading/);
});

test("window panel: the page takes what is not read from the store", () => {
  const { data, reader } = localData((store) => {
    upsertRequests(store, [request("before", "2026-12-01T10:05:00.000Z", 1)]);
    reading(store, "2026-12-01T10:10:00.000Z", 6, "2026-12-01T15:00:00.000Z");
    reading(store, "2026-12-01T10:30:00.000Z", 38, "2026-12-01T15:00:00.000Z");
    setMeta(store, "last_ingest_at", "2026-12-01T10:11:00.000Z");
  });
  reader.close();
  const window = data.windows?.[0] as DashboardWindow;
  assert.deepEqual(
    [window.used, window.notRead, window.notReadFrom, window.logsReadAt, window.unseen],
    [38, 32, "2026-12-01T10:10:00.000Z", "2026-12-01T10:11:00.000Z", 0],
  );
});

test("window panel: work after the newest reading has no percent on the page, also in the line of the rest", () => {
  const { data, reader } = localData((store) => {
    upsertRequests(store, [
      request("before", "2026-12-01T10:05:00.000Z", 1),
      ...Array.from({ length: 9 }, (_, i) => request(`late-${i}`, `2026-12-01T12:0${i}:00.000Z`, 3)),
    ]);
    reading(store, "2026-12-01T11:00:00.000Z", 40, "2026-12-01T15:00:00.000Z");
  });
  reader.close();
  const window = data.windows?.[0] as DashboardWindow;
  assert.deepEqual([window.families[0]?.points, window.families[1]?.points], [40, null]);
  assert.deepEqual(window.rest, { count: 2, points: null, cents: 2400 });
  assert.doesNotMatch(block(window), /≈0\.0%/);
});

test("window panel: models without a price are n/a, never $0", () => {
  const html = block(
    made({
      fullAt: null,
      used: 60,
      cents: null,
      unpricedTokens: 1000,
      families: [family({ points: null, cents: null })],
      steps: [{ to: "2026-11-12T08:53:00.000Z", points: 60, cents: null, most: null }],
    }),
  );
  assert.match(plain(html), /^60% used by 09:53, by models without a price\./);
  assert.match(html, /<td>n\/a<\/td><td>n\/a<\/td>/);
  assert.doesNotMatch(html, /\$0|no work in these minutes/);
  assert.match(html, /aria-label="08:20 – 09:53: \+60%, n\/a, by models without a price"/);
  assert.match(
    plain(html),
    /1000 tokens, all of models without a price: no session has a cost or a percent\./,
  );
});

test("window panel: points given back and tokens without a price are said in the words of the terminal", () => {
  const text = plain(block(made({ fullAt: null, used: 130, givenBack: 50, unpricedTokens: 1000 })));
  assert.match(text, /Anthropic gave 50 points back inside it: 130 points were used in all\./);
  assert.match(
    text,
    /1000 tokens are of a model without a price\. What they used is in the percents of the other sessions, so those are too high\./,
  );
  assert.match(text, /The percents of sessions are an estimate, shared out by cost\./);
});

/** The points of the paths of a class: every `x y` pair. */
const drawn = (html: string, cls: string): [number, number][] =>
  [...html.matchAll(new RegExp(`<path class="${cls}" d="([^"]*)"`, "g"))]
    .filter((m) => !(m[1] ?? "").endsWith("H24"))
    .flatMap((m) =>
      [...(m[1] ?? "").matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((p): [number, number] => [
        Number(p[1]),
        Number(p[2]),
      ]),
    );

const step = (to: string, points: number) => ({ to, points, cents: 100, most: "trail-map 1a2b3c4d" });

test("window panel: readings 10 minutes apart are joined by a solid line, 45 minutes by a dashed one that is named", () => {
  const near = block(
    made({ steps: [step("2026-11-12T07:30:00.000Z", 10), step("2026-11-12T07:40:00.000Z", 20)] }),
  );
  assert.equal(drawn(near, "w5-line").length > 0, true);
  assert.deepEqual(drawn(near, "w5-gap"), []);
  assert.doesNotMatch(near, /Dashed/);
  const far = block(
    made({ steps: [step("2026-11-12T07:30:00.000Z", 10), step("2026-11-12T08:15:00.000Z", 20)] }),
  );
  assert.equal(drawn(far, "w5-gap").length, 2);
  assert.match(far, /Dashed: no reading in between/);
  const edge = block(
    made({ steps: [step("2026-11-12T07:30:00.000Z", 10), step("2026-11-12T07:50:00.000Z", 20)] }),
  );
  assert.deepEqual(drawn(edge, "w5-gap"), []);
});

test("window panel: nothing is drawn after the newest reading, and 130 used points fit in the drawing", () => {
  const html = block(
    made({
      used: 130,
      fullAt: null,
      steps: [step("2026-11-12T07:30:00.000Z", 60), step("2026-11-12T08:20:00.000Z", 70)],
    }),
  );
  const dots = [...html.matchAll(/<circle class="w5-dot" cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  assert.equal(dots.length, 2);
  const last = Math.max(...dots.map(([x]) => x ?? 0));
  const lines = [...drawn(html, "w5-line"), ...drawn(html, "w5-gap")];
  assert.equal(Math.max(...lines.map(([x]) => x)), last);
  assert.ok(Math.min(...lines.map(([, y]) => y), ...dots.map(([, y]) => y ?? 0)) >= 0);
  // the reading after one hour of five is at a fifth of the plot
  const width = Number(/<line class="grid" x1="0" y1="[\d.]+" x2="([\d.]+)"/.exec(html)?.[1]);
  assert.ok(Math.abs(last - width / 5) < 0.2);
});

test("window panel: the fastest step is named, by points for its time; the first of equals", () => {
  const text = plain(
    block(
      made({
        steps: [
          step("2026-11-12T07:21:00.000Z", 1),
          step("2026-11-12T07:31:00.000Z", 17),
          step("2026-11-12T07:41:00.000Z", 17),
          step("2026-11-12T11:01:00.000Z", 40),
        ],
      }),
    ),
  );
  assert.match(text, /Fastest: \+17% from 08:21 to 08:31, mostly trail-map 1a2b3c4d\./);
});

test("window panel: a step has its tip as its name, and the steps are one stop of the Tab key", () => {
  const html = block(
    made({ steps: [step("2026-11-12T07:31:00.000Z", 10), step("2026-11-12T07:41:00.000Z", 17)] }),
  );
  assert.match(
    html,
    /aria-label="08:31 – 08:41: \+17%, \$1\.00, mostly trail-map 1a2b3c4d" data-tip="08:31 – 08:41: \+17%, \$1\.00, mostly trail-map 1a2b3c4d"/,
  );
  assert.equal(html.match(/data-w5-step tabindex="0"/g)?.length, 1);
  assert.equal(html.match(/data-w5-step tabindex="-1"/g)?.length, 1);
});

const ID = "1a2b3c4d-0000-4000-8000-000000000001";
const RUN = "9f8e7d6c-0000-4000-8000-000000000002";

test("window panel: a row of this Mac copies the whole id, a row of another computer has no button", () => {
  const html = block(
    made({ families: [family(), family({ id: RUN, project: "shop", host: "mini", points: 36 })] }),
  );
  assert.deepEqual(
    [
      ...html.matchAll(
        /<code class="w5-code">([^<]*)<\/code><button type="button" class="btn copy" data-copy="([^"]*)"/g,
      ),
    ].map((m) => [m[1], m[2]]),
    [[`claude --resume ${ID}`, `claude --resume ${ID}`]],
  );
  assert.match(html, /shop \(mini\)/);
  assert.equal(html.includes(RUN), false);
});

test("window panel: the table lists the sessions, the rest and the total; empty columns are left out", () => {
  const html = block(
    made({
      families: [family({ subagentCents: 1200, runs: 37, sessions: [use()] })],
      rest: { count: 5, points: 4.1, cents: 910 },
    }),
  );
  assert.deepEqual(
    [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map((m) => m[1]),
    ["Session", "Limit", "Cost", "Sub-agents", "Runs", "Open again"],
  );
  const text = plain(html);
  assert.match(text, /trail-map 12 Nov, 07:05 · 1a2b3c4d ≈64\.0% \$48\.10 \$12\.00/);
  assert.match(text, /and 5 more sessions ≈4\.1% \$9\.10/);
  assert.match(text, /Total 100% \$75\.15/);
  assert.match(html, /aria-label="37 runs of trail-map 1a2b3c4d"/);
  const bare = block(made());
  assert.deepEqual(
    [...bare.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map((m) => m[1]),
    ["Session", "Limit", "Cost", "Open again"],
  );
  assert.doesNotMatch(bare, /data-w5-family/);
});

test("window panel: the runs of a session are rows of their own: itself, the runs, how many more", () => {
  const window = made({
    families: [
      family({
        runs: 31,
        sessions: [
          use({ points: 1 }),
          use({ id: RUN, began: "2026-11-12T07:25:00.000Z", points: 9 }),
          use({ id: "77777777-0000-4000-8000-000000000003", project: "shop", points: 8 }),
        ],
        rest: { count: 29, points: 46, cents: 9000 },
      }),
    ],
  });
  const id = /data-w5-family aria-expanded="false" aria-controls="([^"]+)"/.exec(block(window))?.[1] ?? "";
  assert.match(block(window), new RegExp(`<tbody id="${id}" hidden></tbody>`));
  const rows = win5Runs([window], ZONE, DAY).get(id)?.() ?? "";
  const texts = rows
    .split("</tr>")
    .filter((r) => r.includes("<tr"))
    .map(plain);
  assert.match(texts[0] ?? "", /^the session itself ≈1\.0%/);
  assert.match(texts[1] ?? "", /^12 Nov, 08:25 · 9f8e7d6c ≈9\.0%/);
  assert.match(texts[2] ?? "", /^shop 12 Nov, 07:05 · 77777777 ≈8\.0%/);
  assert.match(texts[3] ?? "", /^and 29 more runs ≈46\.0% \$90\.00/);
  assert.match(rows, new RegExp(`data-copy="claude --resume ${RUN}"`));
});

test("window panel: a project named like markup is escaped everywhere", () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const window = made({
    families: [
      family({ project: evil, runs: 1, sessions: [use({ project: evil }), use({ project: "<b>" })] }),
    ],
    steps: [{ to: "2026-11-12T08:53:00.000Z", points: 100, cents: 1, most: `${evil} 1a2b3c4d` }],
  });
  const html =
    win5Panel([window], ZONE, DAY, 0) +
    [...win5Runs([window], ZONE, DAY).values()].map((make) => make()).join("");
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("<b>&"), false);
  assert.equal(html.includes("<b><"), false);
  assert.match(html, /&lt;img src=x/);
});

test("window panel: the select names each window with its percent; the first is on show; Running only until its reset", () => {
  const older = made({
    startsAt: "2026-11-12T01:30:00.000Z",
    resetsAt: "2026-11-12T06:30:00.000Z",
    used: 31,
  });
  const html = win5Panel([made(), older], ZONE, DAY, Date.parse("2026-11-12T09:00:00.000Z"));
  assert.deepEqual(
    [...html.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]),
    [
      ["2026-11-12T07:20:00.000Z", "Thu 12 Nov, 08:20 – 13:20 · 100%"],
      ["2026-11-12T01:30:00.000Z", "Thu 12 Nov, 02:30 – 07:30 · 31%"],
    ],
  );
  assert.match(html, /<select [^>]*aria-label="5-hour window"[^>]* data-js hidden>/);
  assert.equal(html.match(/<div class="w5" /g)?.length, 1);
  assert.match(html, /<span data-before="2026-11-12T12:20:00\.000Z">Running<\/span>/);
  assert.match(
    win5Panel([made(), older], ZONE, DAY, Date.parse("2026-11-12T12:30:00.000Z")),
    /<span data-before="2026-11-12T12:20:00\.000Z" hidden>Running<\/span>/,
  );
});

test("window panel: a button leads to the last window that was used up, while the newest one is on show and was not", () => {
  const older = made({ startsAt: "2026-11-12T01:30:00.000Z", resetsAt: "2026-11-12T06:30:00.000Z" });
  const calm = made({ used: 31, fullAt: null });
  const at = Date.parse("2026-11-12T09:00:00.000Z");
  assert.match(
    win5Panel([calm, older], ZONE, DAY, at),
    /<span class="w5-jump" data-w5-of="2026-11-12T07:20:00\.000Z"><button type="button" class="btn" data-set-w5="2026-11-12T01:30:00\.000Z" data-js hidden>Last used up: Thu 12 Nov, 02:30<\/button><\/span>/,
  );
  assert.doesNotMatch(win5Panel([made(), older], ZONE, DAY, at), /data-set-w5/);
  assert.doesNotMatch(win5Panel([calm], ZONE, DAY, at), /data-set-w5/);
});

// ---- the page ---------------------------------------------------------------------------------------------------------

const PAGE: DashboardData = {
  schema: "corlecti-meter/dashboard@1",
  tz: ZONE,
  today: DAY,
  asOf: { source: "ingest", at: "2026-11-12T09:00:00.000Z" },
  usage: [
    {
      date: DAY,
      host: "h",
      tool: "claude_code",
      project: "trail-map",
      model: "claude-opus-5-5",
      requests: 1,
      input: 1,
      output: 1,
      cache_read: 0,
      cache_write: 0,
      unpriced_tokens: 0,
      cost_usd: 1,
      cost_logged_usd: 1,
      cost_basis: "logged",
    },
  ],
  skipped: {},
  refused: {},
};
const OLDER = made({
  startsAt: "2026-11-12T01:30:00.000Z",
  resetsAt: "2026-11-12T06:30:00.000Z",
  families: [family({ project: "</script>", runs: 1, sessions: [use(), use({ id: RUN })] })],
});

test("window panel: a window made from the page's own packed rows is the one made from all the data", () => {
  const data = { ...PAGE, windows: [made(), OLDER] };
  const all = pageViews(model(data));
  const packed = pageViews(model(unpackData(packData(data))));
  assert.deepEqual([...all.windows.keys()], ["2026-11-12T07:20:00.000Z", "2026-11-12T01:30:00.000Z"]);
  assert.equal(all.windowRuns.size, 1);
  for (const name of ["windows", "windowRuns"] as const) {
    assert.deepEqual(
      [...packed[name]].map(([key, make]) => [key, make()]),
      [...all[name]].map(([key, make]) => [key, make()]),
    );
  }
  assert.ok(renderPage(model(data)).includes(all.windows.get("2026-11-12T07:20:00.000Z")?.() ?? "none"));
});

const sectionsOf = (html: string): string[] => html.split(/(?=<section data-panel=)/).slice(1);

test("window panel: without the field there is no section and no line in the View menu, and the rest is the same", () => {
  const without = renderPage(model(PAGE));
  const withIt = renderPage(model({ ...PAGE, windows: [made()] }));
  assert.doesNotMatch(without, /limits-window|5-hour limit went/);
  assert.match(
    withIt,
    /<input type="checkbox" data-panel-toggle="limits-window" checked> Where the 5-hour limit went/,
  );
  const rest = sectionsOf(withIt).filter((s) => !s.includes('data-panel="limits-window"'));
  const line = /<label><input type="checkbox" data-panel-toggle="limits-window"[^\n]*\n/;
  assert.deepEqual(
    rest.map((s) => s.replace(line, "")),
    sectionsOf(without),
  );
  assert.doesNotMatch(renderPage(model({ ...PAGE, windows: [] })), /limits-window/);
});

test("window panel: no session id is in a table of a board or in the status object, and the page has it", async () => {
  const { data, reader, config, env } = localData((store) => {
    upsertRequests(store, [request("secret-session-id", "2026-12-01T10:05:00.000Z", 1)]);
    reading(store, "2026-12-01T10:10:00.000Z", 60, "2026-12-01T15:00:00.000Z");
  });
  const tables = collectTables(
    reader,
    config,
    {
      projects: "all",
      tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
      byHour: true,
    },
    { now: NOW, home: env.dir, local: true },
  );
  reader.close();
  assert.doesNotMatch(JSON.stringify(tables), /secret-session-id/);
  const status = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, NOW);
  assert.equal(status.code, 0);
  assert.doesNotMatch(status.out, /secret-session-id/);
  assert.match(localPage(data), /claude --resume secret-session-id/);
});

test("window panel: a session id that is no plain id is never put into a command to copy", () => {
  const { data, reader } = localData((store) => {
    upsertRequests(store, [
      request("1a2b3c4d-0000-4000-8000-000000000001", "2026-12-01T10:05:00.000Z", 1),
      request("x; touch hacked", "2026-12-01T10:06:00.000Z", 1),
      request("--dangerously-skip-permissions", "2026-12-01T10:07:00.000Z", 1),
    ]);
    reading(store, "2026-12-01T10:10:00.000Z", 60, "2026-12-01T15:00:00.000Z");
  });
  reader.close();
  const html = localPage(data);
  assert.deepEqual(
    [...html.matchAll(/data-copy="claude --resume ([^"]*)"/g)].map((m) => m[1]),
    ["1a2b3c4d-0000-4000-8000-000000000001"],
  );
  assert.doesNotMatch(html, /resume (x;|--dang)/);
});

// ---- the script -------------------------------------------------------------------------------------------------------

// The hand-made document of `tests/sinks/week-interact.test.ts`: only the calls `interact` makes.
class El {
  attrs = new Map<string, string>();
  hidden = false;
  disabled = false;
  open = false;
  value = "";
  textContent = "";
  tagName = "DIV";
  focused = 0;
  style: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle: () => false, contains: () => false };
  inside: Record<string, El> = {};
  constructor(attrs: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
  matches(selector: string): boolean {
    return selector === "select[data-w5-pick]" && this.attrs.has("data-w5-pick");
  }
  closest(selector: string): El | null {
    return this.inside[selector] ?? null;
  }
  querySelector() {
    return null;
  }
  insertAdjacentHTML(_where: string, _html: string): void {}
  focus() {
    this.focused++;
  }
  getBoundingClientRect() {
    return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }
}

const NEW = "2026-11-12T07:20:00.000Z";
const OLD = "2026-11-12T01:30:00.000Z";

/** A page that shows the window NEW and makes the window OLD when it is asked for. */
function windowPage(hash = "") {
  const handlers = new Map<string, (event: unknown) => void>();
  const location = { hash, pathname: "/", search: "" };
  const writes: string[] = [];
  const move = (_s: unknown, _t: string, url: string): void => {
    writes.push(url);
    location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
  };
  const select = new El({ "data-w5-pick": "" });
  const newest = new El({ "data-w5": NEW });
  const older = new El({ "data-w5": OLD });
  const running = new El({ "data-w5-of": NEW });
  const newFold = new El({ "data-w5-more": "" });
  const oldFold = new El({ "data-w5-more": "" });
  const copy = new El({ "data-js": "" });
  const runs = new El();
  runs.hidden = true;
  const run = new El({ "data-w5-run": "w5-1" });
  const lists: Record<string, El[]> = {
    "select[data-w5-pick]": [select],
    "select[data-w5-pick] option": [new El({ value: NEW }), new El({ value: OLD })],
    ".w5[data-w5]": [newest],
    "[data-w5-of]": [running],
    "[data-w5-more]": [newFold],
    "[data-w5-run]": [],
  };
  let blocksMade = 0;
  let runsMade = 0;
  newest.insertAdjacentHTML = (where, html) => {
    assert.deepEqual([where, html], ["afterend", "<older>"]);
    blocksMade++;
    copy.hidden = true;
    lists[".w5[data-w5]"]?.push(older);
    lists["[data-w5-more]"]?.push(oldFold);
    lists["[data-js]"] = [copy];
  };
  runs.insertAdjacentHTML = (where, html) => {
    assert.deepEqual([where, html], ["beforeend", "<runs>"]);
    runsMade++;
    lists["[data-w5-run]"]?.push(run);
  };
  const doc = {
    documentElement: new El(),
    body: new El(),
    activeElement: null,
    defaultView: {
      location,
      history: { replaceState: move, pushState: () => assert.fail("a choice here is no step of Back") },
      scrollX: 0,
      scrollY: 0,
      addEventListener: () => {},
    },
    querySelector: (s: string) => (s === "main" ? new El({ "data-today": DAY }) : (lists[s]?.[0] ?? null)),
    querySelectorAll: (s: string) => lists[s] ?? [],
    getElementById: (id: string) => (id === "w5-1" ? runs : null),
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
  } as unknown as Document;
  const views = (): PageViews => ({
    ...NO_VIEWS,
    windows: new Map([[OLD, () => "<older>"]]),
    windowRuns: new Map([["w5-1", () => "<runs>"]]),
  });
  return {
    doc,
    views,
    lists,
    writes,
    location,
    select,
    newest,
    older,
    running,
    newFold,
    oldFold,
    copy,
    runs,
    made: () => [blocksMade, runsMade],
    pick(value: string) {
      select.value = value;
      handlers.get("change")?.({ target: select });
    },
    toggle(fold: El, open: boolean) {
      fold.open = open;
      handlers.get("toggle")?.({ target: fold });
    },
    click(button: El) {
      button.inside.button = button;
      handlers.get("click")?.({ target: button, preventDefault() {} });
    },
    key(target: El, key: string) {
      handlers.get("keydown")?.({ target, key, preventDefault() {} });
    },
  };
}

test("window panel: interact: the button of the used-up window shows it, and the choice of windows has the focus", () => {
  const page = windowPage();
  interact(page.doc, { views: page.views });
  page.click(new El({ "data-set-w5": OLD }));
  assert.deepEqual([page.newest.hidden, page.older.hidden, page.running.hidden], [true, false, true]);
  assert.equal(page.select.value, OLD);
  assert.equal(page.select.focused, 1);
});

test("window panel: interact: picking a window makes it, shows it alone and keeps it in the address", () => {
  const page = windowPage();
  interact(page.doc, { views: page.views });
  assert.equal(page.newest.hidden, false);
  assert.equal(page.select.value, NEW);
  assert.deepEqual(page.made(), [0, 0], "the first screen makes nothing");
  page.pick(OLD);
  assert.deepEqual([page.newest.hidden, page.older.hidden, page.running.hidden], [true, false, true]);
  assert.equal(page.copy.hidden, false, "a button that needs the script shows in a part made later too");
  assert.equal(new URLSearchParams(page.location.hash.slice(1)).get("w5"), OLD);
  page.pick(NEW);
  assert.deepEqual([page.newest.hidden, page.older.hidden, page.running.hidden], [false, true, false]);
  assert.equal(page.location.hash, "", "the first window is not written");
  page.pick(OLD);
  assert.deepEqual(page.made(), [1, 0], "a window is made once");
});

test("window panel: interact: a window in the address is shown, an unknown one is the first", () => {
  const known = windowPage(`#w5=${encodeURIComponent(OLD)}`);
  interact(known.doc, { views: known.views });
  assert.deepEqual([known.newest.hidden, known.older.hidden, known.select.value], [true, false, OLD]);
  const unknown = windowPage("#w5=2026-01-01T00%3A00%3A00.000Z");
  interact(unknown.doc, { views: unknown.views });
  assert.deepEqual([unknown.newest.hidden, unknown.select.value], [false, NEW]);
  assert.deepEqual(unknown.made(), [0, 0]);
});

test("window panel: interact: the opened fold is kept in the address, for every window and over a refresh", () => {
  const page = windowPage();
  const handle = interact(page.doc, { views: page.views });
  assert.equal(page.newFold.open, false);
  page.toggle(page.newFold, true);
  assert.equal(page.location.hash, "#w5more=1");
  page.pick(OLD);
  assert.equal(page.oldFold.open, true);
  // the page loaded again: new markup, closed
  page.newFold.open = false;
  page.oldFold.open = false;
  handle.refresh();
  assert.deepEqual([page.newFold.open, page.oldFold.open], [true, true]);
  assert.equal(page.older.hidden, false);
  const writes = page.writes.length;
  page.toggle(page.oldFold, true);
  assert.equal(page.writes.length, writes, "a fold the script opened itself changes nothing");
  page.toggle(page.oldFold, false);
  assert.equal(new URLSearchParams(page.location.hash.slice(1)).has("w5more"), false);
});

test("window panel: interact: a session's runs open in place and close, and are made once", () => {
  const page = windowPage();
  interact(page.doc, { views: page.views });
  const button = new El({ "data-w5-family": "", "aria-expanded": "false", "aria-controls": "w5-1" });
  page.click(button);
  assert.deepEqual([page.runs.hidden, button.getAttribute("aria-expanded")], [false, "true"]);
  page.click(button);
  assert.deepEqual([page.runs.hidden, button.getAttribute("aria-expanded")], [true, "false"]);
  page.click(button);
  assert.deepEqual(page.made(), [0, 1]);
  assert.deepEqual(page.writes, [], "an open session is not part of the address");
});

test("window panel: interact: the arrows move between the steps of the window on show", () => {
  const page = windowPage();
  const steps = [0, 1, 2].map((i) => new El({ "data-w5-step": "", tabindex: i === 0 ? "0" : "-1" }));
  for (const el of steps) el.inside = { "[data-w5-step]": el, ".w5": page.newest };
  const other = new El({ "data-w5-step": "", tabindex: "0" });
  other.inside = { "[data-w5-step]": other, ".w5": page.older };
  page.lists["[data-w5-step]"] = [...steps, other];
  interact(page.doc, { views: page.views });
  const [first, second, third] = steps as [El, El, El];
  page.key(first, "ArrowRight");
  assert.deepEqual([first.focused, second.focused], [0, 1]);
  assert.deepEqual(
    steps.map((s) => s.getAttribute("tabindex")),
    ["-1", "0", "-1"],
  );
  page.key(third, "ArrowRight");
  assert.equal(other.focused, 0, "the last step has none after it");
  assert.equal(other.getAttribute("tabindex"), "0", "another window keeps its own stop");
  page.key(second, "ArrowLeft");
  assert.equal(first.focused, 1);
  assert.deepEqual(page.writes, [], "the page's own days do not move");
});
