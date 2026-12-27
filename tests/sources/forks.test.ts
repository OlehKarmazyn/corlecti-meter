import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { runIngest } from "../../src/sources/ingest.js";
import { openStore } from "../../src/store/index.js";
import { type Env, run, tempEnv } from "../cli/rollup-helpers.js";

// A fork (`/branch`, `--fork-session`, the Agent SDK's forkSession) is a new session file that repeats the requests of its
// source under its own session id, with the same message and request ids, and whose cost figure starts at the source's.
// `/branch` stamps each copied record with `forkedFrom`; `--fork-session` writes a `derived-from` record, or no mark at
// all in older versions. Every request below is claude-opus-5-5 input: 1M tokens = $4.

const M = 1_000_000;

interface Mark {
  forkedFrom?: string;
}

/** One request of `dollars` at `time` on 2026-10-01, as the file of `session` holds it. */
function ask(session: string, id: string, time: string, dollars: number, mark: Mark = {}): string {
  return JSON.stringify({
    type: "assistant",
    uuid: `u-${session}-${id}`,
    requestId: `req_${id}`,
    timestamp: `2026-10-01T${time}:00.000Z`,
    sessionId: session,
    cwd: "/nonexistent/app",
    ...(mark.forkedFrom === undefined
      ? {}
      : { forkedFrom: { sessionId: mark.forkedFrom, messageUuid: `u-${mark.forkedFrom}-${id}` } }),
    message: {
      id: `msg_${id}`,
      model: "claude-opus-5-5",
      usage: {
        input_tokens: (dollars / 4) * M,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

/** Claude Code's own figure for a session, everything restored from its source included. */
function figure(session: string, dollars: number): string {
  return JSON.stringify({
    type: "cost-state",
    sessionId: session,
    totalCostUSD: dollars,
    modelUsage: { "claude-opus-5-5": { costUSD: dollars } },
  });
}

function continuedIn(from: string, to: string, time: string): string {
  return JSON.stringify({
    type: "continued-in",
    timestamp: `2026-10-01T${time}:00.000Z`,
    sessionId: from,
    continuedInSessionId: to,
  });
}

function derivedFrom(session: string, via: string, id: string): string {
  return JSON.stringify({
    type: "derived-from",
    v: 1,
    sessionId: session,
    sessions: [{ type: "claude_code_session", id, via }],
  });
}

type Files = Record<string, string[]>;

function write(root: string, name: string, lines: string[]): void {
  mkdirSync(join(root, "projects", "-app"), { recursive: true });
  writeFileSync(join(root, "projects", "-app", `${name}.jsonl`), `${lines.join("\n")}\n`);
}

async function ingest(env: Env, root: string): Promise<void> {
  const ran = await run(["ingest", "--root", root, "--db", env.db, "--config", env.config], env);
  assert.equal(ran.code, 0, ran.err);
}

async function october(env: Env): Promise<PeriodObject> {
  const args = ["query", "--json", "--period", "2026-10", "--db", env.db, "--config", env.config];
  const ran = await run(args, env);
  assert.equal(ran.code, 0, ran.err);
  return JSON.parse(ran.out);
}

/** message id -> the session its one row belongs to */
function holders(env: Env): Record<string, string> {
  const store = openStore(env.db);
  const rows = store.db.prepare("SELECT message_id, session_id FROM requests ORDER BY message_id").all();
  store.close();
  return Object.fromEntries(rows.map((r) => [String(r.message_id), String(r.session_id)]));
}

function permutations<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

/** Every order of reading the files, once in one run (the file names give the order) and once in a run per file. */
async function inEveryOrder(files: Files, check: (env: Env, order: string) => Promise<void>): Promise<void> {
  for (const order of permutations(Object.keys(files))) {
    const atOnce = tempEnv();
    const root = mkdtempSync(join(tmpdir(), "meter-forks-"));
    order.forEach((name, i) => {
      write(root, `${i}-${name}`, files[name] ?? []);
    });
    await ingest(atOnce, root);
    await check(atOnce, `${order.join(", ")} in one run`);

    const oneByOne = tempEnv();
    const grows = mkdtempSync(join(tmpdir(), "meter-forks-"));
    for (const name of order) {
      write(grows, name, files[name] ?? []);
      await ingest(oneByOne, grows);
    }
    await check(oneByOne, `${order.join(", ")} in a run each`);
  }
}

test("a branch adds only its own work: $8 and $2 of new work are $10, not $18", async () => {
  const files = {
    source: [ask("source", "X", "10:00", 8), figure("source", 8)],
    fork: [
      ask("fork", "X", "10:00", 8, { forkedFrom: "source" }),
      ask("fork", "A", "11:00", 2),
      figure("fork", 10),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    const { totals } = await october(env);
    assert.equal(totals.cost_usd, 10, order);
    assert.equal(totals.requests, 2, order);
    assert.deepEqual(holders(env), { msg_A: "fork", msg_X: "source" }, order);
  });
});

test("a fork made with --fork-session is told by its derived-from record", async () => {
  const files = {
    zz_source: [ask("zz_source", "X", "10:00", 8), figure("zz_source", 8)],
    aa_fork: [
      derivedFrom("aa_fork", "fork", "zz_source"),
      ask("aa_fork", "X", "10:00", 8),
      ask("aa_fork", "A", "11:00", 2),
      figure("aa_fork", 10),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 10, order);
    assert.deepEqual(holders(env), { msg_A: "aa_fork", msg_X: "zz_source" }, order);
  });
});

test("a session that another one launched is no fork: it stays the source of an unmarked copy", async () => {
  const files = {
    aa_launched: [
      derivedFrom("aa_launched", "launch", "parent"),
      ask("aa_launched", "X", "10:00", 8),
      figure("aa_launched", 8),
    ],
    zz_fork: [ask("zz_fork", "X", "10:00", 8), ask("zz_fork", "A", "11:00", 2), figure("zz_fork", 10)],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 10, order);
    assert.deepEqual(holders(env), { msg_A: "zz_fork", msg_X: "aa_launched" }, order);
  });
});

test("a fork without any mark is told by the requests it repeats, whichever session the program takes for the source", async () => {
  for (const [source, fork] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    const files = {
      [source]: [ask(source, "X", "10:00", 8), ask(source, "P", "12:00", 4), figure(source, 12)],
      [fork]: [ask(fork, "X", "10:00", 8), ask(fork, "A", "11:00", 2), figure(fork, 10)],
    };
    await inEveryOrder(files, async (env, order) => {
      assert.equal((await october(env)).totals.cost_usd, 14, `source ${source}: ${order}`);
    });
  }
});

test("two forks of one session add their own work each", async () => {
  const files = {
    source: [ask("source", "X", "10:00", 8), figure("source", 8)],
    one: [
      ask("one", "X", "10:00", 8, { forkedFrom: "source" }),
      ask("one", "A", "11:00", 2),
      figure("one", 10),
    ],
    two: [
      ask("two", "X", "10:00", 8, { forkedFrom: "source" }),
      ask("two", "B", "11:30", 2),
      figure("two", 10),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 12, order);
    assert.deepEqual(holders(env), { msg_A: "one", msg_B: "two", msg_X: "source" }, order);
  });
});

test("a fork of a fork: every request stays with the session that ran it", async () => {
  const files = {
    source: [ask("source", "X", "10:00", 8), figure("source", 8)],
    child: [
      ask("child", "X", "10:00", 8, { forkedFrom: "source" }),
      ask("child", "A", "11:00", 2),
      figure("child", 10),
    ],
    grandchild: [
      ask("grandchild", "X", "10:00", 8, { forkedFrom: "child" }),
      ask("grandchild", "A", "11:00", 2, { forkedFrom: "child" }),
      ask("grandchild", "B", "12:00", 1),
      figure("grandchild", 11),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 11, order);
    assert.deepEqual(holders(env), { msg_A: "child", msg_B: "grandchild", msg_X: "source" }, order);
  });
});

