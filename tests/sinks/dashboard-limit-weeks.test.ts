import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { readLimitsView, readLimitWeeksView } from "../../src/rollup/limits.js";
import { readSnapshot } from "../../src/rollup/read.js";
import { localDay } from "../../src/rules/day.js";
import { limitsProductPanel, limitsWeeksPanel } from "../../src/sinks/dashboard/web/limits.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";

// "Previous limit weeks", newest first: Week ends · Limit used · API value · API value per 1%.

const FINISHED = {
  weekEnd: "2026-12-02",
  weekStart: "2026-11-25",
  peakPct: 96,
  readings: 18,
  lastReadingAt: "2026-12-02T19:10:00.000Z",
  plan: null,
  costUsd: 1767.004,
  usdPerPct: 18.40629,
  complete: true,
  firstReadingAt: null,
  deltaPct: null,
  pacePct: null,
  stalenessH: null,
  planOrigin: null,
  curve: null,
  startsAt: null,
};

const RUNNING = {
  weekEnd: "2026-12-09",
  weekStart: "2026-12-02",
  peakPct: 22,
  readings: 21,
  lastReadingAt: "2026-12-04T18:52:36.099Z",
  plan: null,
  costUsd: 437.32,
  usdPerPct: 25.72,
  complete: false,
  firstReadingAt: null,
  deltaPct: null,
  pacePct: null,
  stalenessH: null,
  planOrigin: null,
  curve: null,
  startsAt: null,
};

test("dashboard by week: newest first; the running week is marked and counts up to now", () => {
  const html = limitsWeeksPanel([FINISHED, RUNNING], "2026-12-05");
  assert.ok(html.startsWith('<details class="block">\n<summary>Previous limit weeks</summary>'));
  assert.match(
    html,
    /<thead><tr><th scope="col">Week ends<\/th><th scope="col">Limit used<\/th><th scope="col">API value<\/th><th scope="col">API value per 1%<\/th><\/tr><\/thead>/,
  );
  const running =
    '<tr data-week="2026-12-09"><td><button type="button" class="wk-link" data-set-week="2026-12-09">Wed 9 Dec</button> · running</td><td><i style="--w:22%"></i>22%</td><td>$437.32</td><td>$25.72 so far</td></tr>';
  const finished =
    '<tr data-week="2026-12-02"><td><button type="button" class="wk-link" data-set-week="2026-12-02">Wed 2 Dec</button></td><td><i style="--w:96%"></i>96%</td><td>$1,767.00</td><td>$18.41</td></tr>';
  assert.ok(html.includes(running), html);
  assert.ok(html.includes(finished), html);
  assert.ok(html.indexOf(running) < html.indexOf(finished), "newest first");
  assert.match(html, /The running week counts up to now\./);
});

