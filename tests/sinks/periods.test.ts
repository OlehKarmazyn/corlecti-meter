import assert from "node:assert/strict";
import { test } from "node:test";
import type { Row } from "../../src/contract/dashboard.js";
import type { PeriodObject } from "../../src/contract/period.js";
import { dayText, whenText } from "../../src/rules/date-text.js";
import { localPage } from "../../src/sinks/dashboard/local.js";
import { stampText } from "../../src/sinks/dashboard/web/format.js";
import {
  type LimitWeekWindow,
  model,
  type PageInput,
  type WindowView,
} from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { type PagePeriod, pagePeriods } from "../../src/sinks/dashboard/web/periods.js";
import { day, period, row } from "./fixtures.js";
import { wholePage } from "./page-input.js";

// The five periods of the page: what each says about its ends and its comparison. The default is the running limit week,
// counted from the reset itself on the local page and in whole days on a board; without limits it is 7 days.

function window(p: PeriodObject): WindowView {
  return { period: p, prompts: new Map(), modelPrompts: new Map() };
}

function dayWindow(date: string, cost: number | null = 5): WindowView {
  const base = period();
  return window(
    period({
      kind: "day",
      period: date,
      totals: { ...base.totals, cost_usd: cost },
      rows: [row({ cost_usd: cost })],
      days: [{ ...day(date), cost_usd: cost }],
    }),
  );
}

function daysFrom(first: string, count: number): WindowView[] {
  return Array.from({ length: count }, (_, i) =>
    dayWindow(new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10)),
  );
}

function input(over: Partial<PageInput> = {}): PageInput {
  return {
    days: daysFrom("2026-10-01", 9),
    last7: window(period({ kind: "last7", period: "2026-10-03" })),
    last30: window(period({ kind: "last30", period: "2026-09-10" })),
    months: [],
    lastIngestAt: "2026-10-09T11:00:00.000Z",
    tz: "Europe/Warsaw",
    host: "testhost",
    has: {
      usage: true,
      activity: true,
      prompts: true,
      hours: true,
      limits: false,
      limitsNow: false,
      limitCurve: false,
    },
    asOf: { source: "ingest", at: "2026-10-09T11:00:00.000Z" },
    skipped: {},
    refused: {},
    ...over,
  };
}

function limitWeek(over: Partial<LimitWeekWindow> = {}): LimitWeekWindow {
  const p = period({
    kind: "last7",
    period: "2026-10-07",
    trend: { previous_period: "2026-09-30", cost_usd: 100, requests: 10, cost_change_pct: 25 },
  });
  return {
    window: window(p),
    exact: true,
    startDay: "2026-10-07",
    startsAt: "2026-10-07T17:59:59.600Z",
    ...over,
  };
}

const the = (id: string, from: PageInput): PagePeriod =>
  pagePeriods(from).find((p) => p.id === id) as PagePeriod;

test("the limit week of the local page counts from the reset, to the minute, in the page's zone", () => {
  const week = the("week", input({ week: limitWeek() }));
  assert.equal(week.name, "This limit week");
  assert.equal(week.title, "since the reset on Wed 7 Oct, 20:00");
  assert.equal(week.range, "7 – 9 Oct");
  assert.equal(week.line, "↑ 25.0% vs last week so far");
});

test("a day in the text is Sun 13 Dec, with the year only when it is another year's", () => {
  assert.equal(dayText("2026-12-13", "2026-12-22"), "Sun 13 Dec");
  assert.equal(dayText("2025-12-31", "2026-01-02"), "Wed 31 Dec 2025");
  assert.equal(whenText("2027-01-01T19:59:59.600Z", "UTC", "2026-12-28"), "Fri 1 Jan 2027, 20:00");
  assert.equal(stampText("2026-12-22T14:01:00.000Z", "Europe/Warsaw", "2026-12-22"), "22 Dec, 15:01");
});

