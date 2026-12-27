import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import type { ListedFamily } from "../../src/contract/sessions.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { periodSessions } from "../../src/rollup/session-list.js";
import { explainWindow, fiveHourWindows } from "../../src/rollup/window.js";
import { insertEvents, openStore, type Store, upsertRequests, upsertSession } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import { type Env, run, tempEnv } from "./rollup-helpers.js";

// The sessions of a period: `meter query --by session` and the list under it. The clock is 16:00 UTC on 2026-12-01; a million
// input tokens of claude-opus-5-5 cost $4.

const NOW = "2026-12-01T16:00:00.000Z";

function request(session: string, tsUtc: string, millions: number, project = "app", model?: string) {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId: session,
    model: model ?? "claude-opus-5-5",
    messageId: `msg_${session}_${tsUtc}`,
    requestKey: `req_${session}_${tsUtc}`,
    input: Math.round(millions * 1_000_000),
    projectRoot: `/work/${project}`,
    cwd: `/work/${project}`,
  };
}

function reading(
  store: Store,
  at: string,
  pct: number,
  resetsAt: string,
  window: "five_hour" | "seven_day" = "five_hour",
): void {
  writeLimitReadings(store, [{ at, window, utilization: pct, resetsAt, source: "manual" }], {
    tier: null,
    name: null,
    origin: null,
  } as never);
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

function filled(fill: (store: Store) => void, config: Record<string, unknown> = {}): Env {
  const env = tempEnv(config);
  const store = openStore(env.db);
  ensurePricingVersion(store);
  fill(store);
  store.close();
  return env;
}

/** The list under the command, for a period. */
function listed(env: Env, period: string): ListedFamily[] {
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
    return periodSessions(reader, config, period, { now: NOW, home: env.dir }).list.families;
  } finally {
    reader.close();
  }
}

const cents = (parts: readonly { cost_usd: number | null }[]): number =>
  parts.reduce((sum, part) => sum + Math.round((part.cost_usd ?? 0) * 100), 0);
const tenths = (parts: readonly { points: number | null }[]): number =>
  parts.reduce((sum, part) => sum + Math.round((part.points ?? 0) * 10), 0);

// ---- the list ---------------------------------------------------------------------------------------------------------

test("session list: a session and what it started from a program are one row, one it launched is a row of its own", () => {
  const env = filled((store) => {
    upsertRequests(store, [
      request("root", "2026-12-01T10:05:00.000Z", 1),
      request("run-a", "2026-12-01T10:06:00.000Z", 2, "shop"),
      request("run-b", "2026-12-01T10:07:00.000Z", 3),
      request("launched", "2026-12-01T10:08:00.000Z", 1.5),
    ]);
    startedBy(store, "run-a", "root");
    startedBy(store, "run-b", "run-a");
    startedBy(store, "launched", "root", "launch");
  });
  const families = listed(env, "2026-12-01");
  assert.deepEqual(
    families.map((f) => [f.session_id, f.project, f.cost_usd, f.requests, f.sessions.length]),
    [
      ["root", "app", 24, 3, 3],
      ["launched", "app", 6, 1, 1],
    ],
  );
  assert.deepEqual(
    families[0]?.sessions.map((s) => [s.session_id, s.project, s.cost_usd, s.started_by]),
    [
      ["run-b", "app", 12, { session_id: "run-a", via: "subprocess" }],
      ["run-a", "shop", 8, { session_id: "root", via: "subprocess" }],
      ["root", "app", 4, null],
    ],
  );
  assert.deepEqual(families[1]?.started_by, { session_id: "root", via: "launch" });
});

test("session list: a family whose root the store does not hold is named by its first session, as in a window", () => {
  const env = filled((store) => {
    upsertRequests(store, [request("orphan", "2026-12-01T10:05:00.000Z", 1, "shop")]);
    startedBy(store, "orphan", "gone");
    reading(store, "2026-12-01T11:00:00.000Z", 10, "2026-12-01T15:00:00.000Z");
  });
  const [family] = listed(env, "2026-12-01");
  const reader = openReader(env.db);
  assert.ok(reader);
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const [window] = fiveHourWindows(reader);
  assert.ok(window);
  const [theirs] = explainWindow(reader, config, window, { now: NOW, home: env.dir }).families;
  reader.close();
  assert.deepEqual([family?.session_id, family?.project], ["gone", "shop"]);
  assert.deepEqual([theirs?.session_id, theirs?.project], ["gone", "shop"]);
});

