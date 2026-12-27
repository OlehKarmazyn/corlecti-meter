import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import {
  type CallDetail,
  cacheRanOut,
  explainSessions,
  type SessionDetail,
  type ThreadDetail,
} from "../../src/rollup/session.js";
import { clip, difference, length, union } from "../../src/rollup/spans.js";
import { explainWindows, fiveHourWindows } from "../../src/rollup/window.js";
import {
  insertEvents,
  insertPrompts,
  openStore,
  type RequestInput,
  type Store,
  setMeta,
  upsertRequests,
  upsertSession,
} from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { validate } from "../contract/validate.js";

// What one session did with its time and money. All times are on 2026-12-01; the 5-hour window of these tests resets at 15:00,
// so it began at 10:00. A million input tokens of claude-opus-5-5 cost $4, a million output tokens $20, and a million tokens
// of cache $5 to write for five minutes, $8 for an hour and $0.2 to read.

const CONFIG = { timezone: "UTC", aliases: {}, groups: {} };
const NOW = { now: "2026-12-01T22:00:00.000Z", home: "/Users/you" };

const at = (time: string): string => `2026-12-01T${time.length === 5 ? `${time}:00` : time}.000Z`;

const SCHEMA = JSON.parse(readFileSync("src/contract/session.v1.schema.json", "utf8"));

/** A store whose logs were read at 21:00. */
function newStore(): Store {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-session-")), "m.db"));
  ensurePricingVersion(store);
  setMeta(store, "last_ingest_at", at("21:00"));
  return store;
}

let made = 0;
/** One request; `millions` of input tokens. */
function request(
  session: string,
  time: string,
  millions: number,
  more: Partial<RequestInput> = {},
): RequestInput {
  made += 1;
  return {
    tsUtc: at(time),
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

function startedBy(store: Store, child: string, parent: string, via = "subprocess"): void {
  insertEvents(store, [
    { type: "started_by", tsUtc: at("10:00"), sessionId: child, payload: { parentSessionId: parent, via } },
  ]);
}

/** Readings of the 5-hour limit, by default of the window that resets at 15:00. */
function read(store: Store, readings: [string, number][], resets = "15:00"): void {
  writeLimitReadings(
    store,
    readings.map(([time, pct]) => ({
      at: at(time),
      window: "five_hour",
      utilization: pct,
      resetsAt: at(resets),
      source: "manual" as const,
    })),
    { tier: null, name: null, origin: null } as never,
  );
}

/** `details`: what the transcripts say, by session; none: they are gone. */
const explain = (store: Store, sessionId: string, details: Record<string, SessionDetail> = {}) => {
  const asked = [{ sessionId, details: new Map(Object.entries(details)) }];
  const [found] = explainSessions(store, CONFIG, asked, { ...NOW, calls: true });
  assert.ok(found);
  assert.deepEqual(validate(SCHEMA, JSON.parse(JSON.stringify(found))), []);
  return found;
};
const sum = (values: (number | null)[]): number =>
  Math.round(values.reduce<number>((total, value) => total + (value ?? 0), 0) * 100) / 100;

test("time that two threads share counts once", () => {
  assert.deepEqual(
    union([
      [5, 9],
      [0, 3],
      [2, 4],
      [4, 5],
      [7, 7],
      [20, 10],
    ]),
    [[0, 9]],
  );
  assert.equal(
    length([
      [0, 10],
      [0, 10],
      [20, 25],
    ]),
    15,
  );
});

test("a stretch is what is left of it without the others", () => {
  assert.deepEqual(
    difference(
      [
        [0, 10],
        [20, 30],
        [40, 50],
      ],
      [
        [2, 4],
        [8, 22],
        [25, 26],
        [39, 60],
      ],
    ),
    [
      [0, 2],
      [4, 8],
      [22, 25],
      [26, 30],
    ],
  );
  assert.deepEqual(difference([[0, 5]], []), [[0, 5]]);
  assert.deepEqual(
    clip(
      [
        [0, 5],
        [8, 9],
      ],
      3,
      8,
    ),
    [[3, 5]],
  );
});

// ---- cost and points ---------------------------------------------------------------------------------------------------

test("a session is counted with what it started from a program at every level, and without a window it launched", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:05", 1),
    request("top", "10:06", 2, { agentId: "a1", attributionAgent: "Explore" }),
    request("run-1", "10:10", 3),
    request("run-2", "10:20", 4),
    request("run-2", "10:21", 5, { agentId: "a2" }),
    request("window", "10:30", 6),
    request("other", "10:40", 7),
  ]);
  startedBy(store, "run-1", "top");
  startedBy(store, "run-2", "run-1");
  startedBy(store, "silent", "top");
  startedBy(store, "window", "top", "launch");
  const found = explain(store, "top");
  assert.deepEqual(found.use, {
    cost_usd: 60,
    points: null,
    requests: 5,
    sessions: 3,
    sub_agents: 2,
    unpriced_tokens: 0,
    compactions: 0,
  });
  assert.deepEqual(
    [found.parts.main, found.parts.subagents, found.parts.runs].map((part) => [part.cost_usd, part.requests]),
    [
      [4, 1],
      [8, 1],
      [48, 3],
    ],
  );
  assert.deepEqual([found.session.first_at, found.session.last_at], [at("10:05"), at("10:21")]);
  assert.equal(explain(store, "window").session.started_by?.via, "launch");
});

