#!/usr/bin/env node
// Measures the forecast of the weekly limit on made-up weeks: npm run build && node scripts/forecast-replay.mjs [--weeks <n>] [--seed <n>]
// Prints the tables of docs/forecast.md. Run it by hand after a change of the rule (`src/rules/forecast.ts`, the
// projection in `src/rules/week.ts`, the notices in `src/rollup/notices.ts`) and put the new figures into that page.
//
// It runs the program's own functions, not a copy: a week of readings goes through `weeklyNow` and `weekForecast` as the page has them,
// hour by hour, and through `dueNotices` as the job has them, every quarter of an hour. The weeks are made up: nobody's history is
// read. The same seed gives the same figures. Every week has:
//   a reset at a random hour of the calendar week; a person who works on weekdays, or (four in ten) on weekends too, though less;
//   one day in ten without work; days, hours and quarters of an hour of uneven use;
//   a total for the week around 90% of the limit (half of the weeks between about 66% and 122%); at 100% the work stops;
//   a reading after each quarter of an hour of work, in whole percent, as the status line gives it; the logs are read all the time.
process.removeAllListeners("warning");

const from = (path) => import(new URL(`../dist/${path}`, import.meta.url).href);
let web;
let notices;
try {
  web = await from("rules/week.js");
  notices = await from("rollup/notices.js");
} catch {
  process.stderr.write("forecast-replay: dist/ is missing or stale: run npm run build first.\n");
  process.exit(2);
}

const args = process.argv.slice(2);
const options = { weeks: 2400, seed: 1 };
for (let i = 0; i < args.length; i += 2) {
  const name = args[i].replace(/^--/, "");
  const value = Number(args[i + 1]);
  if (!args[i].startsWith("--") || !(name in options) || !Number.isInteger(value) || value < 1) {
    process.stderr.write(
      "forecast-replay: only --weeks <n> and --seed <n> are known, whole numbers from 1.\n",
    );
    process.exit(2);
  }
  options[name] = value;
}

const HOUR = 3_600_000;
const QUARTER = HOUR / 4;
const QUARTERS = 168 * 4;
const MONDAY = Date.parse("2026-11-02T00:00:00.000Z");

/** Random numbers from a seed (mulberry32). */
function dice(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The use of each quarter of an hour of a week, in points of the limit, as if there were no end at 100%. */
function madeUpWeek(random) {
  const spread = (sigma) =>
    Math.exp(sigma * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random()));
  const start = MONDAY + Math.floor(random() * 168) * HOUR;
  const everyDay = random() < 0.4;
  const use = new Array(QUARTERS).fill(0);
  for (let day = -1; day < 9; day++) {
    const midnight = Math.floor(start / (24 * HOUR)) * 24 * HOUR + day * 24 * HOUR;
    const weekend = [0, 6].includes(new Date(midnight).getUTCDay());
    if ((weekend && !everyDay) || random() < 0.1) continue;
    const heavy = spread(0.6) * (weekend ? 0.5 : 1);
    const begins = 8 + Math.floor(random() * 4);
    const ends = 17 + Math.floor(random() * 7);
    for (let hour = begins; hour < ends; hour++) {
      if (random() < 0.25) continue;
      const busy = spread(0.7);
      for (let q = 0; q < 4; q++) {
        const at = (midnight + hour * HOUR + q * QUARTER - start) / QUARTER;
        if (at >= 0 && at < QUARTERS) use[at] = heavy * busy * spread(0.4);
      }
    }
  }
  const made = use.reduce((a, b) => a + b, 0);
  const total = 90 * spread(0.45);
  return made === 0 ? null : { start, use: use.map((u) => (u / made) * total), total };
}

const DAYS = [2, 3, 4, 5, 6, 7];
const byDay = () =>
  new Map(DAYS.map((day) => [day, { lasts: [0, 0], short: [0, 0], close: [], off: [], named: [0, 0] }]));
const middle = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)];
};