test("dashboard by week: a figure no week has is no column, and the note does not explain it", () => {
  const bare = { usdPerPct: null, peakPct: 4 };
  const html = limitsWeeksPanel(
    [
      { ...FINISHED, ...bare },
      { ...RUNNING, ...bare },
    ],
    "2026-12-05",
  );
  assert.match(html, /<th scope="col">API value<\/th><\/tr>/);
  assert.doesNotMatch(html, /per 1%|—|n\/a/i);
  const costless = { ...bare, costUsd: null };
  const none = limitsWeeksPanel(
    [
      { ...FINISHED, ...costless },
      { ...RUNNING, ...costless },
    ],
    "2026-12-05",
  );
  assert.match(none, /<th scope="col">Limit used<\/th><\/tr>/);
  assert.match(none, /<p class="note">Limit used is the week&#39;s highest reading\.<\/p>/);
});

/** The cells of the last column, newest week first. */
const rates = (html: string): string[] =>
  [...html.matchAll(/<tr data-week=.*?<td>([^<]*)<\/td><\/tr>/g)].map((m) => m[1] ?? "");

test("dashboard by week: without a split, 1% is at least the week's cost over its points, those given back included", () => {
  const html = limitsWeeksPanel(
    [
      { ...FINISHED, usdPerPct: null, costUsd: 480 }, // 480 / 96
      { ...FINISHED, usdPerPct: null, weekEnd: "2026-12-04", costUsd: 250, levelPct: 78, grantedPct: 47 }, // 250 / 125
      { ...RUNNING, usdPerPct: null, costUsd: 66 }, // 66 / 22
    ],
    "2026-12-05",
  );
  assert.deepEqual(rates(html), ["≥ $3.00 so far", "≥ $2.00", "≥ $5.00"]);
  assert.match(
    html,
    /Per 1% is that value over the points used, those given back included; claude\.ai and computers Meter does not read use the same limit, so 1% is worth at least this \(≥\)\./,
  );
  assert.doesNotMatch(html, /measured|n\/a/);
});

test("dashboard by week: no value per 1% under 5 points, for a week not wholly priced, one without cost, or work after its last reading", () => {
  const week = { ...FINISHED, usdPerPct: null, costUsd: 100, peakPct: 50 };
  const html = limitsWeeksPanel(
    [
      { ...week, weekEnd: "2026-11-01", peakPct: 4.9 },
      { ...week, weekEnd: "2026-11-02", peakPct: 5 },
      { ...week, weekEnd: "2026-11-03", costUsd: null },
      { ...week, weekEnd: "2026-11-04", costUsd: 0 },
      { ...week, weekEnd: "2026-11-05" },
    ],
    "2026-12-05",
    null,
    (w) => w.weekEnd === "2026-11-05",
  );
  assert.deepEqual(rates(html), ["n/a", "n/a", "n/a", "≥ $20.00", "n/a"]);
  assert.match(
    html,
    /n\/a: a week Meter cannot price in full, under 5% used, or work after the last reading\./,
  );
});

test("dashboard by week: a week with a split has its measured price only, and the note tells the two apart", () => {
  const html = limitsWeeksPanel([{ ...FINISHED, usdPerPct: null, costUsd: 480 }, RUNNING], "2026-12-05");
  assert.deepEqual(rates(html), ["$25.72 so far", "≥ $5.00"]);
  assert.match(html, /Without ≥ it is measured: Claude Code&#39;s cost over its own points\./);
  assert.match(
    limitsWeeksPanel([FINISHED, RUNNING], "2026-12-05"),
    /Per 1% is measured: Claude Code&#39;s cost over its own points\./,
  );
});

test("dashboard by week: the running week's $ per 1% is the split line's `1% ≈ $…` (one definition)", () => {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-dash-weeks-")), "m.db"));
  ensurePricingVersion(store);
  const request = (sessionId: string, tsUtc: string, input: number) => ({
    tsUtc,
    tool: "claude_code",
    sessionId,
    model: "claude-opus-5-5",
    messageId: `msg_${sessionId}`,
    requestKey: `req_${sessionId}`,
    input,
    output: 0,
    projectRoot: "/work/example",
  });
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-in", "2026-12-03T12:00:00.000Z", 7_000_000),
  ]);
  writeLimitSnapshot(
    store,
    "2026-12-04T10:00:00.000Z",
    [{ window: "seven_day", utilization: 26, resetsAt: "2026-12-09T20:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-02T20:00:00.000Z",
      asOf: "2026-12-04T10:00:01.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 65, percentOfLimit: 17 },
        { key: "cowork", displayName: "Cowork", percent: 35, percentOfLimit: 9 },
      ],
    },
  );
  const snapshot = readSnapshot(store, "UTC");
  const view = readLimitsView(store, snapshot, { split: true, now: "2026-12-04T10:00:00.000Z" });
  const html =
    limitsProductPanel(view.breakdown as NonNullable<typeof view.breakdown>, "UTC") +
    limitsWeeksPanel(
      readLimitWeeksView(store, snapshot, "2026-12-04T10:00:00.000Z", { split: true }).map((w) => ({
        weekEnd: localDay(w.resetsAt, "UTC"),
        weekStart: localDay(w.startsAt, "UTC"),
        peakPct: w.peakPct,
        costUsd: w.costUsd,
        usdPerPct: w.usdPerPct,
        complete: w.complete,
        readings: w.readings,
        lastReadingAt: w.lastReadingAt,
        plan: null,
        firstReadingAt: null,
        deltaPct: null,
        pacePct: null,
        stalenessH: null,
        planOrigin: null,
        curve: null,
        startsAt: null,
      })),
      "2026-12-04",
    );
  const split = /1% ≈ (\$[\d,.]+)/.exec(html)?.[1];
  const week =
    /<tr data-week="2026-12-09"><td><button [^>]*>Wed 9 Dec<\/button> · running<\/td><td><i [^>]*><\/i>26%<\/td><td>[^<]*<\/td><td>(\$[\d,.]+) so far<\/td>/.exec(
      html,
    )?.[1];
  assert.equal(split, "$1.65");
  assert.equal(week, split);
  store.close();
});
