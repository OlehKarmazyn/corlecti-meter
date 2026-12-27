import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { costLogged, usePricingTable } from "../../src/pricing/cost.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { limitWeekUsage } from "../../src/rollup/limit-week.js";
import { readSnapshot, windowCost } from "../../src/rollup/read.js";
import { localDay } from "../../src/rules/day.js";
import {
  insertEvents,
  openStore,
  type RequestInput,
  upsertRequests,
  upsertSession,
} from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { readSessionModelTokens, readSessionRows } from "../../src/store/pricing.js";
import { readCwdRows } from "../../src/store/rollup.js";
import { type Env, run, tempEnv } from "../cli/rollup-helpers.js";
import { CHANGE, DOUBLED, datedTable } from "../pricing/dated-table.js";
import { fillRandomStore } from "../store/random-store.js";

// One price changes in the middle of a day and of a session: from 12:00 UTC on 2026-10-15 claude-opus-5-5 costs twice as much.
// 1 000 000 input tokens of it are $4.00 before and $8.00 from then on; of claude-haiku-4-5 $1.00 at any time. Every figure
// below is counted by hand from that, and each is read in two time zones. The table is injected: the real one has no dated price.

const ZONES = ["Europe/Warsaw", "America/St_Johns"] as const;
const NOW = "2026-10-15T14:00:00.000Z";
const PLAN = { tier: null, name: null, origin: null } as never;

let restore: () => void = () => {};
beforeEach(() => {
  restore = usePricingTable(datedTable());
});
afterEach(() => restore());

let made = 0;
/** One request of a million input tokens. */
function request(session: string, tsUtc: string, more: Partial<RequestInput> = {}): RequestInput {
  made += 1;
  return {
    tsUtc: `${tsUtc}:00.000Z`,
    tool: "claude_code",
    sessionId: session,
    model: "claude-opus-5-5",
    messageId: `msg_${made}`,
    requestKey: `req_${made}`,
    input: 1_000_000,
    projectRoot: "/work/app",
    cwd: "/work/app",
    ...more,
  };
}

function seeded(zone: string, fill: (store: ReturnType<typeof openStore>) => void): Env {
  const env = tempEnv({ timezone: zone });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  fill(store);
  store.close();
  return env;
}

/** Session "sess-across" spends $4 in the folder `app-src` before the change and $8 in `app-docs` after it; "web" $1 of haiku after it. $13 in all. */
function logged(zone: string): Env {
  return seeded(zone, (store) => {
    upsertRequests(store, [
      request("sess-across", "2026-10-15T11:50", { cwd: "/work/app-src" }),
      request("sess-across", "2026-10-15T12:10", { cwd: "/work/app-docs" }),
      request("web", "2026-10-15T12:20", {
        model: "claude-haiku-4-5",
        projectRoot: "/work/web",
        cwd: "/work/web",
      }),
    ]);
    writeLimitReadings(
      store,
      [
        {
          at: "2026-10-15T12:30:00.000Z",
          window: "five_hour",
          utilization: 40,
          resetsAt: "2026-10-15T15:00:00.000Z",
          source: "manual",
        },
        {
          at: "2026-10-15T12:30:00.000Z",
          window: "seven_day",
          utilization: 10,
          resetsAt: "2026-10-18T12:00:00.000Z",
          source: "manual",
        },
      ],
      PLAN,
    );
  });
}

async function json(env: Env, argv: string[]): Promise<Record<string, unknown>> {
  const result = await run([...argv, "--db", env.db, "--config", env.config], env, NOW);
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out);
}

/** The period record of `query --period <p> --json`, with the dollars of its rows by project and by model, and of its days. */
async function periodOf(env: Env, period: string) {
  const found = (await json(env, ["query", "--period", period, "--json"])) as {
    totals: { cost_usd: number; cost_logged_usd: number };
    rows: { project: string; model: string; cost_usd: number }[];
    days: { date: string; cost_usd: number }[];
  };
  const by = (key: "project" | "model"): Record<string, number> => {
    const sums: Record<string, number> = {};
    for (const row of found.rows) sums[row[key]] = (sums[row[key]] ?? 0) + row.cost_usd;
    return sums;
  };
  const days = Object.fromEntries(
    found.days.filter((d) => d.cost_usd !== 0).map((d) => [d.date, d.cost_usd]),
  );
  return { ...found.totals, projects: by("project"), models: by("model"), days };
}

