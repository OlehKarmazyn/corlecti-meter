#!/usr/bin/env node
// Writes a synthetic demo store and config into <dir> for screenshots and browser checks, so nobody needs the owner's store:
//   npm run build && node scripts/demo-store.mjs [--rich | --poor [--unpriced]] <dir>
// Without --rich, small, for the tests and a quick look. Deterministic (a fixed DEMO_NOW, no random): 6 finished weeks of the weekly limit and the running one, resets Wednesdays
// 20:00 UTC; weeks 1-3 on "Max 5x" from Claude Code, 4-7 on "Max 20x" set by you; one week with a 36 h gap in its readings,
// one with a late first reading; the running week about used up at its reset (`close`); daily sessions, prompts and requests on three projects
// /work/demo-*.
// With --rich, for the pictures of the README (scripts/media.mjs): about a year of one person's work on eight projects of
// /work/, with a holiday, quiet weekends and the models changing over the year; plan-limit readings of the newest 12 weeks that
// follow the cost, on "Max 5x"; the running week lasts until its reset; one 5-hour window, 9 December 12:10 UTC, is used up in an
// hour, most of it by one session with 48 runs of `claude -p`. Deterministic too: the random numbers have a seed.
// With --poor, a Mac that gives little: 6 days of work in two projects (one with a long name, spaces and an apostrophe),
// plan limits with no name of the plan (the raw tier only), a 5-hour window without a reset time, one forked session and one
// model without a price; no board in the config. With --unpriced as well, the same store before its first `meter reprice`.
// Refuses (exit 2) a <dir> that already holds meter.db, and the real store folder ~/Library/Application Support/corlecti-meter
// or any folder inside it (compared on the resolved real path, ignoring letter case).
import { createHash } from "node:crypto";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

// the one warning of node:sqlite is not printed (as dist/cli.js does); every other warning still is
const [printWarning] = process.listeners("warning");
if (printWarning !== undefined) {
  process.off("warning", printWarning);
  process.on("warning", (warning) => {
    if (warning.name === "ExperimentalWarning" && /sqlite/i.test(warning.message)) return;
    printWarning.call(process, warning);
  });
}

const DEMO_NOW = "2026-12-09T12:00:00.000Z";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RUNNING_RESET = Date.parse("2026-12-09T20:00:00.000Z");

function refuse(sentence) {
  process.stderr.write(`demo-store: ${sentence}\n`);
  process.exit(2);
}

/**
 * The real path of `path` even when it does not exist yet: the deepest existing ancestor resolved (links followed), the rest
 * appended. Lower case, for a comparison that holds on macOS's case-insensitive disk.
 */
function realKey(path) {
  const rest = [];
  let at = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse()).toLowerCase();
    } catch {
      const parent = dirname(at);
      if (parent === at) return resolve(path).toLowerCase();
      rest.push(basename(at));
      at = parent;
    }
  }
}

const args = process.argv.slice(2);
const flags = ["--rich", "--poor", "--unpriced"];
const rich = args.includes("--rich");
const poor = args.includes("--poor");
const unpriced = args.includes("--unpriced");
const arg = args.find((word) => !flags.includes(word));
if (arg === undefined || arg === "") {
  refuse("give a folder: node scripts/demo-store.mjs [--rich | --poor [--unpriced]] <dir>");
}
if (arg.startsWith("-")) refuse(`${arg} is not an option; the options are ${flags.join(", ")}.`);
if (rich && poor) refuse("give --rich or --poor, not both.");
if (unpriced && !poor) refuse("--unpriced goes with --poor.");
const dir = resolve(arg);
const storeKey = realKey(join(homedir(), "Library", "Application Support", "corlecti-meter"));
const dirKey = realKey(dir);
if (dirKey === storeKey || dirKey.startsWith(storeKey + sep)) {
  refuse(`${dir} is the real store folder or inside it; give an empty scratch folder instead.`);
}
const db = join(dir, "meter.db");
if (existsSync(db)) refuse(`${dir} already holds a store (meter.db); give an empty folder.`);