test("the limit week of a board is whole days and says so", () => {
  const week = the("week", input({ week: limitWeek({ exact: false, startsAt: null }) }));
  assert.equal(week.title, "whole days since Wed 7 Oct");
  assert.equal(week.line, "↑ 25.0% vs the same days a week before");
});

test("without limits the card is 7 days, today included, with both ends", () => {
  const week = the("week", input());
  assert.equal(week.name, "7 days");
  assert.equal(week.title, "last 7 days, today included");
  assert.equal(week.range, "3 – 9 Oct, today included");
  assert.equal(the("last30", input()).range, "1 – 9 Oct");
});

test("a comparison with a period that starts before the history is n/a and names the first day", () => {
  const short = (id: string, over: Partial<PageInput> = {}): string => the(id, input(over)).line;
  const uncovered = (kind: "last7" | "last30", start: string, previous: string): WindowView =>
    window(
      period({
        kind,
        period: start,
        trend: { previous_period: previous, cost_usd: 12, requests: 4, cost_change_pct: null },
      }),
    );
  assert.equal(
    short("week", { last7: uncovered("last7", "2026-10-03", "2026-09-26") }),
    "n/a, history starts on 1 Oct",
  );
  assert.equal(
    short("last30", { last30: uncovered("last30", "2026-09-10", "2026-08-11") }),
    "n/a, history starts on 1 Oct",
  );
  assert.equal(short("last90"), "n/a, history starts on 1 Oct");
  // a limit week whose week before began earlier on the first day, before the first request
  const first = limitWeek({
    window: window(
      period({
        kind: "last7",
        period: "2026-10-08",
        trend: { previous_period: "2026-10-01", cost_usd: null, requests: 0, cost_change_pct: null },
      }),
    ),
  });
  assert.equal(short("week", { week: first }), "n/a, history starts on 1 Oct");
});

test("90 days are compared once the 90 days before them are covered, their first day included", () => {
  // 180 days that end on 9 Oct begin on 13 Apr
  assert.equal(
    the("last90", input({ days: daysFrom("2026-04-13", 180) })).line,
    "→ 0.0% vs previous 90 days",
  );
  assert.equal(
    the("last90", input({ days: daysFrom("2026-04-14", 179) })).line,
    "n/a, history starts on 14 Apr",
  );
});

test("a missing price is the reason, on either side of a comparison", () => {
  const own = window(
    period({
      kind: "last30",
      period: "2026-09-10",
      totals: { ...period().totals, cost_usd: null, unpriced_tokens: 900 },
      rows: [row({ model: "claude-next", cost_usd: null, unpriced_tokens: 900 })],
      trend: { previous_period: "2026-10-01", cost_usd: 5, requests: 4, cost_change_pct: null },
    }),
  );
  assert.equal(the("last30", input({ last30: own })).line, "n/a, no price for claude-next");
  const before = window(
    period({
      kind: "last30",
      period: "2026-10-05",
      trend: { previous_period: "2026-10-03", cost_usd: null, requests: 4, cost_change_pct: null },
    }),
  );
  assert.equal(the("last30", input({ last30: before })).line, "n/a, requests before it have no price");
});

test("a long window sums its days in cents, and an unpriced day never makes it look free", () => {
  const cents = input({ days: [dayWindow("2026-10-08", 0.1), dayWindow("2026-10-09", 0.2)] });
  assert.equal(the("last90", cents).window.period.totals.cost_usd, 0.3);
  const none = input({ days: [dayWindow("2026-10-08", null), dayWindow("2026-10-09", null)] });
  assert.equal(the("last90", none).window.period.totals.cost_usd, null);
});