test("a run asked for shows itself with what is below it, and names its starter", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:05", 1),
    request("run-1", "10:10", 3),
    request("run-2", "10:20", 4),
  ]);
  startedBy(store, "run-1", "top");
  startedBy(store, "run-2", "run-1");
  const found = explain(store, "run-1");
  assert.deepEqual([found.use.sessions, found.use.cost_usd], [2, 28]);
  assert.deepEqual(found.session.started_by, { session_id: "top", via: "subprocess" });
  assert.equal(found.session.project, "app");
});

test("a session without a request is there with a cost of 0, no points and no steps", () => {
  const store = newStore();
  upsertSession(store, {
    sessionId: "idle",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: at("10:00"),
  });
  const found = explain(store, "idle");
  assert.deepEqual([found.use.cost_usd, found.use.points, found.use.sessions, found.steps], [0, null, 1, []]);
  assert.deepEqual(
    [found.session.project, found.session.started_at, found.session.first_at],
    ["app", at("10:00"), null],
  );
});

test("the points of a session in one window are the ones of meter window, and its parts add up to them", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:05", 1),
    request("top", "10:30", 1, { agentId: "a1" }),
    request("run", "11:00", 1),
    request("other", "11:10", 4),
  ]);
  startedBy(store, "run", "top");
  read(store, [["12:00", 10]]);
  const [window] = explainWindows(store, CONFIG, fiveHourWindows(store), NOW);
  const family = window?.families.find((f) => f.session_id === "top");
  const found = explain(store, "top");
  assert.equal(family?.points, 4.3);
  assert.equal(found.use.points, 4.3);
  assert.deepEqual(found.windows, [
    {
      starts_at: at("10:00"),
      resets_at: at("15:00"),
      points: 4.3,
      share_pct: family?.share_pct,
      cost_usd: 12,
    },
  ]);
  const points = (session: string) => family?.sessions.find((s) => s.session_id === session)?.points ?? 0;
  assert.equal(found.parts.runs.points, points("run"));
  assert.equal(sum([found.parts.main.points, found.parts.subagents.points]), points("top"));
  assert.equal(sum(found.steps.map((step) => step.points)), 4.3);
});

test("points are shared inside each window: where a dollar was worth more, its steps have more", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:05", 5),
    request("top", "10:25", 5),
    request("top", "15:35", 5),
    request("top", "15:55", 5),
  ]);
  read(store, [["11:00", 12]]);
  read(store, [["16:30", 28]], "20:30");
  const found = explain(store, "top");
  assert.equal(found.use.points, 40);
  assert.deepEqual(
    found.windows.map((w) => [w.starts_at, w.points, w.cost_usd]),
    [
      [at("10:00"), 12, 40],
      [at("15:30"), 28, 40],
    ],
  );
  assert.deepEqual(
    found.steps.map((step) => [step.from, step.points]),
    [
      [at("10:05"), 6],
      [at("10:25"), 6],
      [at("15:35"), 14],
      [at("15:55"), 14],
    ],
  );
});

test("work after the newest reading takes no points from the work before it", () => {
  const store = newStore();
  upsertRequests(store, [request("top", "10:05", 1), request("top", "12:30", 3)]);
  read(store, [["12:00", 10]]);
  const found = explain(store, "top");
  assert.deepEqual(
    found.steps.map((step) => [step.from.slice(11, 16), step.cost_usd, step.points]),
    [
      ["10:05", 4, 10],
      ["12:30", 12, null],
    ],
  );
});

test("a step over a reset has the points of both windows, and work in no window has a cost and no points", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "14:30", 1),
    request("top", "15:01", 1),
    request("top", "15:04", 1),
    request("top", "21:30", 1),
  ]);
  read(store, [["15:02", 6]], "15:03");
  read(store, [["15:30", 10]], "20:03");
  const found = explain(store, "top");
  assert.deepEqual(
    found.windows.map((w) => [w.points, w.cost_usd]),
    [
      [6, 8],
      [10, 4],
    ],
  );
  assert.equal(found.cost_outside_windows_usd, 4);
  assert.deepEqual(
    [found.step_minutes, ...found.steps.map((step) => [step.from.slice(11, 16), step.cost_usd, step.points])],
    [5, ["14:30", 4, 3], ["15:00", 8, 13], ["21:30", 4, null]],
  );
});

test("without a reading there are no points, and the cost stands", () => {
  const store = newStore();
  upsertRequests(store, [request("top", "10:05", 1)]);
  const found = explain(store, "top");
  assert.deepEqual([found.use.points, found.use.cost_usd, found.cost_outside_windows_usd], [null, 4, 4]);
  assert.deepEqual(found.windows, []);
  assert.deepEqual([found.steps[0]?.points, found.parts.main.points], [null, null]);
});

test("the steps are the shortest of which there are at most 48, on whole multiples in UTC", () => {
  const store = newStore();
  const minutes = (n: number, session: string) =>
    Array.from({ length: n }, (_, i) =>
      request(
        session,
        `${String(10 + Math.floor((i * 5) / 60)).padStart(2, "0")}:${String((i * 5) % 60).padStart(2, "0")}`,
        1,
      ),
    );
  upsertRequests(store, [...minutes(48, "four-hours"), ...minutes(49, "more")]);
  assert.deepEqual(
    [explain(store, "four-hours").step_minutes, explain(store, "four-hours").steps.length],
    [5, 48],
  );
  const more = explain(store, "more");
  assert.deepEqual([more.step_minutes, more.steps.length, more.steps[1]?.from], [10, 25, at("10:10")]);
  assert.equal(sum(more.steps.map((step) => step.cost_usd)), 196);
});

