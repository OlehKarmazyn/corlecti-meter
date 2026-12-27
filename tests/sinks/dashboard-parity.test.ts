import assert from "node:assert/strict";
import { test } from "node:test";
import { type Config, loadConfig } from "../../src/config/index.js";
import { boardViews, settingsOf } from "../../src/config/settings.js";
import type { DashboardData, Row, Slot } from "../../src/contract/dashboard.js";
import type { PeriodObject } from "../../src/contract/period.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { readSnapshot, rollupInputs } from "../../src/rollup/read.js";
import { promptsByModel, promptsByProject, type RollupInputs, rollup } from "../../src/rollup/rollup.js";
import { periodWindow } from "../../src/rollup/time.js";
import { assertScriptEmbeddable, buildLocalData } from "../../src/sinks/dashboard/local.js";
import { decodeTable } from "../../src/sinks/dashboard/web/decode.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { insertPrompts, openStore, upsertRequests, upsertSession } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { readPromptModelMinutes } from "../../src/store/rollup.js";
import { openReader, type Reader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { ingestFixtures, tempEnv } from "../cli/rollup-helpers.js";
import { TABLE_SPECS_FOR_TEST } from "./web-specs.js";

const NOW = "2026-10-09T12:00:00.000Z";
const SLOTS: Slot[] = ["usage", "activity", "prompts", "hours", "limits", "limitsNow", "limitCurve"];

/** The synthetic fixture store with two literal limit snapshots: a finished week with a split and the current fetch. */
async function fixtureStore<T>(use: (reader: Reader, config: Config, home: string) => T): Promise<T> {
  const env = tempEnv({ limits: { publish: true } });
  await ingestFixtures(env);
  const store = openStore(env.db);
  writeLimitSnapshot(
    store,
    "2026-10-02T10:00:00.000Z",
    [{ window: "seven_day", utilization: 55, resetsAt: "2026-10-07T19:59:59.815Z" }],
    {
      windowStartedAt: "2026-09-30T20:00:00.000Z",
      asOf: "2026-10-02T09:59:00.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 80, percentOfLimit: 44 },
        { key: "cowork", displayName: "Cowork", percent: 20, percentOfLimit: 11 },
      ],
    },
    { tier: "max_5x", name: "Max 5x" },
  );
  writeLimitSnapshot(
    store,
    "2026-10-09T10:00:00.000Z",
    [
      { window: "five_hour", utilization: 12, resetsAt: "2026-10-09T14:00:00.000Z" },
      { window: "seven_day", utilization: 31, resetsAt: "2026-10-14T19:59:59.815Z" },
    ],
    null,
    { tier: "max_5x", name: "Max 5x" },
  );
  store.close();
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return use(reader, loadConfig({ path: env.config, env: { HOME: env.dir } }), env.dir);
  } finally {
    reader.close();
  }
}

const fixtureData = (): Promise<DashboardData> =>
  fixtureStore((reader, config, home) => buildLocalData(reader, config, NOW, home));

/** Rows as Map answers `query_dataset`: `key` first, integer and money as decimal strings, three rows a page. */
function pages(slot: Slot, rows: Row[]): { columns: string[]; rows: unknown[][] }[] {
  const spec = TABLE_SPECS_FOR_TEST[slot];
  const columns = ["key", ...spec.map((c) => c.id)];
  const answered = rows.map((row, i) => [
    `synthetic-key-${i}`,
    ...spec.map((c) => {
      const cell = row[c.id];
      return (c.type === "integer" || c.type === "money") && typeof cell === "number" ? String(cell) : cell;
    }),
  ]);
  const result: { columns: string[]; rows: unknown[][] }[] = [];
  for (let i = 0; i < answered.length; i += 3) result.push({ columns, rows: answered.slice(i, i + 3) });
  return result;
}

function throughTheBoard(a: DashboardData): DashboardData {
  const b: DashboardData = { ...a };
  for (const slot of SLOTS) {
    const rows = a[slot];
    if (rows === undefined) continue;
    const decoded = decodeTable(
      slot,
      TABLE_SPECS_FOR_TEST[slot].map((c) => ({ id: c.id, type: c.type })),
      pages(slot, rows),
    );
    assert.ok(decoded.ok, slot);
    if (decoded.ok) {
      assert.equal(decoded.skipped, 0, slot);
      b[slot] = decoded.rows;
    }
  }
  return b;
}