test("a fork of a continued session leaves both halves of that session their figures", async () => {
  // first: $8 of tokens, figure $9; second goes on: $4 of tokens, figure $9 + $5; the fork adds $2 of tokens
  const files = {
    first: [ask("first", "X", "10:00", 8), figure("first", 9), continuedIn("first", "second", "10:05")],
    second: [
      derivedFrom("second", "resume", "first"),
      ask("second", "X", "10:00", 8),
      ask("second", "Y", "11:00", 4),
      figure("second", 14),
    ],
    fork: [
      derivedFrom("fork", "fork", "second"),
      ask("fork", "X", "10:00", 8),
      ask("fork", "Y", "11:00", 4),
      ask("fork", "F", "12:00", 2),
      figure("fork", 16),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    // $14 of the session, and the fork's $2 at the factor the session shows: 14 / 12
    assert.equal((await october(env)).totals.cost_usd, 16.33, order);
    assert.deepEqual(holders(env), { msg_F: "fork", msg_X: "first", msg_Y: "second" }, order);
  });
});

test("a fork whose source was never read keeps its own figure: it is the only record of that work", async () => {
  const env = tempEnv();
  const root = mkdtempSync(join(tmpdir(), "meter-forks-"));
  write(root, "fork", [
    ask("fork", "X", "10:00", 8, { forkedFrom: "gone" }),
    ask("fork", "A", "11:00", 2),
    figure("fork", 11),
  ]);
  await ingest(env, root);
  assert.equal((await october(env)).totals.cost_usd, 11);
});