/** Costs with thirds of a cent on two days of November and one of December, in three sessions and two projects. */
function uneven(store: Store): void {
  upsertRequests(store, [
    ...["2026-11-29", "2026-11-30", "2026-12-01"].flatMap((day, i) => [
      request("one", `${day}T10:00:00.000Z`, 0.10083 + i / 1000),
      request("two", `${day}T10:01:00.000Z`, 0.20083, "shop"),
      request("three", `${day}T10:02:00.000Z`, 0.30083),
      request("three", `${day}T10:03:00.000Z`, 0.00083, "shop"),
    ]),
    request("new", "2026-12-01T10:04:00.000Z", 1, "app", "some-new-model"),
    request("three", "2026-12-01T10:05:00.000Z", 1, "app", "some-new-model"),
  ]);
}

test("session list: the rows of a day, a month and the last 7 days add up to what meter query says", async () => {
  const env = filled(uneven);
  for (const period of ["2026-11-30", "2026-12-01", "2026-11", "2026-12", "last7", "today"]) {
    const result = await run(
      ["query", "--period", period, "--json", "--db", env.db, "--config", env.config],
      env,
      NOW,
    );
    const { totals } = JSON.parse(result.out);
    const families = listed(env, period);
    assert.equal(cents(families), Math.round(totals.cost_usd * 100), period);
    assert.equal(
      families.reduce((sum, f) => sum + f.requests, 0),
      totals.requests,
      period,
    );
    for (const family of families) assert.equal(cents(family.sessions), cents([family]), period);
  }
});

test("session list: a session with no price at all is null, one with some has the priced part", () => {
  const families = listed(filled(uneven), "2026-12-01");
  assert.equal(families.at(-1)?.session_id, "new");
  assert.equal(families.at(-1)?.cost_usd, null);
  assert.equal(families[0]?.session_id, "three");
  assert.ok((families[0]?.cost_usd ?? 0) > 1.2);
});

test("session list: the most cost first, then the one that began earlier, then the id", () => {
  const env = filled((store) => {
    upsertRequests(store, [
      request("c", "2026-12-01T10:05:00.000Z", 1),
      request("b", "2026-12-01T10:05:00.000Z", 1),
      request("a", "2026-12-01T10:06:00.000Z", 1),
      request("d", "2026-12-01T10:07:00.000Z", 2),
    ]);
    for (const [sessionId, firstTs] of [
      ["a", "2026-12-01T10:06:00.000Z"],
      ["b", "2026-12-01T10:05:00.000Z"],
      ["c", "2026-12-01T10:05:00.000Z"],
      ["d", "2026-12-01T10:07:00.000Z"],
    ] as const) {
      upsertSession(store, { sessionId, tool: "claude_code", projectRoot: "/work/app", firstTs });
    }
  });
  assert.deepEqual(
    listed(env, "2026-12-01").map((f) => f.session_id),
    ["d", "b", "c", "a"],
  );
});

test("session list: the points of a day are the ones meter window gives, all windows of the day together", () => {
  const env = filled((store) => {
    upsertRequests(store, [
      request("one", "2026-12-01T01:00:00.000Z", 3),
      request("two", "2026-12-01T01:10:00.000Z", 1),
      request("one", "2026-12-01T10:05:00.000Z", 1),
      request("late", "2026-12-01T14:30:00.000Z", 1),
    ]);
    reading(store, "2026-12-01T02:00:00.000Z", 80, "2026-12-01T05:00:00.000Z");
    reading(store, "2026-12-01T11:00:00.000Z", 50, "2026-12-01T15:00:00.000Z");
  });
  assert.deepEqual(
    listed(env, "2026-12-01").map((f) => [f.session_id, f.points]),
    [
      ["one", 110],
      ["late", null],
      ["two", 20],
    ],
  );
});

/** A window from 22:00 to 03:00 with 70.3% used by 02:00: `long` works on both sides of midnight, the others on one. */
function overMidnight(store: Store): void {
  upsertRequests(store, [
    request("long", "2026-11-30T22:30:00.000Z", 1),
    request("before", "2026-11-30T23:00:00.000Z", 0.7),
    request("long", "2026-12-01T00:30:00.000Z", 2),
    request("after", "2026-12-01T01:00:00.000Z", 0.9),
    request("before", "2026-12-01T02:30:00.000Z", 5),
  ]);
  reading(store, "2026-11-30T23:30:00.000Z", 20, "2026-12-01T03:00:00.000Z");
  reading(store, "2026-12-01T02:00:00.000Z", 70.3, "2026-12-01T03:00:00.000Z");
}