const days = byDay();
const noticed = { lasting: [0, 0], ending: [0, 0], early: [] };
let made = 0;
const random = dice(options.seed);
while (made < options.weeks) {
  const week = madeUpWeek(random);
  if (week === null) continue;
  made++;
  const reset = week.start + 168 * HOUR;
  // when 100% is reached, as the hour of the week; null: the week lasts
  let ranOut = null;
  let used = 0;
  for (let q = 0; q < QUARTERS && ranOut === null; q++) {
    if (used + week.use[q] >= 100) ranOut = (q + (100 - used) / week.use[q]) / 4;
    used += week.use[q];
  }
  noticed[ranOut === null ? "lasting" : "ending"][1]++;
  const curve = [];
  let first = null;
  let read = null;
  let said = [];
  used = 0;
  let level = 0;
  for (let q = 0; q < QUARTERS; q++) {
    used += week.use[q];
    if (used >= 100) break;
    const now = week.start + (q + 1) * QUARTER;
    const at = new Date(now - 1000).toISOString();
    const resetsAt = new Date(reset).toISOString();
    if (week.use[q] > 0) {
      level = Math.round(used);
      first ??= at;
      read = at;
      const hour = Math.floor(q / 4);
      if (curve.at(-1)?.hour === hour) curve.at(-1).pct = level;
      else curve.push({ hour, pct: level });
    }
    if (read === null) continue;
    const view = {
      weekEnd: resetsAt.slice(0, 10),
      weekStart: new Date(week.start).toISOString().slice(0, 10),
      peakPct: level,
      costUsd: null,
      usdPerPct: null,
      complete: false,
      readings: curve.length,
      firstReadingAt: first,
      lastReadingAt: read,
      plan: null,
      planOrigin: null,
      deltaPct: null,
      pacePct: null,
      stalenessH: null,
      curve,
      startsAt: new Date(week.start).toISOString(),
    };
    const limits = {
      fetchedAt: read,
      windows: [{ window: "seven_day", utilization: level, resetsAt }],
      problem: null,
      idle: { since: read, until: at },
    };
    const forecast = () => web.weekForecast(web.weeklyNow(limits, [view], "UTC"));
    if (week.use[q] > 0) {
      const due = notices.dueNotices({
        now: new Date(now).toISOString(),
        timezone: "UTC",
        wants: { fiveHour: false, week: true, speed: false, speedPoints: 15 },
        fiveHour: null,
        week: { usedPct: level, readAt: at, resetsAt, grants: [] },
        weekMayNotLast: () => forecast()?.verdict === "short",
        said,
      });
      said = due.said;
      const early = due.notices.find((notice) => notice.title.includes("may not last"));
      if (early !== undefined) {
        noticed[ranOut === null ? "lasting" : "ending"][0]++;
        if (ranOut !== null) noticed.early.push(ranOut - (q + 1) / 4);
      }
    }
    if (q % 4 !== 3) continue;
    const found = forecast();
    if (found === null) continue;
    const into = days.get(Math.floor((q + 1) / 4 / 24) + 1);
    if (into === undefined) continue;
    if (found.verdict === "close") {
      into.close.push(week.total);
      continue;
    }
    into[found.verdict][1]++;
    if ((found.verdict === "short") === (ranOut !== null)) into[found.verdict][0]++;
    if (found.verdict !== "short" || ranOut === null) continue;
    const really = week.start + ranOut * HOUR;
    into.off.push(Math.abs(found.out - really) / HOUR);
    if (found.named === "nothing") continue;
    into.named[1]++;
    if (new Date(found.out).toISOString().slice(0, 10) === new Date(really).toISOString().slice(0, 10))
      into.named[0]++;
  }
}

const share = ([right, all]) => (all === 0 ? "–" : `${Math.round((right / all) * 100)}%`);
const line = (cells) => process.stdout.write(`| ${cells.join(" | ")} |\n`);
process.stdout.write(
  `${made} made-up weeks, seed ${options.seed}; ${share([noticed.ending[1], made])} of them end before the reset\n\n`,
);
line([
  "Day of the week",
  '"Should last" is right',
  '"May not last" is right',
  '"Close" is said',
  "Time off by (median)",
  "The named day is right",
]);
line(["---", "---", "---", "---", "---", "---"]);
for (const [day, d] of days) {
  const all = d.lasts[1] + d.short[1] + d.close.length;
  const off = middle(d.off);
  line([
    day,
    share(d.lasts),
    share(d.short),
    share([d.close.length, all]),
    off === null ? "–" : `${Math.round(off)} h`,
    share(d.named),
  ]);
}
const early = middle(noticed.early);
process.stdout.write("\n");
line(['The notice "may not last"', ""]);
line(["---", "---"]);
line(["comes in weeks that last (false alarms)", share(noticed.lasting)]);
line(["comes in weeks that end early", share(noticed.ending)]);
line(["how long before the end (median)", early === null ? "–" : `${Math.round(early)} h`]);