const dist = new URL("../dist/", import.meta.url);
let store;
let limits;
let pricing;
let cost;
let forks;
try {
  store = await import(new URL("store/index.js", dist).href);
  limits = await import(new URL("store/limits.js", dist).href);
  pricing = await import(new URL("pricing/version.js", dist).href);
  cost = await import(new URL("pricing/cost.js", dist).href);
  forks = await import(new URL("store/forks.js", dist).href);
} catch {
  refuse("dist/ is missing or stale: run npm run build first.");
}

const iso = (ms) => new Date(ms).toISOString();

// The weeks, oldest first: [peak, readings' first hour, the hours skipped (a gap), the last hour].
const FINISHED = [
  { peak: 72, first: 3, gap: null, last: 165 },
  { peak: 85, first: 2, gap: [40, 76], last: 166 },
  { peak: 64, first: 5, gap: null, last: 150 },
  { peak: 58, first: 4, gap: null, last: 164 },
  { peak: 91, first: 60, gap: null, last: 166 },
  { peak: 77, first: 2, gap: null, last: 160 },
];
const MAX_5X = { tier: "default_claude_max_5x", name: "Max 5x", origin: "claude_code" };
const MAX_20X = { tier: null, name: "Max 20x", origin: "user" };

/** The small store: writes the readings, returns the rows. */
function smallDemo(s) {
  FINISHED.forEach((week, k) => {
    const reset = RUNNING_RESET - (FINISHED.length - k) * 7 * DAY;
    const start = reset - 7 * DAY;
    const readings = [];
    for (let h = week.first; h <= week.last; h += 4) {
      if (week.gap !== null && h > week.gap[0] && h < week.gap[1]) continue;
      // a working week's shape: the use grows a little slower than the hours
      const pct = Math.round(week.peak * (h / week.last) ** 0.9);
      readings.push({
        at: iso(start + h * HOUR),
        window: "seven_day",
        utilization: pct,
        resetsAt: iso(reset),
        source: "statusline",
      });
    }
    limits.writeLimitReadings(s, readings, k < 3 ? MAX_5X : MAX_20X);
  });

  // the running week: 0.61 % an hour, 96 % at hour 158 (10:00 today): at that pace about 100 % at the reset
  const start = RUNNING_RESET - 7 * DAY;
  const running = [];
  for (let h = 2; h <= 158; h += 4) {
    running.push({
      at: iso(start + h * HOUR),
      window: "seven_day",
      utilization: Math.round(0.61 * h),
      resetsAt: iso(RUNNING_RESET),
      source: "statusline",
    });
  }
  running.push({
    at: iso(start + 158 * HOUR),
    window: "five_hour",
    utilization: 34,
    resetsAt: "2026-12-09T14:00:00.000Z",
    source: "statusline",
  });
  limits.writeLimitReadings(s, running, MAX_20X);

  // daily requests on three projects from 2026-10-21 to today, before DEMO_NOW
  const projects = ["alpha", "beta", "gamma"];
  const models = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"];
  const rows = [];
  const prompts = [];
  const sessions = [];
  const first = Date.parse("2026-10-21T00:00:00.000Z");
  for (let day = 0; first + day * DAY < Date.parse(DEMO_NOW); day++) {
    projects.forEach((name, p) => {
      const count = ((day * 7 + p * 13) % 9) + 1;
      const sessionId = `demo-session-${day}-${p}`;
      const projectRoot = `/work/demo-${name}`;
      const before = rows.length;
      for (let i = 0; i < count; i++) {
        const ts = first + day * DAY + 8 * HOUR + (p * 20 + i * 17) * 60_000;
        if (ts >= Date.parse(DEMO_NOW)) continue;
        const id = `demo-${day}-${p}-${i}`;
        rows.push({
          tsUtc: iso(ts),
          tool: "claude_code",
          sessionId,
          model: models[(day + i + p) % 3],
          messageId: `msg_${id}`,
          requestKey: `req_${id}`,
          input: 2_000 + ((day * 31 + i * 17 + p * 7) % 50) * 100,
          output: 400 + ((day * 13 + i * 5) % 30) * 20,
          cacheRead: 40_000 + ((day * 11 + i * 3 + p) % 40) * 1_000,
          cacheW5m: 3_000 + ((day + i) % 10) * 200,
          cwd: `/work/demo-${name}`,
          projectRoot,
        });
        // every other request answers a prompt typed a minute before it
        if (i % 2 === 0) {
          prompts.push({
            tsUtc: iso(ts - 60_000),
            tool: "claude_code",
            sessionId,
            projectRoot,
            chars: 80 + ((day + i) % 7) * 40,
            isSlashCommand: false,
          });
        }
      }
      const own = rows.slice(before);
      if (own.length > 0) {
        sessions.push({
          sessionId,
          tool: "claude_code",
          projectRoot,
          firstTs: own[0].tsUtc,
          lastTs: own[own.length - 1].tsUtc,
        });
      }
    });
  }
  return { rows, prompts, sessions };
}