test("two forks of a session that was never read count its requests once", async () => {
  const files = {
    one: [
      ask("one", "X", "10:00", 8, { forkedFrom: "gone" }),
      ask("one", "A", "11:00", 2),
      figure("one", 10),
    ],
    two: [
      ask("two", "X", "10:00", 8, { forkedFrom: "gone" }),
      ask("two", "B", "11:30", 3),
      figure("two", 11),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 13, order);
  });
});

test("a source without a figure: its requests and the fork's are priced from the log", async () => {
  const files = {
    source: [ask("source", "X", "10:00", 8)],
    fork: [
      ask("fork", "X", "10:00", 8, { forkedFrom: "source" }),
      ask("fork", "A", "11:00", 2),
      figure("fork", 10),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    const { totals } = await october(env);
    assert.equal(totals.cost_usd, 10, order);
    assert.equal(totals.cost_basis, "logged", order);
  });
});

test("a fork leaves the calibration: a session without a figure keeps its price", async () => {
  const files = {
    source: [ask("source", "X", "10:00", 8), figure("source", 8)],
    fork: [
      ask("fork", "X", "10:00", 8, { forkedFrom: "source" }),
      ask("fork", "A", "11:00", 2),
      figure("fork", 10),
    ],
    other: [ask("other", "O", "13:00", 2)],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 12, order);
  });
});

test("a fork starts at its own first request, not at the copied ones", async () => {
  const env = tempEnv();
  const root = mkdtempSync(join(tmpdir(), "meter-forks-"));
  write(root, "source", [ask("source", "X", "10:00", 8), figure("source", 8)]);
  write(root, "fork", [
    ask("fork", "X", "10:00", 8, { forkedFrom: "source" }),
    ask("fork", "A", "11:00", 2),
    figure("fork", 10),
  ]);
  await ingest(env, root);
  const store = openStore(env.db);
  const rows = store.db.prepare("SELECT session_id, first_ts FROM sessions ORDER BY session_id").all();
  store.close();
  assert.deepEqual(
    rows.map((r) => [r.session_id, r.first_ts]),
    [
      ["fork", "2026-10-01T11:00:00.000Z"],
      ["source", "2026-10-01T10:00:00.000Z"],
    ],
  );
});

test("a fork that did nothing of its own costs nothing", async () => {
  const files = {
    source: [ask("source", "X", "10:00", 8), figure("source", 8)],
    fork: [ask("fork", "X", "10:00", 8, { forkedFrom: "source" }), figure("fork", 8)],
  };
  await inEveryOrder(files, async (env, order) => {
    assert.equal((await october(env)).totals.cost_usd, 8, order);
  });
});

test("a source seen on this computer and on a pulled one, and its fork: the work is counted once", async () => {
  const source = [ask("source", "X", "10:00", 8), figure("source", 8)];
  const fork = [
    ask("fork", "X", "10:00", 8, { forkedFrom: "source" }),
    ask("fork", "A", "11:00", 2),
    figure("fork", 10),
  ];
  for (const order of permutations(["here", "there", "fork"])) {
    const env = tempEnv();
    const store = openStore(env.db);
    ensurePricingVersion(store);
    for (const name of order) {
      const root = mkdtempSync(join(tmpdir(), "meter-forks-"));
      write(root, name, name === "fork" ? fork : source);
      runIngest(createClaudeCodeSource(), root, {
        reader: store,
        writer: store,
        ...(name === "there" ? { hostId: "remote:pc" } : {}),
      });
    }
    store.close();
    assert.equal((await october(env)).totals.cost_usd, 10, order.join(", "));
  }
});

test("a continued session is no fork: each half keeps the figure Claude Code gave it", async () => {
  const files = {
    first: [ask("first", "X", "10:00", 8), figure("first", 9), continuedIn("first", "second", "10:05")],
    second: [
      derivedFrom("second", "resume", "first"),
      ask("second", "X", "10:00", 8),
      ask("second", "Y", "11:00", 4),
      figure("second", 14),
    ],
  };
  await inEveryOrder(files, async (env, order) => {
    const { totals } = await october(env);
    assert.equal(totals.cost_usd, 14, order);
    assert.equal(totals.cost_basis, "cc_allocated", order);
  });
});