test("cents add up to the total in the steps, the parts of a step, the parts and the models", () => {
  const store = newStore();
  const third = { input: 0, output: 0, cacheRead: 1_675_000 }; // $0.335
  upsertRequests(store, [
    request("top", "10:01", 0, third),
    request("top", "10:02", 0, { ...third, agentId: "a1" }),
    request("top", "10:07", 0, { ...third, agentId: "a2" }),
    request("run", "10:12", 0, third),
    request("run", "10:12", 0, { ...third, model: "claude-sonnet-5-5" }),
  ]);
  startedBy(store, "run", "top");
  const found = explain(store, "top");
  const total = found.use.cost_usd;
  assert.equal(sum(found.steps.map((step) => step.cost_usd)), total);
  assert.equal(
    sum([found.parts.main.cost_usd, found.parts.subagents.cost_usd, found.parts.runs.cost_usd]),
    total,
  );
  assert.equal(sum(found.models.map((model) => model.cost_usd)), total);
  for (const step of found.steps) {
    assert.equal(sum([step.main_usd, step.subagents_usd, step.runs_usd]), step.cost_usd);
  }
});

test("a model without a price is n/a, and its tokens are counted", () => {
  const store = newStore();
  upsertRequests(store, [request("top", "10:05", 1, { model: "some-new-model" })]);
  read(store, [["11:00", 10]]);
  const found = explain(store, "top");
  assert.deepEqual(
    [found.use.cost_usd, found.use.points, found.use.unpriced_tokens],
    [null, null, 1_000_000],
  );
  assert.deepEqual(
    [found.steps[0]?.cost_usd, found.parts.main.cost_usd, found.parts.runs.cost_usd],
    [null, null, 0],
  );
});

test("several sessions at once give what each gives alone, with windows a caller has already", () => {
  const store = newStore();
  upsertRequests(store, [request("a", "10:05", 1), request("run", "10:15", 2), request("b", "15:35", 3)]);
  startedBy(store, "run", "a");
  read(store, [["11:00", 9]]);
  read(store, [["16:30", 7]], "20:30");
  const windows = explainWindows(store, CONFIG, fiveHourWindows(store).slice(0, 1), NOW);
  const both = explainSessions(
    store,
    CONFIG,
    [
      { sessionId: "a", details: new Map() },
      { sessionId: "b", details: new Map() },
    ],
    { ...NOW, windows, calls: true },
  );
  assert.deepEqual(both, [explain(store, "a"), explain(store, "b")]);
});

// ---- the cache ---------------------------------------------------------------------------------------------------------

const cached = (cacheRead: number, cacheW5m: number, cacheW1h: number) => ({
  input: 0,
  cacheRead,
  cacheW5m,
  cacheW1h,
});

test("a cache ran out when the pause was longer than it lives and less than half of it was read", () => {
  const before = { tsUtc: at("10:00"), cacheRead: 60, cacheW5m: 40, cacheW1h: 0 };
  assert.equal(cacheRanOut(before, { tsUtc: at("10:06"), cacheRead: 10 }, "5m"), 90);
  assert.equal(cacheRanOut(before, { tsUtc: at("10:06"), cacheRead: 50 }, "5m"), 0);
  assert.equal(cacheRanOut(before, { tsUtc: at("10:01"), cacheRead: 10 }, "5m"), 0);
  assert.equal(cacheRanOut(before, { tsUtc: at("10:06"), cacheRead: 10 }, "1h"), 0);
  assert.equal(cacheRanOut(before, { tsUtc: at("11:01"), cacheRead: 10 }, "1h"), 90);
});

test("written again: a sub-agent after 6 minutes, the main thread after 61 and not after 6", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:00", 0, cached(0, 0, 100_000)),
    request("top", "10:06", 0, cached(10_000, 0, 90_000)),
    request("top", "10:07", 0, cached(0, 0, 100_000)),
    request("top", "11:08", 0, cached(0, 0, 200_000)),
    request("top", "10:00", 0, { ...cached(0, 100_000, 0), agentId: "a1" }),
    request("top", "10:06", 0, { ...cached(20_000, 30_000, 0), agentId: "a1" }),
  ]);
  const { main, subagents } = explain(store, "top").parts;
  assert.deepEqual(main.cache, {
    write_5m: 0,
    write_1h: 490_000,
    rewrites: 1,
    rewritten_5m: 0,
    rewritten_1h: 100_000,
    rewritten_usd: 0.8,
    rewarm_extra_usd: 0.78,
  });
  assert.deepEqual(subagents.cache, {
    write_5m: 130_000,
    write_1h: 0,
    rewrites: 1,
    rewritten_5m: 30_000,
    rewritten_1h: 0,
    rewritten_usd: 0.15,
    rewarm_extra_usd: 0.14,
  });
});

test("the cache of a thread is the kind it wrote last: a main thread that went over to 5 minutes loses it after 6", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:00", 0, cached(0, 0, 100_000)),
    request("top", "10:01", 0, cached(100_000, 10_000, 0)),
    request("top", "10:07", 0, cached(0, 110_000, 0)),
  ]);
  const { cache } = explain(store, "top").parts.main;
  assert.deepEqual([cache.rewrites, cache.rewritten_5m, cache.rewritten_1h], [1, 110_000, 0]);
});