/** The poor store: writes the readings, the sessions' own figures and the fork events, returns the rows. */
function poorWeek(s) {
  const rows = [];
  const prompts = [];
  const sessions = [];
  const projects = ["/work/demo-app", "/work/Anna's wedding photo site, guest list and seating plan"];
  const first = Date.parse("2026-12-04T00:00:00.000Z");
  const ask = (sessionId, projectRoot, id, ts, model) => {
    rows.push({
      tsUtc: iso(ts),
      tool: "claude_code",
      sessionId,
      model,
      messageId: `msg_${id}`,
      requestKey: `req_${id}`,
      input: 2_000,
      output: 600,
      cacheRead: 40_000,
      cacheW5m: 3_000,
      cwd: projectRoot,
      projectRoot,
    });
  };
  // a session and its own figure, as Claude Code's cost-state gives it
  const session = (sessionId, projectRoot, firstTs, lastTs, usd) => {
    sessions.push({
      sessionId,
      tool: "claude_code",
      projectRoot,
      firstTs: iso(firstTs),
      lastTs: iso(lastTs),
      ccCostUsd: usd,
      ccModelUsage: JSON.stringify({ "claude-sonnet-5-6": { costUSD: usd } }),
    });
    prompts.push({
      tsUtc: iso(firstTs - 60_000),
      tool: "claude_code",
      sessionId,
      projectRoot,
      chars: 120,
      isSlashCommand: false,
    });
  };
  for (let day = 0; day < 6; day++) {
    const projectRoot = projects[day % 3 === 2 ? 1 : 0];
    const start = first + day * DAY + 8 * HOUR;
    const sessionId = `poor-session-${day}`;
    for (let i = 0; i < 4; i++) {
      // the last request of day 1 ran on a model the price table does not know
      const model = day === 1 && i === 3 ? "claude-nova-9" : "claude-sonnet-5-6";
      ask(sessionId, projectRoot, `poor-${day}-${i}`, start + i * 10 * 60_000, model);
    }
    session(sessionId, projectRoot, start, start + 30 * 60_000, 0.2);
  }
  // a fork of day 4's session: it repeats that session's requests, adds two of its own, and its figure holds the source's
  const sharedUntil = first + 4 * DAY + 8 * HOUR + 30 * 60_000;
  const forkedAt = sharedUntil + HOUR;
  for (let i = 0; i < 2; i++) {
    ask("poor-fork", projects[0], `poor-fork-${i}`, forkedAt + i * 10 * 60_000, "claude-sonnet-5-6");
  }
  session("poor-fork", projects[0], forkedAt, forkedAt + 10 * 60_000, 0.3);
  forks.insertSharedRequests(s, [{ sessions: ["poor-session-4", "poor-fork"], until: iso(sharedUntil) }]);
  store.insertEvents(s, [
    {
      type: "forked_from",
      tsUtc: iso(forkedAt),
      sessionId: "poor-fork",
      payload: { sourceSessionId: "poor-session-4" },
    },
  ]);

  // Anthropic sent no name of the plan: a reading carries the raw tier only
  const plan = { tier: "default_claude_max_5x", name: null, origin: "claude_code" };
  const reading = (at, window, utilization, resetsAt) => ({
    at: iso(at),
    window,
    utilization,
    resetsAt,
    source: "statusline",
  });
  const readings = [];
  for (let h = 0; h <= 120; h += 8) {
    readings.push(reading(first + 10 * HOUR + h * HOUR, "seven_day", 2 + h / 4, iso(RUNNING_RESET)));
  }
  readings.push(reading(Date.parse(DEMO_NOW) - 2 * HOUR, "five_hour", 12, null));
  limits.writeLimitReadings(s, readings, plan);
  return { rows, prompts, sessions };
}