for (const zone of ZONES) {
  test(`a day, a month, projects and models add up across the change (${zone})`, async () => {
    const env = logged(zone);
    for (const period of ["2026-10-15", "2026-10"]) {
      const found = await periodOf(env, period);
      assert.deepEqual(found.projects, { app: 12, web: 1 }, period);
      assert.deepEqual(found.models, { "claude-opus-5-5": 12, "claude-haiku-4-5": 1 }, period);
      assert.equal(found.cost_usd, 13, period);
      assert.equal(found.cost_logged_usd, 13, period);
      if (period === "2026-10") assert.deepEqual(found.days, { "2026-10-15": 13 });
    }
  });

  test(`the folders of a project split the cost by the price of their own time (${zone})`, async () => {
    const env = logged(zone);
    const found = await json(env, ["query", "--period", "2026-10-15", "--by", "folder", "--json"]);
    const app = (found.folders as { project: string; folders: { folder: string; cost: number }[] }[]).find(
      (p) => p.project === "app",
    );
    assert.deepEqual(
      app?.folders.map((f) => [f.folder, f.cost]),
      [
        ["app-docs", 8],
        ["app-src", 4],
      ],
    );
  });

  test(`a five-hour window and meter session add up across the change (${zone})`, async () => {
    const env = logged(zone);
    const window = await json(env, ["window", "--at", "2026-10-15T12:00:00Z", "--json"]);
    assert.equal((window.totals as { cost_usd: number }).cost_usd, 13);
    assert.deepEqual(
      (window.families as { project: string; cost_usd: number }[]).map((f) => [f.project, f.cost_usd]),
      [
        ["app", 12],
        ["web", 1],
      ],
    );
    const session = await json(env, ["session", "sess-across", "--json"]);
    assert.equal((session.use as { cost_usd: number }).cost_usd, 12);
    assert.deepEqual(
      (session.steps as { from: string; cost_usd: number }[]).map((s) => [s.from, s.cost_usd]),
      [
        ["2026-10-15T11:50:00.000Z", 4],
        ["2026-10-15T12:10:00.000Z", 8],
      ],
    );
  });

  test(`the running limit week adds up across the change (${zone})`, () => {
    const env = logged(zone);
    const store = openStore(env.db);
    const week = limitWeekUsage(
      store,
      readSnapshot(store, zone),
      { timezone: zone, hostLabel: "testhost", aliases: {}, groups: {} },
      { now: NOW, home: "/nobody" },
    );
    assert.equal(week?.period.totals.cost_usd, 13);
    store.close();
  });

  test(`a window that begins and ends off the quarter hour prices each minute by its time (${zone})`, () => {
    const env = seeded(zone, (store) =>
      upsertRequests(store, [
        request("s", "2026-10-15T11:56"),
        request("s", "2026-10-15T12:01"),
        request("s", "2026-10-15T12:09"),
      ]),
    );
    const store = openStore(env.db);
    const cost = windowCost(store, readSnapshot(store, zone), {
      from: "2026-10-15T11:55:00.000Z",
      to: "2026-10-15T12:05:00.000Z",
    });
    assert.equal(cost.costUsd, 12);
    store.close();
  });

  test(`Claude Code's own figure is split by each part's own price, and calibrates by it (${zone})`, async () => {
    // $4 on the 14th and $8 on the 15th after the change, $18 by Claude Code: 1.5 times the list price
    const env = seeded(zone, (store) => {
      upsertRequests(store, [
        request("cc", "2026-10-14T12:00"),
        request("cc", "2026-10-15T13:00"),
        // no figure of its own: $8 logged, times 1.5
        request("bare", "2026-10-15T13:05", { projectRoot: "/work/web", cwd: "/work/web" }),
      ]);
      upsertSession(store, {
        sessionId: "cc",
        tool: "claude_code",
        projectRoot: "/work/app",
        lastTs: "2026-10-15T13:00:00.000Z",
        ccCostUsd: 18,
        ccModelUsage: '{"claude-opus-5-5":{"costUSD":18}}',
      });
    });
    assert.deepEqual((await periodOf(env, "2026-10-14")).projects, { app: 6 });
    assert.deepEqual((await periodOf(env, "2026-10-15")).projects, { app: 12, web: 12 });
  });

  test(`a continued session's own figure is netted first and then split by each part's price (${zone})`, async () => {
    // the successor's figure restores the $6 of its predecessor: $18 of its own over $4 before and $8 after the change
    const env = seeded(zone, (store) => {
      upsertRequests(store, [
        request("first", "2026-10-14T11:00", { projectRoot: "/work/web", cwd: "/work/web" }),
        request("next", "2026-10-14T11:30"),
        request("next", "2026-10-15T12:30"),
      ]);
      const own = (sessionId: string, lastTs: string, ccCostUsd: number) =>
        upsertSession(store, {
          sessionId,
          tool: "claude_code",
          lastTs,
          ccCostUsd,
          ccModelUsage: JSON.stringify({ "claude-opus-5-5": { costUSD: ccCostUsd } }),
        });
      own("first", "2026-10-14T11:00:00.000Z", 6);
      own("next", "2026-10-15T12:30:00.000Z", 24);
      insertEvents(store, [
        {
          type: "continued_in",
          tsUtc: "2026-10-14T11:10:00.000Z",
          sessionId: "first",
          payload: { successorSessionId: "next" },
        },
      ]);
    });
    assert.deepEqual((await periodOf(env, "2026-10-14")).projects, { app: 6, web: 6 });
    assert.deepEqual((await periodOf(env, "2026-10-15")).projects, { app: 12 });
  });
}