test("the use of a session that was continued stays with the one that ran it, and a compaction with its source", () => {
  const store = newStore();
  upsertRequests(store, [request("first", "10:05", 1), request("second", "11:05", 2)]);
  const compaction = { trigger: "auto", preTokens: 1, postTokens: 1, durationMs: 1, agentId: null };
  insertEvents(store, [
    {
      type: "continued_in",
      tsUtc: at("11:00"),
      sessionId: "first",
      payload: { successorSessionId: "second" },
    },
    { type: "compaction", tsUtc: at("10:30"), sessionId: "first", payload: compaction },
    { type: "compaction", tsUtc: at("10:30"), sessionId: "second", payload: compaction },
    { type: "compaction", tsUtc: at("11:30"), sessionId: "second", payload: compaction },
  ]);
  assert.equal(explain(store, "first").use.compactions, 1);
  assert.equal(explain(store, "second").use.compactions, 1);
});

// ---- time --------------------------------------------------------------------------------------------------------------

type Clocks = [from: string, to: string];
const ms = (time: string): number => Date.parse(at(time));
const spans = (clocks: Clocks[]) => clocks.map(([from, to]) => [ms(from), ms(to)] as const);
const MINUTE = 60_000;

/** One call from its start to its end; no end: it is not in the log. */
function call(
  id: string,
  tool: string,
  start: string,
  end: string | null,
  more: Partial<CallDetail> = {},
): CallDetail {
  return {
    id,
    tool,
    question: tool === "AskUserQuestion" || tool === "ExitPlanMode",
    startedAt: ms(start),
    startedRunningAt: null,
    startSaid: false,
    endedAt: end === null ? null : ms(end),
    outcome: end === null ? "no_result" : "ok",
    repeated: false,
    repeatedAfterFailure: false,
    overOwnLimit: false,
    ...more,
  };
}

/** A thread that worked in `active`; `model`: the part of it that it waited for the model. */
function thread(
  agentId: string | null,
  active: Clocks[],
  more: Partial<Omit<ThreadDetail, "active" | "waitedForModel">> & { model?: Clocks[] } = {},
): ThreadDetail {
  const { model = [], ...rest } = more;
  return {
    agentId,
    calls: [],
    active: spans(active),
    waitedForModel: spans(model),
    backgrounds: [],
    backgroundEnds: [],
    wakeUps: [],
    ...rest,
  };
}
const detail = (...threads: ThreadDetail[]): SessionDetail => ({ threads, retryMs: 0 });

function decision(
  store: Store,
  session: string,
  asked: string,
  answered: string,
  kind: string,
  answer: string | null,
) {
  const payload = { askedTs: at(asked), kind, answer, agentId: null };
  insertEvents(store, [{ type: "decision", tsUtc: at(answered), sessionId: session, payload }]);
}

/** The six times in minutes; they add up to the span. */
function minutesOf(found: ReturnType<typeof explain>): number[] {
  const time = found.time;
  assert.ok(time);
  const six = [time.main_ms, time.subagents_ms, time.runs_ms, time.asked_ms, time.asleep_ms, time.between_ms];
  assert.equal(
    six.reduce((a, b) => a + b, 0),
    time.span_ms,
  );
  return six.map((value) => value / MINUTE);
}

/** A store with one request of session `top`. */
function topStore(): Store {
  const store = newStore();
  upsertRequests(store, [request("top", "10:05", 1)]);
  return store;
}

test("two sub-agents at work in the same ten minutes are ten minutes, and what the main thread does comes first", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread(null, [["10:00", "10:05"]]),
      thread("a1", [["10:03", "10:13"]]),
      thread("a2", [["10:03", "10:13"]]),
    ),
  });
  assert.deepEqual(minutesOf(found), [5, 8, 0, 0, 0, 0]);
});

test("a gap between two stretches of work is between turns, whoever was away", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread(null, [
        ["10:00", "10:05"],
        ["14:00", "14:02"],
      ]),
    ),
  });
  assert.deepEqual(minutesOf(found), [7, 0, 0, 0, 0, 235]);
});

test("a run at work while nothing of the session is, is a time of its own", () => {
  const store = topStore();
  upsertRequests(store, [request("run", "10:20", 1)]);
  startedBy(store, "run", "top");
  const found = explain(store, "top", {
    top: detail(thread(null, [["10:00", "10:10"]])),
    run: detail(thread(null, [["10:08", "10:20"]]), thread("a1", [["10:15", "10:30"]])),
  });
  assert.deepEqual(minutesOf(found), [10, 0, 20, 0, 0, 0]);
  assert.equal(found.runs[0]?.active_ms, 22 * MINUTE);
});

test("a question that is open for an hour is a wait for an answer, never a call that runs", () => {
  const store = topStore();
  decision(store, "top", "10:05", "11:05", "question", "accept");
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "11:06"]], {
        model: [
          ["10:00", "10:05"],
          ["11:05", "11:06"],
        ],
        calls: [call("q", "AskUserQuestion", "10:05", "11:05")],
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [6, 0, 0, 60, 0, 0]);
  assert.equal(found.time?.only_calls_ms, 0);
  assert.deepEqual(found.waits, []);
  const [asked] = found.call_list ?? [];
  assert.deepEqual([asked?.ms, asked?.queued_ms, asked?.asked], [0, 60 * MINUTE, "told"]);
});

test("a sub-agent that works while the person is asked is work", () => {
  const store = topStore();
  decision(store, "top", "10:05", "10:25", "question", "accept");
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:05", "10:25"]], { calls: [call("q", "ExitPlanMode", "10:05", "10:25")] }),
      thread("a1", [["10:10", "10:15"]]),
    ),
  });
  assert.deepEqual(minutesOf(found), [0, 5, 0, 15, 0, 0]);
});