test("the fixture store gives every slot, so the parity below is not vacuous", async () => {
  const a = await fixtureData();
  for (const slot of SLOTS) assert.ok((a[slot]?.length ?? 0) > 0, slot);
  assert.equal(a.today, "2026-10-09");
  assert.equal(a.asOf.source, "ingest");
  assert.ok(a.asOf.at !== null);
  assert.deepEqual(a.skipped, {});
});

test("rows encoded as query_dataset pages and decoded are the rows the local builder made", async () => {
  const a = await fixtureData();
  const b = throughTheBoard(a);
  assert.deepStrictEqual(a, b);
});

test("the running limit week is counted from its reset on the local page only: the board carries whole days", async () => {
  const local = await fixtureData();
  assert.equal(local.limitWeek?.startsAt, "2026-10-07T20:00:00.000Z");
  assert.equal(model(local).week?.exact, true);
  const { limitWeek: _week, ...rows } = local;
  const board = throughTheBoard({ ...rows, asOf: { source: "board", at: NOW } });
  assert.equal(model(board).week?.exact, false);
  assert.equal(model(board).week?.startDay, "2026-10-07");
  const all = { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true };
  const published = await fixtureStore((reader, config, home) =>
    collectTables(reader, config, { projects: "all", tables: all, byHour: true }, { now: NOW, home }),
  );
  assert.ok("limitsNow" in published && !("limitWeek" in published));
});

test("the model of the decoded rows equals the model of the local rows", async () => {
  const a = await fixtureData();
  assert.deepStrictEqual(model(a), model(throughTheBoard(a)));
});

/** Request days of a store: one request of $4.00 (1 000 000 input tokens of claude-opus-5-5) a day, per project, or of a named model. */
function storeOf(
  days: readonly (readonly [string, string, string?])[],
  costOnly?: { lastTs: string; ccCostUsd: number },
) {
  const env = tempEnv();
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(
    store,
    days.map(([date, project, name = "claude-opus-5-5"]) => ({
      tsUtc: `${date}T10:00:00.000Z`,
      tool: "claude_code",
      sessionId: `s-${project}-${date}`,
      model: name,
      messageId: `msg_${project}_${date}`,
      requestKey: `req_${project}_${date}`,
      input: 1_000_000,
      output: 0,
      projectRoot: `/work/${project}`,
    })),
  );
  if (costOnly !== undefined) {
    upsertSession(store, {
      sessionId: "s-cost-only",
      tool: "claude_code",
      projectRoot: "/work/alpha",
      firstTs: costOnly.lastTs,
      ccModelUsage: "{}",
      ...costOnly,
    });
  }
  store.close();
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
    // the rows are written straight to the store, so the time of the last ingest run is given here
    const data = buildLocalData(reader, config, NOW, env.dir);
    const page = model({ ...data, asOf: { source: "ingest", at: NOW } });
    const snapshot = readSnapshot(reader, "UTC");
    const trendOf = (kind: "last7" | "last30" | "today") => {
      const window = periodWindow({ kind, tz: "UTC" }, NOW);
      const dims = { tz: "UTC", host: "testhost", aliases: {}, groups: {}, home: env.dir };
      return rollup(rollupInputs(snapshot, window), { ...dims, kind: window.kind as "last7" }, { now: NOW })
        .trend;
    };
    const today = page.days[page.days.length - 1];
    assert.ok(today);
    for (const [ours, theirs] of [
      [page.last7.period.trend, trendOf("last7")],
      [page.last30.period.trend, trendOf("last30")],
      [today.period.trend, trendOf("today")],
    ] as const) {
      assert.deepEqual(ours, theirs, "the page and the rollup say the same");
    }
    return { last7: page.last7.period.trend, last30: page.last30.period.trend, today: today.period.trend };
  } finally {
    reader.close();
  }
}

// NOW is 9 October: the last 7 days start on the 3rd, the 7 days before them on 26 September.