// --- the rich year ---------------------------------------------------------------------------------------------------

const RICH_NOW = "2026-12-10T15:20:00.000Z";
const RICH_RESET = Date.parse("2026-12-12T09:00:00.000Z");
const RICH_FIRST = Date.parse("2025-12-01T00:00:00.000Z");
const HOLIDAY = [Date.parse("2026-08-03T00:00:00.000Z"), Date.parse("2026-08-15T00:00:00.000Z")];
/** What one percent of the week is worth in this story, at list prices: the readings are the cost of the week over it. */
const USD_PER_POINT = 3.4;

/** Each project with the share of the work it gets, and the days between which there is work on it. */
const RICH_PROJECTS = [
  { name: "trail-map", weight: 5, from: "2026-05-11", to: null },
  { name: "invoice-api", weight: 4, from: "2025-12-01", to: null },
  { name: "recipe-box", weight: 3, from: "2026-02-16", to: null },
  { name: "photo-sorter", weight: 2, from: "2026-09-07", to: null },
  { name: "home-lab", weight: 1, from: "2025-12-01", to: null },
  { name: "blog", weight: 0.7, from: "2025-12-01", to: null },
  { name: "chess-clock", weight: 3, from: "2026-01-12", to: "2026-07-20" },
  { name: "garden-log", weight: 0.8, from: "2026-04-06", to: null },
];