test("a permission is waited for up to the time its call began to run, when the log says that time", () => {
  const store = topStore();
  decision(store, "top", "10:00", "10:40", "permission", "accept");
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:40"]], {
        calls: [call("a", "Bash", "10:00", "10:40", { startedRunningAt: ms("10:30"), startSaid: true })],
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [10, 0, 0, 30, 0, 0]);
  const [wait] = found.waits ?? [];
  assert.deepEqual([wait?.ms, wait?.queued_ms, wait?.asked], [10 * MINUTE, 30 * MINUTE, "told"]);
  assert.equal(found.time?.only_calls_ms, 10 * MINUTE);
  assert.deepEqual(found.time?.asked_untold, { calls: 0, ms: 0 });
});

test("a permission that was given with no word of when is named apart, and is no wait for the person", () => {
  const store = topStore();
  decision(store, "top", "10:00", "10:30", "permission", "accept");
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:30"]], {
        // the end of another call says nothing of when this one was allowed
        calls: [
          call("a", "Bash", "10:00", "10:30", {
            startedRunningAt: ms("10:10"),
            overOwnLimit: true,
          }),
        ],
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [30, 0, 0, 0, 0, 0]);
  assert.deepEqual(found.time?.asked_untold, { calls: 1, ms: 20 * MINUTE });
  const [wait] = found.waits ?? [];
  assert.deepEqual([wait?.asked, wait?.ms, wait?.over_own_limit], ["untold", 20 * MINUTE, false]);
});

test("two calls refused in one millisecond are one answer, and neither of them ran", () => {
  const store = topStore();
  decision(store, "top", "10:00", "10:10", "permission", "reject");
  const refused = { outcome: "refused" as const };
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:10"]], {
        calls: [call("a", "Edit", "10:00", "10:10", refused), call("b", "Edit", "10:00", "10:10", refused)],
      }),
    ),
  });
  assert.deepEqual([found.turns.answers, found.turns.answered_ms], [1, 10 * MINUTE]);
  assert.deepEqual(minutesOf(found), [0, 0, 0, 10, 0, 0]);
  assert.deepEqual(
    found.call_list?.map((c) => [c.ms, c.queued_ms, c.asked]),
    [
      [0, 10 * MINUTE, "told"],
      [0, 10 * MINUTE, "told"],
    ],
  );
});

test("only calls: at least one runs and no thread waits for the model; the time in a queue is not running", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread(null, [["10:00", "10:12"]], {
        model: [["10:10", "10:12"]],
        calls: [
          call("a", "Bash", "10:00", "10:02"),
          call("b", "Bash", "10:00", "10:10", { startedRunningAt: ms("10:06") }),
          call("c", "Read", "10:00", null),
        ],
      }),
      thread("a1", [["10:01", "10:02"]], { model: [["10:01", "10:02"]] }),
    ),
  });
  assert.equal(found.time?.only_calls_ms, 5 * MINUTE);
  assert.deepEqual(
    found.calls?.by_tool.map((tool) => [tool.tool, tool.count, tool.busy_ms]),
    [
      ["Bash", 2, 6 * MINUTE],
      ["Read", 1, 0],
    ],
  );
  assert.deepEqual([found.calls?.no_result, found.calls?.over_minute], [1, 2]);
});

test("only calls: nothing of the time a person was asked, also when another call ran beside the question", () => {
  const store = topStore();
  decision(store, "top", "10:01", "10:31", "question", "accept");
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:40"]], {
        model: [["10:00", "10:01"]],
        calls: [call("q", "AskUserQuestion", "10:01", "10:31"), call("b", "Bash", "10:01", "10:40")],
      }),
    ),
  });
  assert.equal(found.time?.only_calls_ms, 9 * MINUTE);
});

const background = (
  id: string,
  start: string,
  end: string | null,
  kind: "command" | "monitor" = "command",
) => ({
  backgrounds: [{ id, kind, at: ms(start) }],
  backgroundEnds: end === null ? [] : [{ id, at: ms(end) }],
});

test("asleep: a background command runs and nothing else does; a run at work in between is not sleep", () => {
  const store = topStore();
  upsertRequests(store, [request("run", "10:20", 1)]);
  startedBy(store, "run", "top");
  const found = explain(store, "top", {
    top: detail(
      thread(
        null,
        [
          ["10:00", "10:05"],
          ["10:50", "10:55"],
        ],
        background("b1", "10:04", "10:50"),
      ),
    ),
    run: detail(thread(null, [["10:20", "10:30"]])),
  });
  assert.deepEqual(minutesOf(found), [10, 0, 10, 0, 35, 0]);
  assert.deepEqual(
    found.sleeps?.map((sleep) => [sleep.from.slice(11, 16), sleep.ms / MINUTE, sleep.on]),
    [
      ["10:30", 20, ["command"]],
      ["10:05", 15, ["command"]],
    ],
  );
});

test("a background task without an end is never sleep: it is counted, and its time is between turns", () => {
  const work: Clocks[] = [
    ["10:00", "10:05"],
    ["10:50", "10:55"],
  ];
  const found = explain(topStore(), "top", {
    top: detail(thread(null, work, background("m1", "10:04", null, "monitor"))),
  });
  assert.deepEqual(minutesOf(found), [10, 0, 0, 0, 0, 45]);
  assert.deepEqual([found.background_without_end, found.sleeps], [1, []]);
});