test("a history that starts one day into the previous window: no percentage on the page and in the rollup, the counts stay", () => {
  const trend = storeOf([
    ["2026-09-27", "alpha"],
    ["2026-10-04", "alpha"],
    ["2026-10-05", "alpha"],
  ]);
  assert.equal(trend.last7.cost_change_pct, null);
  assert.equal(trend.last7.cost_usd, 4);
  assert.equal(trend.last7.requests, 1);
  assert.equal(trend.last30.cost_change_pct, null);
});

test("a session with a cost and no request, before the first request, is a day of the page as of the rollup", () => {
  // 7 days: 3 to 9 October, the 7 before them from 26 September; the first request is on the 28th
  const requests = [
    ["2026-09-28", "alpha"],
    ["2026-10-04", "alpha"],
  ] as const;
  const session = { lastTs: "2026-09-26T10:00:00.000Z", ccCostUsd: 2 };
  // $4.00 against $6.00: the cost of the 26th counts, and the history covers the window
  const trend = storeOf(requests, session);
  assert.equal(trend.last7.cost_usd, 6);
  assert.equal(trend.last7.cost_change_pct, -33.3);
  assert.equal(storeOf(requests).last7.cost_change_pct, null);
});

test("a history that starts on the previous window's first day covers it: the percentage stays", () => {
  const trend = storeOf([
    ["2026-09-26", "alpha"],
    ["2026-10-04", "alpha"],
    ["2026-10-05", "alpha"],
  ]);
  assert.equal(trend.last7.cost_change_pct, 100);
});

test("a model without a price on either side: no percentage on the page and in the rollup, the cost that was counted stays", () => {
  const priced = [
    ["2026-09-26", "alpha"],
    ["2026-10-04", "alpha"],
    ["2026-10-05", "alpha"],
  ] as const;
  const before = storeOf([...priced, ["2026-09-28", "alpha", "claude-next-9"]]);
  assert.equal(before.last7.cost_usd, 4);
  assert.equal(before.last7.cost_change_pct, null);
  const now = storeOf([...priced, ["2026-10-06", "alpha", "claude-next-9"]]);
  assert.equal(now.last7.cost_usd, 4);
  assert.equal(now.last7.cost_change_pct, null);
});

test("a project younger than the store does not shorten the history: the window before it really had none of it", () => {
  const trend = storeOf([
    ["2026-07-01", "alpha"],
    ["2026-09-28", "alpha"],
    ["2026-10-04", "newer"],
    ["2026-10-05", "newer"],
    ["2026-10-06", "newer"],
  ]);
  assert.equal(trend.last7.cost_change_pct, 200);
  assert.equal(trend.last30.cost_change_pct, null, "the 30 days before cost nothing: no change against 0");
});

test("the fixture page counts sessions: 0 for a day with none, 2 over 30 days", async () => {
  const page = model(await fixtureData());
  assert.equal(page.days[page.days.length - 1]?.period.totals.sessions, 0);
  assert.equal(page.last30.period.totals.sessions, 2);
});

test("without a store the local data has no row and no other slot, and its costs are unknown", () => {
  const env = tempEnv();
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const a = buildLocalData(null, config, NOW, env.dir);
  assert.deepEqual(a, {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-09",
    asOf: { source: "ingest", at: null },
    usage: [],
    skipped: {},
    refused: {},
    settings: settingsOf(config).map((s) => ({
      key: s.key,
      label: s.label,
      group: s.group,
      value: JSON.stringify(s.value),
      change: s.change,
      help: s.help,
    })),
    boards: boardViews(config),
  });
  assert.equal(model(a).days[0]?.period.totals.cost_usd, null);
});

test("a script holding a closing script tag in any case, or an HTML comment opener, is refused", () => {
  assert.throws(() => assertScriptEmbeddable('var a = "</script>";'), /closing script tag/);
  assert.throws(() => assertScriptEmbeddable('var a = "</ScRiPt >";'), /closing script tag/);
  assert.throws(() => assertScriptEmbeddable('var a = "<!--";'), /comment opener/);
  assert.doesNotThrow(() => assertScriptEmbeddable("var a = 1 < 2;"));
});