test("session list: a window over midnight is cut there by cost, and its two days add up to it", () => {
  const env = filled(overMidnight);
  const monday = listed(env, "2026-11-30");
  const tuesday = listed(env, "2026-12-01");
  assert.equal(tenths(monday) + tenths(tuesday), 703);
  const of = (families: ListedFamily[], id: string): number | null | undefined =>
    families.find((f) => f.session_id === id)?.points;
  const [first, second] = [of(monday, "long") ?? 0, of(tuesday, "long") ?? 0];
  assert.ok(Math.abs(second - 2 * first) < 0.15, `${first} and ${second}`);
  assert.ok((of(monday, "before") ?? 0) > 0);
  assert.equal(of(tuesday, "before"), null, "what it did on Tuesday came after the last reading");
  assert.equal(of(monday, "after"), undefined);
  assert.equal(tenths(listed(env, "last7")), 703);
});

// ---- the command ------------------------------------------------------------------------------------------------------

const query = (env: Env, ...argv: string[]) =>
  run(["query", "--by", "session", ...argv, "--db", env.db, "--config", env.config], env, NOW);

test("query --by session: the sessions of a day, their part of the limit, and where to look next", async () => {
  const env = filled((store) => {
    upsertRequests(store, [
      request("0a1b2c3d-one", "2026-12-01T10:05:00.000Z", 3),
      request("5e6f7a8b-run", "2026-12-01T10:06:00.000Z", 1),
      request("9c9c9c9c-two", "2026-12-01T10:20:00.000Z", 1, "shop"),
    ]);
    upsertSession(store, {
      sessionId: "0a1b2c3d-one",
      tool: "claude_code",
      projectRoot: "/work/app",
      firstTs: "2026-11-30T22:00:00.000Z",
    });
    startedBy(store, "5e6f7a8b-run", "0a1b2c3d-one");
    reading(store, "2026-12-01T11:00:00.000Z", 50, "2026-12-01T15:00:00.000Z");
  });
  const result = await query(env, "--period", "2026-12-01");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    `2026-12-01 (day, UTC) · host testhost
≈ $20.00 API-equivalent · 3 requests · 0 prompts · 3 sessions · 2 projects

cost    limit   runs  project  began        session   name
$16.00  ≈40.0%  1     app      11-30 22:00  0a1b2c3d
$4.00   ≈10.0%        shop                  9c9c9c9c

One of them: meter session 0a1b2c3d
`,
  );
});

test("query --by session: no column for a limit nobody has a part of, or for runs when there are none", async () => {
  const env = filled((store) =>
    upsertRequests(store, [request("0a1b2c3d-one", "2026-12-01T10:05:00.000Z", 3)]),
  );
  const { out } = await query(env, "--period", "today");
  assert.match(out, /\ncost {4}project {2}began {2}session {3}name\n\$12\.00 {2}app {13}0a1b2c3d\n/);
  assert.doesNotMatch(out, /limit|runs|%/);
});

test("query --by session: with more than one window it says that 100% is one of them", async () => {
  const env = filled((store) => {
    upsertRequests(store, [
      request("one", "2026-12-01T01:00:00.000Z", 1),
      request("one", "2026-12-01T10:05:00.000Z", 1),
    ]);
    reading(store, "2026-12-01T02:00:00.000Z", 80, "2026-12-01T05:00:00.000Z");
    reading(store, "2026-12-01T11:00:00.000Z", 50, "2026-12-01T15:00:00.000Z");
  });
  const { out } = await query(env, "--period", "2026-12-01");
  assert.match(out, /≈130\.0%/);
  assert.match(out, /\n100% is one whole 5-hour limit, so the sum can be more\.\n/);
});

test("query --by session: 20 are listed, and the rest is one line that adds up; --json has them all", async () => {
  const env = filled((store) =>
    upsertRequests(
      store,
      Array.from({ length: 23 }, (_, i) =>
        request(`s-${String(i).padStart(2, "0")}`, `2026-12-01T10:${10 + i}:00.000Z`, i + 1),
      ),
    ),
  );
  const { out } = await query(env, "--period", "2026-12-01");
  assert.equal(out.match(/^\$.* s-\d\d/gm)?.length, 20);
  assert.match(out, /\nand 3 more: \$24\.00 \(all of them: --json\)\n/);
  assert.equal(JSON.parse((await query(env, "--period", "2026-12-01", "--json")).out).families.length, 23);
});

test("query --by session: without a price a session is n/a, never $0", async () => {
  const env = filled((store) =>
    upsertRequests(store, [request("new", "2026-12-01T10:04:00.000Z", 1, "app", "some-new-model")]),
  );
  const { out } = await query(env, "--period", "2026-12-01");
  assert.match(out, /\nn\/a {3}app/);
  assert.doesNotMatch(out, /\$0\.00/);
});

test("query --by session: a period with nothing in it says so and names no session", async () => {
  const env = filled((store) =>
    upsertRequests(store, [request("one", "2026-12-01T10:04:00.000Z", 1, "app")]),
  );
  const { code, out } = await query(env, "--period", "2026-11-05");
  assert.equal(code, 0);
  assert.match(out, /\nNo usage in this period\.\n$/);
  assert.doesNotMatch(out, /One of them/);
});