test("a wake-up is slept for until it is due, also when a prompt came in between", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread(
        null,
        [
          ["10:00", "10:05"],
          ["10:10", "10:12"],
          ["10:40", "10:41"],
        ],
        { wakeUps: [{ at: ms("10:04"), dueAt: ms("10:20") }] },
      ),
    ),
  });
  assert.deepEqual(minutesOf(found), [8, 0, 0, 0, 13, 20]);
  assert.deepEqual(
    found.sleeps?.map((sleep) => sleep.on),
    [["wakeup"], ["wakeup"]],
  );
});

test("the earliest word of an end counts, from whichever thread was told", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread(
        null,
        [
          ["10:00", "10:05"],
          ["10:30", "10:31"],
        ],
        { backgroundEnds: [{ id: "b1", at: ms("10:30") }] },
      ),
      thread("a1", [["10:00", "10:05"]], background("b1", "10:04", "10:20")),
    ),
  });
  assert.deepEqual(minutesOf(found), [6, 0, 0, 0, 15, 10]);
});

test("what a transcript has after the logs were read is left out", () => {
  const store = topStore();
  setMeta(store, "last_ingest_at", at("10:20"));
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:50"]], {
        calls: [call("a", "Bash", "10:10", "10:40"), call("b", "Bash", "10:30", "10:35")],
        ...background("b1", "10:15", "10:45"),
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [20, 0, 0, 0, 0, 0]);
  assert.deepEqual(
    found.call_list?.map((c) => [c.started_at, c.ms, c.outcome]),
    [[at("10:10"), null, "no_result"]],
  );
  assert.equal(found.background_without_end, 1);
});

test("a question that was open when the logs were read is a wait up to then, whenever it was answered", () => {
  const store = topStore();
  setMeta(store, "last_ingest_at", at("19:00"));
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "19:30"]], {
        model: [["10:00", "10:01"]],
        calls: [call("q", "AskUserQuestion", "10:01", "19:30")],
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [1, 0, 0, 539, 0, 0]);
  assert.equal(found.time?.only_calls_ms, 0);
  assert.deepEqual(
    found.call_list?.map((c) => [c.ms, c.queued_ms, c.asked, c.outcome]),
    [[null, 539 * MINUTE, "told", "no_result"]],
  );
});

test("a command that waited for a permission when the logs were read, and was refused since, is a wait up to then", () => {
  const store = topStore();
  setMeta(store, "last_ingest_at", at("19:00"));
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "19:30"]], {
        model: [["10:00", "10:01"]],
        calls: [call("c", "Bash", "10:01", "19:30", { outcome: "refused" })],
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [1, 0, 0, 539, 0, 0]);
  assert.deepEqual(
    found.call_list?.map((c) => [c.ms, c.queued_ms, c.asked, c.outcome]),
    [[null, 539 * MINUTE, "told", "no_result"]],
  );
});

test("what the store has of a time after the logs were read to the end is known, and so is the transcript up to it", () => {
  const store = topStore();
  setMeta(store, "last_ingest_at", at("10:20"));
  upsertRequests(store, [request("top", "10:40", 1)]);
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:50"]], {
        calls: [call("a", "Bash", "10:30", "10:35"), call("b", "Bash", "10:45", "10:46")],
      }),
    ),
  });
  assert.deepEqual(minutesOf(found), [40, 0, 0, 0, 0, 0]);
  assert.deepEqual(
    found.call_list?.map((c) => [c.started_at, c.outcome]),
    [[at("10:30"), "ok"]],
  );
});

test("what a continued session copied is its predecessor's: calls, time, answers and errors", () => {
  const store = newStore();
  upsertRequests(store, [request("first", "10:05", 1), request("second", "11:05", 1)]);
  const error = { apiErrorStatus: 529, error: "overloaded_error" };
  insertEvents(store, [
    {
      type: "continued_in",
      tsUtc: at("11:00"),
      sessionId: "first",
      payload: { successorSessionId: "second" },
    },
    ...["first", "second"].map((sessionId) => ({
      type: "api_error",
      tsUtc: at("10:07"),
      sessionId,
      payload: error,
    })),
    // after the last shared request, and still a copy
    ...["first", "second"].map((sessionId) => ({
      type: "api_error",
      tsUtc: at("11:00:01"),
      sessionId,
      payload: error,
    })),
    { type: "api_error", tsUtc: at("11:06"), sessionId: "second", payload: error },
  ]);
  decision(store, "first", "10:20", "10:30", "question", "accept");
  decision(store, "second", "10:20", "10:30", "question", "accept");
  const copied = call("a", "Bash", "10:06", "10:10");
  const question = call("q", "AskUserQuestion", "10:20", "10:30");
  const details = {
    first: detail(thread(null, [["10:00", "10:30"]], { calls: [copied, question] })),
    second: detail(
      thread(
        null,
        [
          ["10:00", "10:30"],
          ["10:50", "11:10"],
        ],
        { calls: [copied, question, call("b", "Bash", "11:06", "11:08")] },
      ),
    ),
  };
  const first = explain(store, "first", details);
  assert.deepEqual([first.calls?.count, first.errors.count, first.turns.answers], [2, 2, 1]);
  const second = explain(store, "second", details);
  assert.deepEqual([second.calls?.count, second.errors.count, second.turns.answers], [1, 1, 0]);
  assert.deepEqual(minutesOf(second).map(Math.round), [10, 0, 0, 0, 0, 0]);
  assert.equal(second.errors.retry_ms, null);
});