test("prompts from before the first day with usage: the page and the rollup leave the same ones out", () => {
  const env = tempEnv();
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-05T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s-first",
      model: "claude-opus-5-5",
      messageId: "msg_first",
      requestKey: "req_first",
      input: 1_000_000,
      output: 0,
      projectRoot: "/work/alpha",
    },
  ]);
  const prompt = (tsUtc: string, sessionId: string) => ({
    tsUtc,
    tool: "claude_code",
    sessionId,
    projectRoot: "/work/alpha",
    chars: 10,
    isSlashCommand: false,
  });
  insertPrompts(store, [
    prompt("2026-10-04T10:00:00.000Z", "s-gone"), // inside both windows, a day before the first request
    prompt("2026-10-05T09:59:00.000Z", "s-first"),
  ]);
  store.close();
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
    const data = buildLocalData(reader, config, NOW, env.dir);
    const page = model({ ...data, asOf: { source: "ingest", at: NOW } });
    const snapshot = readSnapshot(reader, "UTC");
    for (const kind of ["last7", "last30"] as const) {
      const window = periodWindow({ kind, tz: "UTC" }, NOW);
      const inputs: RollupInputs = {
        ...rollupInputs(snapshot, window),
        promptModelMinutes: readPromptModelMinutes(reader),
      };
      const dims = { kind, tz: "UTC", host: "testhost", aliases: {}, groups: {}, home: env.dir };
      const theirs: PeriodObject = rollup(inputs, dims, { now: NOW });
      assert.equal(theirs.totals.prompts, 1, kind);
      assert.equal(page[kind].period.totals.prompts, 1, kind);
      assert.deepEqual([...promptsByProject(inputs, dims, { now: NOW })], [["alpha", 1]], kind);
      assert.deepEqual([...page[kind].prompts], [["alpha", 1]], kind);
      assert.deepEqual([...promptsByModel(inputs, dims, { now: NOW })], [["claude-opus-5-5", 1]], kind);
      assert.deepEqual([...page[kind].modelPrompts], [["claude-opus-5-5", 1]], kind);
    }
  } finally {
    reader.close();
  }
});

test("API value per 1% is the same on the local page and through the board, and n/a for a week worked in after its last reading", () => {
  const usage = (date: string): Row => ({
    date,
    host: "h",
    tool: "claude_code",
    project: "alpha",
    model: "claude-opus-5-5",
    requests: 1,
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    unpriced_tokens: 0,
    cost_usd: 100,
    cost_logged_usd: 100,
    cost_basis: "logged",
  });
  const week = (week_end: string, week_start: string, last: string, over: Row): Row => ({
    ...Object.fromEntries(TABLE_SPECS_FOR_TEST.limits.map((c) => [c.id, null])),
    week_end,
    week_start,
    used_pct: 50,
    level_pct: 50,
    granted_pct: 0,
    complete: true,
    readings: 3,
    last_reading_at: last,
    ...over,
  });
  const data: DashboardData = {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-09",
    asOf: { source: "ingest", at: NOW },
    usage: ["2026-09-20", "2026-09-22", "2026-09-29", "2026-10-02", "2026-10-09"].map(usage),
    limits: [
      week("2026-09-23", "2026-09-16", "2026-09-22T18:00:00.000Z", { cost_usd: 15_000 }),
      // last read on 30 September, worked again on 2 October
      week("2026-10-07", "2026-09-30", "2026-09-30T18:00:00.000Z", { cost_usd: 15_000 }),
      week("2026-10-14", "2026-10-07", "2026-10-09T10:00:00.000Z", {
        cost_usd: 15_000,
        level_pct: 20,
        granted_pct: 30,
        complete: false,
      }),
    ],
    skipped: {},
    refused: {},
  };
  const weeksOf = (d: DashboardData): string =>
    /<section data-panel="limits-weeks"[\s\S]*?<\/section>/.exec(renderPage(model(d)))?.[0] ?? "";
  const local = weeksOf(data);
  assert.equal(weeksOf(throughTheBoard({ ...data, asOf: { source: "board", at: NOW } })), local);
  assert.deepEqual(
    [...local.matchAll(/<td>([^<]*)<\/td><\/tr>/g)].map((m) => m[1]),
    ["≥ $3.00 so far", "n/a", "≥ $3.00"],
  );
});