/** The models of each part of the year: the large one, the middle one, the small one. */
const RICH_MODELS = [
  { from: "2025-12-01", models: ["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5"] },
  { from: "2026-02-16", models: ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"] },
  { from: "2026-08-15", models: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"] },
  { from: "2026-11-02", models: ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] },
];

/** mulberry32: a small generator with a seed, so that every run writes the same year. */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A session id in the shape of Claude Code's own, made from a name, so that its first 8 characters tell two apart. */
function sessionIdOf(name) {
  const hex = createHash("sha256").update(name).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The 5-hour window that is used up in an hour; nothing else of the year begins inside it. */
const STORY = [Date.parse("2026-12-09T12:10:00.000Z"), Date.parse("2026-12-09T17:10:00.000Z")];
const STORY_RUNS = 48;

/** The window of STORY: writes its links and 5-hour readings, returns its rows. No random number: the year keeps its draws. */
function burntWindow(s, plan) {
  const MINUTE = 60_000;
  const rows = [];
  const prompts = [];
  const sessions = [];
  // `count` requests spread evenly over `minutes`, from `start` on; `agent(i)`: whether request i is a sub-agent's
  const work = (name, project, start, minutes, count, model, tokens, agent = () => false) => {
    const sessionId = sessionIdOf(name);
    const projectRoot = `/work/${project}`;
    const at = (i) => iso(Math.round(start + (i * minutes * MINUTE) / Math.max(1, count - 1)));
    for (let i = 0; i < count; i++) {
      rows.push({
        tsUtc: at(i),
        tool: "claude_code",
        sessionId,
        model,
        messageId: `msg_${name}-${i}`,
        requestKey: `req_${name}-${i}`,
        input: 40 + ((i * 37) % 60) * 5,
        output: tokens.output + ((i * 53) % 11) * 40,
        cacheRead: tokens.context + i * tokens.written,
        cacheW5m: tokens.written,
        cwd: projectRoot,
        projectRoot,
        ...(agent(i) ? { agentId: `agent-${name}` } : {}),
      });
    }
    sessions.push({
      sessionId,
      tool: "claude_code",
      projectRoot,
      firstTs: at(0),
      lastTs: at(count - 1),
    });
    return sessionId;
  };
  const asked = (sessionId, project, ts) =>
    prompts.push({
      tsUtc: iso(ts),
      tool: "claude_code",
      sessionId,
      projectRoot: `/work/${project}`,
      chars: 180,
      isSlashCommand: false,
    });

  const [start] = STORY;
  const opus = "claude-opus-5-6";
  const own = [
    // name, project, first minute, minutes, requests, tokens, the sub-agent's requests
    [
      "story-invoice",
      "invoice-api",
      2,
      44,
      40,
      { output: 1_400, context: 60_000, written: 6_200 },
      (i) => i % 5 > 2,
    ],
    ["story-lead", "trail-map", 6, 45, 24, { output: 700, context: 32_000, written: 2_600 }],
    ["story-recipe", "recipe-box", 17, 31, 26, { output: 1_300, context: 52_000, written: 5_400 }],
    ["story-photo", "photo-sorter", 28, 18, 16, { output: 1_200, context: 44_000, written: 4_900 }],
  ];
  for (const [name, project, minute, minutes, count, tokens, agent] of own) {
    const first = start + minute * MINUTE;
    asked(work(name, project, first, minutes, count, opus, tokens, agent), project, first - 20_000);
  }
  // the runs come closest together in the middle, about 12:40
  for (let n = 0; n < STORY_RUNS; n++) {
    const part = n / (STORY_RUNS - 1);
    const first = start + (10 + 37 * (part + 0.07 * Math.sin(2 * Math.PI * part))) * MINUTE;
    const tokens = { output: 900 + (n % 7) * 60, context: 22_000, written: 10_500 + (n % 5) * 900 };
    const sessionId = work(`story-run-${n}`, "trail-map", first, 3 + (n % 4) * 0.4, 6, opus, tokens);
    store.insertEvents(s, [
      {
        type: "started_by",
        tsUtc: iso(Math.round(first)),
        sessionId,
        payload: { parentSessionId: sessionIdOf("story-lead"), via: "subprocess" },
      },
    ]);
  }

  // the readings: the part of the cost there was by then; the last one comes after all of the work
  const usd = (until) =>
    rows.reduce(
      (sum, row) => sum + (row.tsUtc <= until ? cost.costLogged({ cacheW1h: 0, ...row }).costUsd : 0),
      0,
    );
  const all = usd(iso(STORY[1]));
  const readings = [8.6, 17.4, 26.9, 35.7, 44.8, 53.3].map((minute) => {
    const at = iso(Math.round(start + minute * MINUTE));
    return {
      at,
      window: "five_hour",
      utilization: Math.round((100 * usd(at)) / all),
      resetsAt: iso(STORY[1]),
      source: "statusline",
    };
  });
  limits.writeLimitReadings(s, readings, plan);
  return { rows, prompts, sessions };
}

/** The rich store: writes the readings, returns the rows. */
function richYear(s) {
  const random = seeded(20261210);
  const between = (low, high) => low + (high - low) * random();
  const whole = (low, high) => Math.floor(between(low, high + 1));
  const end = Date.parse(RICH_NOW);
  let rows = [];
  let prompts = [];
  let sessions = [];
  for (let day = RICH_FIRST; day < end; day += DAY) {
    const date = iso(day).slice(0, 10);
    const weekday = new Date(day).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    if (day >= HOLIDAY[0] && day < HOLIDAY[1]) continue;
    if (random() < (weekend ? 0.5 : 0.04)) continue;
    const open = RICH_PROJECTS.filter((p) => p.from <= date && (p.to === null || date <= p.to));
    const models = RICH_MODELS.filter((part) => part.from <= date).at(-1).models;
    // the work grows over the year
    const pace = 0.45 + 0.55 * ((day - RICH_FIRST) / (end - RICH_FIRST));
    const count = Math.max(1, Math.round((weekend ? 2 : between(4, 9)) * pace));
    for (let n = 0; n < count; n++) {
      let left = random() * open.reduce((sum, p) => sum + p.weight, 0);
      const project = open.find((p) => {
        left -= p.weight;
        return left < 0;
      });
      const sessionId = sessionIdOf(`rich-${date}-${n}`);
      const projectRoot = `/work/${project.name}`;
      // a morning, an afternoon, sometimes an evening
      const part = random();
      let ts =
        day + (part < 0.42 ? between(8, 11.5) : part < 0.9 ? between(12.5, 17) : between(19.5, 21.5)) * HOUR;
      const first = ts;
      let last = ts;
      const lead = random() < 0.75 ? 0 : 1;
      let context = between(18_000, 40_000);
      const asked = whole(3, 11);
      for (let p = 0; p < asked && ts < end; p++) {
        prompts.push({
          tsUtc: iso(ts),
          tool: "claude_code",
          sessionId,
          projectRoot,
          chars: whole(20, 600),
          isSlashCommand: false,
        });
        const answers = whole(4, 18);
        for (let i = 0; i < answers; i++) {
          ts += between(8, 50) * 1000;
          if (ts >= end) break;
          const written = between(1_500, 11_000);
          const id = `${date}-${n}-${p}-${i}`;
          rows.push({
            tsUtc: iso(ts),
            tool: "claude_code",
            sessionId,
            model: random() < 0.12 ? models[2] : models[lead],
            messageId: `msg_${id}`,
            requestKey: `req_${id}`,
            input: whole(3, 900),
            output: whole(250, 4_200),
            cacheRead: Math.round(context),
            cacheW5m: Math.round(written),
            cwd: projectRoot,
            projectRoot,
          });
          context = Math.min(context + written, 165_000);
          last = ts;
        }
        ts += between(1, 7) * 60_000;
      }
      sessions.push({ sessionId, tool: "claude_code", projectRoot, firstTs: iso(first), lastTs: iso(last) });
    }
  }
  const plan = { tier: "default_claude_max_5x", name: "Max 5x", origin: "claude_code" };
  // the window of STORY holds its own work alone: what the year began inside it goes
  const story = burntWindow(s, plan);
  const began = ({ firstTs }) => firstTs >= iso(STORY[0]) && firstTs < iso(STORY[1]);
  const gone = new Set(sessions.filter(began).map((session) => session.sessionId));
  const kept = (row) => !gone.has(row.sessionId);
  rows = [...rows.filter(kept), ...story.rows];
  prompts = [...prompts.filter(kept), ...story.prompts];
  sessions = [...sessions.filter(kept), ...story.sessions];
  // the readings: the cost of the week so far, one at most every half hour of work, as the status line gives them
  const byTime = [...rows].sort((a, b) => (a.tsUtc < b.tsUtc ? -1 : 1));
  for (let k = 11; k >= 0; k--) {
    const reset = RICH_RESET - k * 7 * DAY;
    const from = iso(reset - 7 * DAY);
    const to = iso(reset);
    const readings = [];
    let usd = 0;
    let at = 0;
    for (const row of byTime) {
      if (row.tsUtc < from || row.tsUtc >= to) continue;
      usd += cost.costLogged({ cacheW1h: 0, ...row }).costUsd;
      if (Date.parse(row.tsUtc) - at < HOUR / 2) continue;
      at = Date.parse(row.tsUtc);
      readings.push({
        at: row.tsUtc,
        window: "seven_day",
        utilization: Math.min(100, Math.round(usd / USD_PER_POINT)),
        resetsAt: to,
        source: "statusline",
      });
    }
    limits.writeLimitReadings(s, readings, plan);
  }
  const five = { at: iso(end - 4 * 60_000), source: "statusline" };
  limits.writeLimitReadings(
    s,
    [{ ...five, window: "five_hour", utilization: 31, resetsAt: iso(end + 1.7 * HOUR) }],
    plan,
  );
  return { rows, prompts, sessions };
}

const now = rich ? RICH_NOW : DEMO_NOW;
const s = store.openStore(db);
try {
  if (!unpriced) pricing.ensurePricingVersion(s);
  store.pinTimezone(s, "UTC");

  const { rows, prompts, sessions } = rich ? richYear(s) : poor ? poorWeek(s) : smallDemo(s);
  store.upsertRequests(s, rows);
  store.insertPrompts(s, prompts);
  for (const session of sessions) store.upsertSession(s, session);
  store.setMeta(s, "last_ingest_at", now);
} finally {
  s.close();
}

const config = join(dir, "config.json");
writeFileSync(
  config,
  `${JSON.stringify({ timezone: "UTC", hostLabel: rich ? "macbook" : "demo", limits: { enabled: true } }, null, 2)}\n`,
);

process.stdout.write(
  `wrote ${db} and ${config}\n` +
    `METER_NOW=${now} node dist/cli.js dashboard --db ${JSON.stringify(db)} --config ${JSON.stringify(config)} --out ${JSON.stringify(join(dir, "dashboard.html"))}\n`,
);