test("a call that a sub-agent's file repeats counts once, as the main thread's", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread("a1", [["10:00", "10:02"]], { calls: [call("same", "Agent", "10:00", "10:01")] }),
      thread(null, [["10:00", "10:05"]], { calls: [call("same", "Agent", "10:00", "10:04")] }),
    ),
  });
  assert.deepEqual(
    found.call_list?.map((c) => [c.agent_id, c.ms]),
    [[null, 4 * MINUTE]],
  );
});

test("the calls are counted by how they ended, and the longest are named", () => {
  const found = explain(topStore(), "top", {
    top: detail(
      thread(null, [["10:00", "10:30"]], {
        calls: [
          call("a", "Bash", "10:00", "10:01", { outcome: "failed" }),
          call("b", "Bash", "10:01", "10:04", { repeated: true, repeatedAfterFailure: true }),
          call("c", "Bash", "10:04", "10:05", { outcome: "refused" }),
          call("d", "mcp__maps__get", "10:05", "10:25", { outcome: "stopped", overOwnLimit: true }),
          call("e", "Read", "10:25", "10:25:59"),
        ],
      }),
    ),
  });
  const { by_tool, ...counts } = found.calls ?? { by_tool: [] };
  assert.deepEqual(counts, {
    count: 5,
    failed: 1,
    refused: 1,
    stopped: 1,
    no_result: 0,
    repeated: 1,
    repeated_after_failure: 1,
    over_minute: 3,
  });
  assert.deepEqual(by_tool[1], {
    tool: "Bash",
    count: 3,
    failed: 1,
    refused: 1,
    repeated: 1,
    busy_ms: 4 * MINUTE,
  });
  assert.deepEqual(
    found.waits?.map((wait) => [wait.tool, wait.ms, wait.outcome, wait.over_own_limit]),
    [
      ["mcp__maps__get", 20 * MINUTE, "stopped", true],
      ["Bash", 3 * MINUTE, "ok", false],
      ["Bash", MINUTE, "failed", false],
    ],
  );
});

test("a run of calls ends where a person was: a prompt, a turn they began, an answer", () => {
  const store = topStore();
  insertPrompts(store, [
    { tsUtc: at("10:10"), tool: "claude_code", sessionId: "top", chars: 1, isSlashCommand: false },
  ]);
  const turn = (start: string, end: string, origin: string | null) => ({
    type: "turn",
    tsUtc: at(start),
    sessionId: "top",
    payload: { endTs: at(end), workedMs: null, origin, pendingBackground: null },
  });
  insertEvents(store, [turn("10:20", "10:29", "human"), turn("10:40", "10:59", "task_notification")]);
  decision(store, "top", "10:50", "10:51", "permission", "reject");
  const starts = ["10:01", "10:02", "10:11", "10:21", "10:22", "10:23", "10:41", "10:52"];
  const calls = starts.map((start, i) =>
    call(`c${i}`, "Read", start, `${start}:30`, i === 4 ? { outcome: "failed", repeated: true } : {}),
  );
  const found = explain(store, "top", { top: detail(thread(null, [["10:00", "10:59"]], { calls })) });
  assert.deepEqual(found.streaks?.[0], {
    from: at("10:21"),
    to: at("10:41:30"),
    ms: 20.5 * MINUTE,
    calls: 4,
    failed: 1,
    repeated: 1,
  });
  assert.deepEqual(
    found.streaks?.map((streak) => streak.calls),
    [4, 2, 1, 1],
  );
});

test("a turn whose beginner is not said ends a run of calls, for it can be a person", () => {
  const store = topStore();
  insertEvents(store, [
    {
      type: "turn",
      tsUtc: at("10:20"),
      sessionId: "top",
      payload: { endTs: at("10:29"), workedMs: null, origin: null, pendingBackground: null },
    },
  ]);
  const calls = ["10:01", "10:21", "10:22"].map((start, i) => call(`c${i}`, "Read", start, `${start}:30`));
  const found = explain(store, "top", { top: detail(thread(null, [["10:00", "10:29"]], { calls })) });
  assert.deepEqual(
    found.streaks?.map((streak) => streak.calls),
    [2, 1],
  );
});

test("the turns are Claude Code's own figures; a figure of a whole run is no turn's working time", () => {
  const store = topStore();
  const turn = (start: string, end: string, workedMs: number | null) => ({
    type: "turn",
    tsUtc: at(start),
    sessionId: "top",
    payload: { endTs: at(end), workedMs, origin: "human", pendingBackground: 0 },
  });
  insertEvents(store, [
    turn("10:00", "10:10", 9 * MINUTE),
    turn("10:20", "10:30", 25 * MINUTE),
    turn("10:40", "10:45", null),
  ]);
  assert.deepEqual(explain(store, "top").turns, {
    count: 3,
    worked_ms: 9 * MINUTE,
    without_figure: 2,
    without_figure_ms: 15 * MINUTE,
    answers: 0,
    answered_ms: 0,
  });
});