test("query --by session --json: sessions@1, with every field of its rows", async () => {
  const env = filled((store) => {
    upsertRequests(store, [
      request("root", "2026-12-01T10:05:00.000Z", 1),
      request("run", "2026-12-01T10:06:00.000Z", 2, "shop"),
    ]);
    startedBy(store, "run", "root");
    reading(store, "2026-12-01T11:00:00.000Z", 30, "2026-12-01T15:00:00.000Z");
  });
  const { out } = await query(env, "--period", "2026-12", "--json");
  assert.deepEqual(JSON.parse(out), {
    schema: "corlecti-meter/sessions@1",
    generated_at: NOW,
    timezone: "UTC",
    period: { kind: "month", start: "2026-12-01", end: "2026-12-31" },
    totals: { cost_usd: 12, sessions: 2 },
    families: [
      {
        session_id: "root",
        project: "app",
        host: null,
        started_at: null,
        started_by: null,
        cost_usd: 12,
        points: 30,
        requests: 2,
        sessions: [
          {
            session_id: "run",
            project: "shop",
            host: null,
            started_at: null,
            started_by: { session_id: "root", via: "subprocess" },
            cost_usd: 8,
            points: 20,
            requests: 1,
          },
          {
            session_id: "root",
            project: "app",
            host: null,
            started_at: null,
            started_by: null,
            cost_usd: 4,
            points: 10,
            requests: 1,
          },
        ],
      },
    ],
  });
});

test("query --by session: a session of another computer has its name beside the project", async () => {
  const env = filled((store) => {
    upsertRequests(store, [request("far", "2026-12-01T10:05:00.000Z", 1)], "remote:pc");
  });
  assert.match((await query(env, "--period", "2026-12-01")).out, /\n\$4\.00 {2}app \(pc\) /);
});

test("query --by session: names are read for the terminal, in JSON only with --titles, and are never stored", async () => {
  const env = tempEnv();
  const folder = join(env.dir, ".claude", "projects", "-work-shop");
  mkdirSync(folder, { recursive: true });
  const line = (record: unknown) => `${JSON.stringify(record)}\n`;
  writeFileSync(
    join(folder, "s1.jsonl"),
    line({
      type: "custom-title",
      customTitle: `the \u001b[31mshop window ${"x".repeat(60)}`,
      sessionId: "s1",
    }) +
      line({
        type: "assistant",
        requestId: "r1",
        timestamp: "2026-12-01T10:05:00.000Z",
        sessionId: "s1",
        cwd: "/nonexistent/shop",
        message: {
          id: "m1",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 1_000_000,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      }),
  );
  assert.equal((await run(["ingest", "--db", env.db, "--config", env.config], env, NOW)).code, 0);
  assert.match((await query(env, "--period", "2026-12-01")).out, / s1 {7}the \\u001b\[31mshop window x+…\n/);
  assert.doesNotMatch((await query(env, "--period", "2026-12-01", "--json")).out, /shop window|"title"/);
  const titled = JSON.parse((await query(env, "--period", "2026-12-01", "--json", "--titles")).out);
  assert.match(titled.families[0].title, /^the .*shop window x{60}$/s);
  assert.match(titled.families[0].sessions[0].title, /shop window/);
  assert.equal(readFileSync(env.db).includes("shop window"), false);
});

test("query --by session: what it cannot answer is a refusal with one sentence", async () => {
  const env = filled(uneven);
  const activity = await query(env, "--period", "activity");
  assert.deepEqual([activity.code, activity.out], [2, ""]);
  assert.match(activity.err, /^query: --by session needs a usage period, not activity\n$/);
  for (const argv of [["--titles"], ["--titles", "--by", "folder"], ["--titles", "--json"]]) {
    const refused = await run(["query", ...argv, "--db", env.db, "--config", env.config], env, NOW);
    assert.deepEqual([refused.code, refused.out], [2, ""], argv.join(" "));
    assert.match(refused.err, /^query: --titles goes with --by session\b.*\n$/);
  }
  assert.match((await run(["query", "--help"], env, NOW)).out, /--by takes .*session.*\n.*--titles/);
});

test("query --by session: until this version has read the logs once, one line says that runs are not joined yet", async () => {
  const env = filled((store) => {
    upsertRequests(store, [request("one", "2026-12-01T10:04:00.000Z", 1)]);
    store.db.exec(
      "INSERT INTO files (path, size, mtime, last_ingested) VALUES ('/x.jsonl', 1, 1, '2026-12-01')",
    );
  });
  assert.match(
    (await query(env, "--period", "2026-12-01")).out,
    /\nThe runs of a session are not joined to it yet.*\nOne of them: meter session one\n$/,
  );
});