test("a row with tokens on both sides of a change stays one row, with each side's tokens apart", () => {
  const env = logged("UTC");
  const store = openStore(env.db);
  const rows = readSessionRows(store, (at) => localDay(at, "UTC"), ["sess-across"]);
  assert.deepEqual(
    rows.map((r) => [r.day, r.requests, r.input, r.byPrice?.map((p) => [p.at, p.input])]),
    [
      [
        "2026-10-15",
        2,
        2_000_000,
        [
          ["", 1_000_000],
          [CHANGE, 1_000_000],
        ],
      ],
    ],
  );
  const tokens = readSessionModelTokens(store).filter((r) => r.sessionId === "sess-across");
  assert.deepEqual(
    tokens.map((r) => [r.model, r.input, r.byPrice?.length]),
    [["claude-opus-5-5", 2_000_000, 2]],
  );
  upsertRequests(store, [
    request("one", "2026-10-15T11:00", { cwd: "/work/app-src" }),
    request("one", "2026-10-15T13:00", { cwd: "/work/app-src" }),
  ]);
  const cwd = readCwdRows(store, (at) => localDay(at, "UTC")).filter((r) => r.sessionId === "one");
  assert.deepEqual(
    cwd.map((r) => [r.cwd, r.requests, r.byPrice?.length]),
    [["/work/app-src", 2, 2]],
  );
  // a row on one side only says which, and has nothing apart
  const web = readSessionRows(store, (at) => localDay(at, "UTC"), ["web"]);
  assert.deepEqual(
    web.map((r) => [r.at, r.byPrice]),
    [[CHANGE, undefined]],
  );
  store.close();
});

// Made-up stores (the seeds of the summary's test), with a change in the middle of their weeks: whatever a read folds, its
// logged cost is what the single requests of it cost, each at its own time.
test("the rows of every read cost what their requests cost one by one, with changes among them", () => {
  const second = datedTable("2026-10-07T09:45");
  const prices = [...(second.models["claude-opus-5-5"] ?? [])];
  prices.push({ ...DOUBLED, input: 2, from: "2026-10-20T00:00" });
  const off = usePricingTable({ ...second, models: { ...second.models, "claude-opus-5-5": prices } });
  try {
    for (let seed = 1; seed <= 12; seed++) {
      const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-dated-")), "m.db"));
      fillRandomStore(store, seed);
      const single = new Map<string, number>();
      let requests = 0;
      for (const r of store.db.prepare("SELECT * FROM requests").all()) {
        const cost = costLogged({
          model: String(r.model),
          at: String(r.ts_utc),
          input: Number(r.input),
          output: Number(r.output),
          cacheRead: Number(r.cache_read),
          cacheW5m: Number(r.cache_w5m),
          cacheW1h: Number(r.cache_w1h),
        }).costUsd;
        const day = localDay(String(r.ts_utc), "Asia/Kathmandu");
        for (const key of [`${r.session_id} ${day}`, `${r.session_id}`]) {
          single.set(key, (single.get(key) ?? 0) + cost);
        }
        requests += 1;
      }
      const dayOf = (at: string): string => localDay(at, "Asia/Kathmandu");
      const near = (found: Map<string, number>, what: string): void => {
        for (const [key, cost] of found) {
          const want = single.get(key) ?? 0;
          assert.ok(
            Math.abs(cost - want) <= 1e-9 * Math.max(1, want),
            `seed ${seed} ${what} ${key}: ${cost} ${want}`,
          );
        }
      };
      const sum = <T>(
        rows: T[],
        keyOf: (row: T) => string,
        costOf: (row: T) => number,
      ): Map<string, number> => {
        const sums = new Map<string, number>();
        for (const row of rows) sums.set(keyOf(row), (sums.get(keyOf(row)) ?? 0) + costOf(row));
        return sums;
      };
      const rows = readSessionRows(store, dayOf);
      assert.equal(
        rows.reduce((n, r) => n + r.requests, 0),
        requests,
      );
      near(
        sum(
          rows,
          (r) => `${r.sessionId} ${r.day}`,
          (r) => costLogged(r).costUsd,
        ),
        "days",
      );
      near(
        sum(
          readCwdRows(store, dayOf),
          (r) => `${r.sessionId} ${r.day}`,
          (r) => costLogged(r).costUsd,
        ),
        "folders",
      );
      near(
        sum(
          readSessionModelTokens(store),
          (r) => r.sessionId,
          (r) => costLogged(r).costUsd,
        ),
        "models",
      );
      store.close();
    }
  } finally {
    off();
  }
});