test("the line about what leaves this Mac: nothing, or the boards it goes to; a board itself has no such line", () => {
  const leaves = (boards: PageInput["boards"]): string =>
    /<section data-panel="leaves">([\s\S]*?)<\/section>/
      .exec(renderPage({ ...input(), ...(boards === undefined ? {} : { boards }) }))?.[1]
      ?.replace(/<[^>]*>/g, "")
      .trim() ?? "absent";
  assert.equal(leaves([]), "● Everything here stays on this Mac. Nothing is published.");
  const board = {
    name: "work <b>",
    kind: "corlecti-map" as const,
    enabled: true,
    projects: "all" as const,
    host: "testhost",
    items: [{ key: null, label: "Core", what: "", on: null, sent: true, why: null }],
  };
  assert.equal(
    leaves([board]),
    "▲ Published to work &lt;b&gt; (a Corlecti Map board): counts, costs, and the names of projects and models, never prompts or file paths. Settings has the full list.",
  );
  assert.match(leaves([{ ...board, enabled: false }]), /^● Everything/);
  assert.match(leaves([{ ...board, board: false }]), /^● Everything/);
  assert.equal(leaves(undefined), "absent"); // a board does not know what this Mac publishes
});

test("a year of ten projects is a file of under 1 MB, its fonts and its script included", () => {
  const dates = Array.from({ length: 365 }, (_, i) =>
    new Date(Date.parse("2025-10-10T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10),
  );
  const usage = dates.flatMap((date, i) =>
    Array.from(
      { length: 10 },
      (_, p): Row => ({
        date,
        host: "h",
        tool: "claude_code",
        project: `project-${p}`,
        model: `model-${p % 3}`,
        requests: 40 + ((i * 3 + p) % 17),
        input: 1000 + i * p,
        output: 2000 + i * 7 + p,
        cache_read: 900_000 + i * 31 + p,
        cache_write: 40_000 + i * 13 + p,
        unpriced_tokens: 0,
        cost_usd: 1 + ((i * 7 + p) % 11) + 0.123456,
        cost_logged_usd: 1,
        cost_basis: "logged",
      }),
    ),
  );
  const page = localPage({
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-09",
    asOf: { source: "ingest", at: "2026-10-09T11:00:00.000Z" },
    usage,
    skipped: {},
    refused: {},
  });
  // the days are rows that the page draws from when it is asked: written out, they were over 3 MB
  const bytes = Buffer.byteLength(page);
  assert.ok(bytes < 1_000_000, `${bytes} bytes`);
});

/** A page of rows: prompts on every day from 20 November, the first request on 6 December, today is the 9th. */
function promptsFirst(): PageInput {
  const date = (i: number): string =>
    new Date(Date.parse("2026-11-20T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
  const dates = Array.from({ length: 20 }, (_, i) => date(i)); // to 9 December
  const usage = (day: string): Row => ({
    date: day,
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
    cost_basis: "cc_allocated",
  });
  return model({
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-12-09",
    asOf: { source: "ingest", at: "2026-12-09T11:00:00.000Z" },
    usage: [usage("2026-12-06"), usage("2026-12-09")],
    activity: dates.map((day) => ({ date: day, host: "h", prompts: 2 })),
    prompts: dates.map((day) => ({ date: day, host: "h", kind: "project", name: "alpha", prompts: 2 })),
    skipped: {},
    refused: {},
  });
}

test("a period counts its prompts from the first day with usage, like its cost, and a longer one never has fewer", () => {
  const page = promptsFirst();
  const of = (id: string): (number | null | undefined)[] => {
    const { window } = the(id, page);
    return [window.period.totals.prompts, window.prompts.get("alpha")];
  };
  // 6 to 9 December, two prompts a day
  assert.deepEqual(of("last30"), [8, 8]);
  assert.deepEqual(of("last90"), [8, 8]);
  assert.deepEqual(of("last12m"), [8, 8]);
  assert.equal(the("last30", page).range, "6 – 9 Dec");
  assert.equal(the("last90", page).range, "6 – 9 Dec");
  assert.equal(the("last90", page).line, "n/a, history starts on 6 Dec");
});

test("the longest card is All history while the history begins inside the 12 months, and 12 months after", () => {
  const short = the("last12m", promptsFirst());
  assert.deepEqual(
    [short.name, short.title, short.range, short.line],
    ["All history", "all history, since 6 Dec", "6 – 9 Dec", "8 prompts"],
  );
  const full = the("last12m", input({ days: daysFrom("2025-10-10", 365) }));
  assert.deepEqual(
    [full.name, full.title, full.range],
    ["12 months", "last 12 months, since November 2025", "since 1 Nov 2025"],
  );
  // the history that begins on the window's first day covers it
  assert.equal(the("last12m", input({ days: daysFrom("2025-11-01", 343) })).name, "12 months");
});

test("without any usage the prompts are all there is: every period counts them", () => {
  const page = model({
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-12-09",
    asOf: { source: "ingest", at: "2026-12-09T11:00:00.000Z" },
    usage: [],
    activity: [
      { date: "2026-12-01", host: "h", prompts: 3 },
      { date: "2026-12-09", host: "h", prompts: 1 },
    ],
    skipped: {},
    refused: {},
  });
  assert.equal(the("last30", page).window.period.totals.prompts, 4);
  assert.equal(the("last90", page).window.period.totals.prompts, 4);
  assert.equal(the("last12m", page).line, "4 prompts");
  assert.equal(the("last12m", page).name, "12 months");
});

test("the chart's prompt totals add up their bars and say since when; the cost's are the cards' own", () => {
  const html = wholePage(promptsFirst());
  /** One drawing with what stands under it, up to the next one. */
  const drawing = (metric: string, range: string): string => {
    const start = html.indexOf(`<div class="chart" data-metric="${metric}" data-range="${range}"`);
    assert.ok(start >= 0, `${metric} ${range}`);
    return html.slice(start, html.indexOf('<div class="chart"', start + 1));
  };
  const summary = (metric: string, range: string): string =>
    /<p class="chart-sum">(.*?)<\/p>/.exec(drawing(metric, range))?.[1] ?? "absent";
  assert.equal(summary("prompts", "30"), "Total 40 since 20 Nov · 2 a day on average · peak 2 on Fri 20 Nov");
  assert.equal(summary("prompts", "90"), "Total 40 since 20 Nov · 2 a day on average · peak 2 on Fri 20 Nov");
  assert.equal(summary("prompts", "12m"), "Total 40 since 20 Nov · peak 22 in November 2026");
  assert.equal(summary("cost", "90"), "Total $2.00 · $0.50 a day on average · peak $1.00 on Sun 6 Dec");
  const why =
    "Before 6 Dec there are prompts only, usually because Claude Code had already deleted those chats. They have no cost, and the cards do not count them.";
  assert.ok(drawing("prompts", "12m").includes(why));
  assert.ok(!drawing("cost", "12m").includes(why));
  // the month of the first usage day and the table under the chart hold more prompts than the cards: both say so
  assert.match(
    html,
    /data-day="2026-12" hidden>(?:(?!data-day=)[\s\S])*?The prompts include those from before 6 Dec; the cost starts that day\./,
  );
  assert.ok(html.includes("Prompts from before 6 Dec are in these rows, not in the cards."));
});

test("the card of a limit week that began before the history names the days it has", () => {
  const week = the("week", input({ days: daysFrom("2026-10-08", 2), week: limitWeek() }));
  assert.equal(week.range, "8 – 9 Oct");
});

test("the prompts' daily average counts every day since the first prompt, the idle ones too", () => {
  const usage = (date: string): Row => ({
    date,
    host: "h",
    tool: "claude_code",
    project: "alpha",
    model: "claude-opus-5-5",
    requests: 1,
    cost_usd: 1,
    cost_logged_usd: 1,
    cost_basis: "cc_allocated",
  });
  const page = model({
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-12-09",
    asOf: { source: "ingest", at: "2026-12-09T11:00:00.000Z" },
    usage: [usage("2026-12-06"), usage("2026-12-09")],
    activity: [{ date: "2026-11-20", host: "h", prompts: 40 }],
    skipped: {},
    refused: {},
  });
  // 20 November to 9 December is 20 days
  assert.ok(wholePage(page).includes("Total 40 since 20 Nov · 2 a day on average · peak 40 on Fri 20 Nov"));
});

test("the 90 days of the chart have the card's total when one day has no price", () => {
  const month = window(
    period({ kind: "last30", period: "2026-09-10", days: [{ ...day("2026-10-07"), cost_usd: 10 }] }),
  );
  const page = input({
    days: [dayWindow("2026-10-07", 10), dayWindow("2026-10-08", null), dayWindow("2026-10-09", 2)],
    last30: month,
  });
  const html = wholePage(page);
  assert.equal(the("last90", page).window.period.totals.cost_usd, 12);
  assert.match(
    html,
    /data-metric="cost" data-range="90"[^>]*>\s*<p class="chart-sum">Total \$12\.00 · \$6\.00 a day/,
  );
});

test("a period with a request that has no price gives no percentage: the reason stands instead", () => {
  const trend = { previous_period: "2026-10-01", cost_usd: 5, requests: 4, cost_change_pct: null };
  const partly = window(
    period({
      kind: "last30",
      period: "2026-10-05",
      totals: { ...period().totals, cost_usd: 7, unpriced_tokens: 900 },
      rows: [row({ cost_usd: 7 }), row({ model: "claude-next", cost_usd: null, unpriced_tokens: 900 })],
      trend,
    }),
  );
  const last30 = the("last30", input({ last30: partly }));
  assert.equal(last30.line, "n/a, no price for claude-next");
  assert.equal(last30.comparison, "n/a, no price for claude-next");
  // a day says the same in its details
  const day = { ...partly, period: { ...partly.period, kind: "day" as const, period: "2026-10-09" } };
  const html = wholePage(input({ days: [...daysFrom("2026-10-01", 8), day] }));
  assert.match(html, /<dt>Against the day before, so far<\/dt><dd>n\/a, no price for claude-next<\/dd>/);
  assert.doesNotMatch(html, /<dt>Against the average of the 8 days before<\/dt><dd>[↑↓→]/);
});

test("a request without a price in the period before gives no percentage either, from the rows and from a sum of days", () => {
  const usage = (date: string, over: Row = {}): Row => ({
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
    cost_basis: "cc_allocated",
    ...over,
  });
  const unpriced = { model: "claude-next", cost_usd: null, cost_logged_usd: null, unpriced_tokens: 900 };
  const page = (more: Row[]): PageInput =>
    model({
      schema: "corlecti-meter/dashboard@1",
      tz: "UTC",
      today: "2026-12-09",
      asOf: { source: "ingest", at: "2026-12-09T11:00:00.000Z" },
      usage: [usage("2026-05-01"), usage("2026-09-01"), usage("2026-11-01"), usage("2026-12-08"), ...more],
      skipped: {},
      refused: {},
    });
  assert.equal(the("last30", page([])).line, "→ 0.0% vs previous 30 days");
  assert.equal(the("last90", page([])).line, "↑ 100.0% vs previous 90 days");
  const before = page([usage("2026-11-01", unpriced), usage("2026-09-01", unpriced)]);
  assert.equal(the("last30", before).line, "n/a, requests before it have no price");
  assert.equal(the("last90", before).line, "n/a, no price for claude-next");
  assert.equal(the("last90", page([usage("2026-11-01", unpriced)])).line, "n/a, no price for claude-next");
  assert.equal(
    the("last90", page([usage("2026-09-01", unpriced)])).line,
    "n/a, requests before it have no price",
  );
});

test("the hours say their counts short in the tip and in full in the picture's name", () => {
  const base = dayWindow("2026-10-09");
  const byHour = new Array<number>(24).fill(0);
  byHour[9] = 1640;
  byHour[10] = 14_960;
  const day = {
    ...base,
    period: { ...base.period, days: [{ ...base.period.days[0], by_hour: byHour } as never] },
  };
  const html = wholePage(input({ days: [...daysFrom("2026-10-01", 8), day] }));
  assert.match(html, /data-tip="9:00 · 1\.6K requests"/);
  assert.match(html, /data-tip="10:00 · 15K requests"/);
  assert.match(html, /aria-label="Requests by hour: 9:00 1,640, 10:00 14,960"/);
});