test("API errors are counted by their word, plan limits among them, and a turn of nothing else is named", () => {
  const store = topStore();
  const event = (type: string, time: string, payload: Record<string, unknown>) => ({
    type,
    tsUtc: at(time),
    sessionId: "top",
    payload,
  });
  insertEvents(store, [
    event("api_error", "10:06", { apiErrorStatus: 529, error: "overloaded_error" }),
    event("api_error", "11:44", { apiErrorStatus: 529, error: "overloaded_error" }),
    event("api_error", "12:00", { apiErrorStatus: null, error: null }),
    event("rate_limit_429", "12:30", { overageStatus: null, rateLimitType: "five_hour", resetsAt: 1 }),
    event("turn", "10:00", { endTs: at("10:07"), workedMs: 60_000, origin: "human", pendingBackground: 0 }),
    event("turn", "11:00", {
      endTs: at("11:44"),
      workedMs: 40 * MINUTE,
      origin: "human",
      pendingBackground: 0,
    }),
  ]);
  const { retry_ms, ...errors } = explain(store, "top", {
    top: { threads: [thread(null, [["10:00", "10:07"]])], retryMs: 5000 },
  }).errors;
  assert.equal(retry_ms, 5000);
  assert.deepEqual(errors, {
    count: 3,
    limit_hits: 1,
    by: [
      { error: "overloaded_error", status: 529, count: 2 },
      { error: "rate_limit", status: 429, count: 1 },
    ],
    only_errors: { turns: 1, ms: 40 * MINUTE },
  });
});

test("the heaviest stretch says what it was made of; each sub-agent has its own line", () => {
  const store = newStore();
  upsertRequests(store, [
    request("top", "10:01", 1),
    request("top", "10:11", 1),
    request("top", "10:12", 2, { agentId: "a1", attributionAgent: "Explore", model: "claude-sonnet-5-5" }),
    request("top", "10:13", 3, { agentId: "a2" }),
    request("top", "10:21", 5),
    request("run", "10:40", 1, { agentId: "a3" }),
  ]);
  startedBy(store, "run", "top");
  const found = explain(store, "top", {
    top: detail(
      thread(null, [["10:00", "10:11"]]),
      thread("a1", [["10:11", "10:14"]], {
        calls: [call("x", "Read", "10:12", "10:13", { outcome: "failed" })],
      }),
      thread("a2", [["10:13", "10:22"]]),
    ),
    run: detail(thread("a3", [["10:39", "10:40"]])),
  });
  assert.deepEqual([found.heaviest?.from, found.heaviest?.to], [at("10:10"), at("10:15")]);
  assert.deepEqual(
    [
      found.heaviest?.cost_usd,
      found.heaviest?.main_usd,
      found.heaviest?.subagents_usd,
      found.heaviest?.requests,
    ],
    [20, 4, 16, 3],
  );
  assert.deepEqual([found.heaviest?.agents_at_once, found.heaviest?.model], [2, "claude-opus-5-5"]);
  assert.deepEqual(
    found.agents.map((a) => [a.session_id, a.agent_id, a.type, a.cost_usd, a.active_ms, a.calls, a.failed]),
    [
      ["top", "a2", null, 12, 9 * MINUTE, 0, 0],
      ["top", "a1", "Explore", 4, 3 * MINUTE, 1, 1],
      ["run", "a3", null, 4, MINUTE, 0, 0],
    ],
  );
  const own = found.agents.filter((agent) => agent.session_id === "top");
  assert.equal(sum(own.map((agent) => agent.cost_usd)), found.parts.subagents.cost_usd);
  assert.deepEqual(
    found.runs.map((run) => [run.session_id, run.cost_usd, run.sub_agents, run.started_by?.via]),
    [["run", 4, 1, "subprocess"]],
  );
});

test("without the transcript the figures of the store stay and the rest is null, never 0", () => {
  const store = topStore();
  upsertRequests(store, [request("top", "10:06", 1, { agentId: "a1" })]);
  decision(store, "top", "10:05", "10:15", "question", "accept");
  const found = explain(store, "top");
  assert.deepEqual(found.transcripts, { read: 0, missing: 1 });
  assert.deepEqual(
    [
      found.time,
      found.calls,
      found.waits,
      found.sleeps,
      found.background_without_end,
      found.call_list,
      found.streaks,
      found.errors.retry_ms,
      found.heaviest?.agents_at_once,
    ],
    [null, null, null, null, null, null, null, null, null],
  );
  assert.deepEqual(
    found.agents.map((agent) => [agent.active_ms, agent.calls, agent.failed, agent.cost_usd]),
    [[null, null, null, 4]],
  );
  assert.deepEqual([found.turns.answers, found.turns.answered_ms, found.errors.count], [1, 10 * MINUTE, 0]);
});

test("with only a run's transcript gone the time is not known, and the rest is of what was read", () => {
  const store = topStore();
  upsertRequests(store, [request("run", "10:20", 1)]);
  startedBy(store, "run", "top");
  const found = explain(store, "top", {
    top: detail(thread(null, [["10:00", "10:05"]], { calls: [call("a", "Read", "10:00", "10:01")] })),
  });
  assert.deepEqual(found.transcripts, { read: 1, missing: 1 });
  assert.deepEqual([found.time, found.sleeps, found.errors.retry_ms], [null, null, null]);
  assert.deepEqual([found.calls?.count, found.runs[0]?.active_ms], [1, null]);
});

test("a session asked for without a request has its time from its transcript", () => {
  const store = newStore();
  upsertSession(store, {
    sessionId: "idle",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: at("10:00"),
  });
  const found = explain(store, "idle", { idle: detail(thread(null, [["10:00", "10:04"]])) });
  assert.deepEqual(minutesOf(found), [4, 0, 0, 0, 0, 0]);
  assert.deepEqual([found.heaviest, found.transcripts], [null, { read: 1, missing: 0 }]);
});
