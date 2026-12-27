import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { insertEvents, openStore, setMeta } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { validate } from "../contract/validate.js";
import { type Env, run, seedProject, staleStorePrices, tempEnv } from "./rollup-helpers.js";

// `meter window`: the 5-hour window that resets at 15:00 UTC on 2026-12-01, and one that began at 15:30.

const NOW = "2026-12-01T16:00:00.000Z";
const window = (env: Env, ...argv: string[]) =>
  run(["window", ...argv, "--db", env.db, "--config", env.config], env, NOW);

function read(env: Env, at: string, pct: number, resetsAt: string): void {
  const store = openStore(env.db);
  writeLimitReadings(store, [{ at, window: "five_hour", utilization: pct, resetsAt, source: "manual" }], {
    tier: null,
    name: null,
    origin: null,
  } as never);
  store.close();
}

/** Two projects in the first window, $12 and $4, with 40% used; a second window with a reading and no work. */
function seeded(config: Record<string, unknown> = {}): Env {
  const env = tempEnv(config);
  seedProject(env, "shop", { tsUtc: "2026-12-01T10:05:00.000Z", input: 3_000_000 });
  seedProject(env, "blog", { tsUtc: "2026-12-01T10:20:00.000Z", input: 1_000_000 });
  read(env, "2026-12-01T10:10:00.000Z", 30, "2026-12-01T15:00:00.000Z");
  read(env, "2026-12-01T10:30:00.000Z", 40, "2026-12-01T15:00:00.000Z");
  read(env, "2026-12-01T15:40:00.000Z", 2, "2026-12-01T20:30:00.000Z");
  return env;
}

test("a window reads as when, then who, then how sure it is", async () => {
  const result = await window(seeded(), "--at", "2026-12-01T11:00:00Z");
  assert.equal(result.code, 0);
  assert.equal(
    result.out,
    `5-hour window 2026-12-01 10:00 to 15:00 (UTC): 40% used by 10:30
≈ $16.00 API-equivalent · 2 requests · 2 sessions

when         used  cost    most of it
10:00-10:10  +30%  $12.00  shop seed-sho
10:10-10:30  +10%  $4.00   blog seed-blo

limit   cost    sub-agents  runs  project  began        session   name
≈30.0%  $12.00                    shop     12-01 10:05  seed-sho
≈10.0%  $4.00                     blog     12-01 10:20  seed-blo

The percents of sessions are an estimate, shared out by cost. claude.ai and computers Meter does not read use the same limit, so a session's part may be smaller.
`,
  );
});

test("without --at it is the running window; points without work are said in words", async () => {
  const result = await window(seeded());
  assert.equal(result.code, 0);
  assert.match(result.out, /^5-hour window 2026-12-01 15:30 to 20:30 \(UTC\), running: 2% used by 15:40\n/);
  assert.match(
    result.out,
    /\n2% was used while Meter saw no work: on claude\.ai or on a computer Meter does not read\.\n/,
  );
});

test("--at takes a local time, a local date and time, or an ISO time", async () => {
  const env = seeded({ timezone: "Europe/Warsaw" });
  for (const at of ["12:00", "2026-12-01 12:00", "2026-12-01T12:00", "2026-12-01T11:00:00Z"]) {
    assert.match((await window(env, "--at", at)).out, /^5-hour window 2026-12-01 11:00 to 16:00/, at);
  }
  // 23:00 has not come yet today, so it is the one of yesterday
  assert.match((await window(env, "--at", "23:00")).err, /at 2026-11-30 23:00\./);
});

test("--list names the windows, the newest first", async () => {
  const result = await window(seeded(), "--list");
  assert.equal(
    result.out,
    `window                  used  full at  cost    most of it
2026-12-01 15:30-20:30  2%             $0.00
2026-12-01 10:00-15:00  40%            $16.00  ≈30.0% shop seed-sho
One of them: meter window --at "2026-12-01 15:30"
`,
  );
});

test("--at on the days the clocks change is the time it says", async () => {
  const env = tempEnv({ timezone: "Europe/Warsaw" });
  seedProject(env, "shop", { tsUtc: "2026-03-29T21:00:00.000Z", input: 1 });
  read(env, "2026-03-29T19:00:00.000Z", 5, "2026-03-29T23:00:00.000Z");
  read(env, "2026-10-25T20:00:00.000Z", 5, "2026-10-26T00:00:00.000Z");
  assert.match(
    (await window(env, "--at", "2026-03-29 23:30")).out,
    /^5-hour window 2026-03-29 20:00 to 01:00/,
  );
  assert.match(
    (await window(env, "--at", "2026-10-25 23:30")).out,
    /^5-hour window 2026-10-25 20:00 to 01:00/,
  );
});

test("a model without a price is n/a, and the words say that the other percents are too high", async () => {
  const env = tempEnv();
  seedProject(env, "new", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1_000_000, model: "some-new-model" });
  read(env, "2026-12-01T11:00:00.000Z", 10, "2026-12-01T15:00:00.000Z");
  const alone = await window(env, "--at", "2026-12-01 11:00");
  assert.match(alone.out, /≈ n\/a API-equivalent/);
  assert.doesNotMatch(alone.out, /\$0\.00/);
  assert.match(
    alone.out,
    /1000000 tokens, all of models without a price: no session has a cost or a percent\.\n$/,
  );
  seedProject(env, "shop", { tsUtc: "2026-12-01T10:06:00.000Z", input: 1_000_000 });
  assert.match(
    (await window(env, "--at", "2026-12-01 11:00")).out,
    /1000000 tokens are of a model without a price\. What they used is in the percents of the other sessions, so those are too high\./,
  );
});

test("a model without a price took it and the priced work came later: n/a, and no percent is called too high", async () => {
  const env = tempEnv();
  seedProject(env, "new", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1_000_000, model: "some-new-model" });
  seedProject(env, "shop", { tsUtc: "2026-12-01T12:00:00.000Z", input: 1_000_000 });
  read(env, "2026-12-01T10:10:00.000Z", 60, "2026-12-01T15:00:00.000Z");
  const { out } = await window(env, "--at", "2026-12-01 11:00");
  assert.match(out, /\nn\/a {4}\$4\.00 .*shop/);
  assert.match(
    out,
    /1000000 tokens are of a model without a price\. What they used is in no session's percent\./,
  );
  assert.doesNotMatch(out, /too high|≈0\.0%/);
});

test("the line of the other sessions is n/a when none of them was measured or has a price", async () => {
  const late = tempEnv();
  const unpriced = tempEnv();
  seedProject(late, "first", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1_000_000 });
  for (let i = 0; i < 11; i++) {
    const project = `p${i}`;
    seedProject(late, project, { tsUtc: "2026-12-01T12:00:00.000Z", input: 1_000_000 });
    seedProject(unpriced, project, { tsUtc: "2026-12-01T10:05:00.000Z", input: 1, model: "some-new-model" });
  }
  read(late, "2026-12-01T11:00:00.000Z", 10, "2026-12-01T15:00:00.000Z");
  read(unpriced, "2026-12-01T11:00:00.000Z", 10, "2026-12-01T15:00:00.000Z");
  assert.match(
    (await window(late, "--at", "2026-12-01 11:00")).out,
    /and 2 more: n\/a of the limit, \$8\.00/,
  );
  assert.match(
    (await window(unpriced, "--at", "2026-12-01 11:00")).out,
    /and 1 more: n\/a of the limit, n\/a \(/,
  );
});

test("points used while Meter saw no work are said beside the sessions", async () => {
  const env = tempEnv();
  seedProject(env, "shop", { tsUtc: "2026-12-01T10:25:00.000Z", input: 1_000_000 });
  read(env, "2026-12-01T10:10:00.000Z", 60, "2026-12-01T15:00:00.000Z");
  read(env, "2026-12-01T10:30:00.000Z", 61, "2026-12-01T15:00:00.000Z");
  assert.match(
    (await window(env, "--at", "2026-12-01 11:00")).out,
    /\n60% was used while Meter saw no work: on claude\.ai or on a computer Meter does not read\.\n/,
  );
});

test("a store with other prices is refused with the command that mends it", async () => {
  const env = seeded();
  staleStorePrices(env);
  const result = await window(env);
  assert.deepEqual([result.code, result.out], [1, ""]);
  assert.match(result.err, /meter reprice/);
});

test("what it cannot answer is a refusal with one sentence", async () => {
  const env = seeded();
  for (const [argv, said] of [
    [["--at", "noon"], /--at takes a time such as 14:30/],
    [["--at", "2026-02-31 10:00"], /--at takes a time such as 14:30/],
    [["--at", "2026-12-01T11:00:00"], /--at takes a time such as 14:30/],
    [["--at", "12:00", "--list"], /--at and --list do not go together/],
    [
      ["--at", "2026-11-01 12:00"],
      /No reading of a 5-hour window at 2026-11-01 12:00\. .*meter window --list/,
    ],
  ] as const) {
    const result = await window(env, ...argv);
    assert.deepEqual([result.code, result.out], [2, ""], argv.join(" "));
    assert.match(result.err, said);
  }
  const unread = tempEnv();
  seedProject(unread, "shop", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1 });
  const result = await window(unread);
  assert.equal(result.code, 2);
  assert.match(result.err, /No reading of the 5-hour limit yet.*meter statusline install/);
  assert.equal((await window(tempEnv())).code, 2);
});

test("--json is the object of its schema, for a window with families and for one without", async () => {
  const env = seeded();
  const schema = JSON.parse(readFileSync("src/contract/window.v1.schema.json", "utf8"));
  for (const argv of [["--at", "2026-12-01 11:00"], [], ["--at", "2026-12-01 11:00", "--titles"]]) {
    const object = JSON.parse((await window(env, "--json", ...argv)).out);
    assert.equal(object.schema, "corlecti-meter/window@1");
    assert.deepEqual(validate(schema, object), []);
  }
  assert.equal(JSON.parse((await window(env, "--json", "--list")).out).schema, "corlecti-meter/windows@1");
});

test("the runs of a session are counted with it and shown as a number", async () => {
  const env = seeded();
  const store = openStore(env.db);
  insertEvents(store, [
    {
      type: "started_by",
      tsUtc: "2026-12-01T10:20:00.000Z",
      sessionId: "seed-blog-2026-12-01T10:20:00.000Z",
      payload: { parentSessionId: "seed-shop-2026-12-01T10:05:00.000Z", via: "subprocess" },
    },
  ]);
  store.close();
  const { out } = await window(env, "--at", "2026-12-01 11:00");
  assert.match(out, /\n≈40\.0% {2}\$16\.00 {14}1 {5}shop/);
  assert.match(out, /runs: what the session started from a program/);
});

test("a title is printed in the terminal, in JSON only when asked, and never stored", async () => {
  const env = tempEnv();
  const folder = join(env.dir, ".claude", "projects", "-work-shop");
  mkdirSync(folder, { recursive: true });
  const line = (record: unknown) => `${JSON.stringify(record)}\n`;
  writeFileSync(
    join(folder, "s1.jsonl"),
    line({ type: "ai-title", aiTitle: "made up", sessionId: "s1" }) +
      line({ type: "custom-title", customTitle: "old words", sessionId: "s1" }) +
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
      }) +
      line({ type: "custom-title", customTitle: "the \u001b[31mshop window", sessionId: "s1" }),
  );
  assert.equal((await run(["ingest", "--db", env.db, "--config", env.config], env, NOW)).code, 0);
  read(env, "2026-12-01T11:00:00.000Z", 10, "2026-12-01T15:00:00.000Z");
  const { out } = await window(env, "--at", "2026-12-01 11:00");
  assert.match(out, / s1 {7}the \\u001b\[31mshop window\n/);
  assert.doesNotMatch((await window(env, "--json", "--at", "2026-12-01 11:00")).out, /shop window|"title"/);
  assert.match(
    (await window(env, "--json", "--titles", "--at", "2026-12-01 11:00")).out,
    /"title":"the \\u001b\[31mshop window"/,
  );
  assert.equal(readFileSync(env.db).includes("shop window"), false);
});

/** One value of `meta` of the store. */
function meta(env: Env, key: string, value: string): void {
  const store = openStore(env.db);
  setMeta(store, key, value);
  store.close();
}

test("use after the logs were last read is said in one line, in the list too, and no session gets it", async () => {
  const env = tempEnv();
  seedProject(env, "shop", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1_000_000 });
  read(env, "2026-12-01T10:10:00.000Z", 6, "2026-12-01T15:00:00.000Z");
  read(env, "2026-12-01T10:30:00.000Z", 32, "2026-12-01T15:00:00.000Z");
  meta(env, "last_ingest_at", "2026-12-01T10:11:00.000Z");
  const { out } = await window(env, "--at", "2026-12-01 11:00");
  assert.match(
    out,
    /\n26% was used since the logs were last read at 10:11: run "meter ingest" to see by what\.\n/,
  );
  assert.match(out, /\n10:10-10:30 {2}\+26% {2}n\/a {4}not read yet\n/);
  assert.match(out, /\n≈6\.0% .*shop/);
  assert.doesNotMatch(out, /saw no work/);
  assert.match((await window(env, "--list")).out, / {2}26% not read yet\n/);
  const { window: span } = JSON.parse((await window(env, "--at", "2026-12-01 11:00", "--json")).out);
  assert.deepEqual([span.not_read_points, span.unseen_points], [26, 0]);
});

test("with the plan limits off it says so and names the setting", async () => {
  const none = tempEnv({ limits: { enabled: false } });
  seedProject(none, "shop", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1 });
  const refused = await window(none);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /^The plan limits are off.*`meter config set limits\.enabled true`/);
  assert.doesNotMatch(refused.err, /statusline install/);
  const old = await window(seeded({ limits: { enabled: false } }));
  assert.equal(old.code, 0);
  assert.match(old.out, /\nThe plan limits are off.*`meter config set limits\.enabled true`/);
  assert.doesNotMatch((await window(seeded())).out, /limits are off/);
});

test("until this version has read the logs once, one line says that runs are not joined yet", async () => {
  const line =
    /\nThe runs of a session are not joined to it yet: this version of Meter has not read all logs\./;
  const env = seeded();
  const store = openStore(env.db);
  store.db.exec(
    "INSERT INTO files (path, size, mtime, last_ingested) VALUES ('/x.jsonl', 1, 1, '2026-12-01')",
  );
  store.close();
  assert.match((await window(env)).out, line);
  assert.match((await window(env, "--list")).out, line);
  assert.equal(JSON.parse((await window(env, "--json")).out).schema, "corlecti-meter/window@1");
  // the version is taken when a run begins; the line goes when one has ended
  const version = String(createClaudeCodeSource().parserVersion);
  meta(env, "parser_version:claude_code", version);
  assert.match((await window(env)).out, line);
  meta(env, "parser_done:claude_code", version);
  assert.doesNotMatch((await window(env)).out, line);
});

test("without --at the last line leads to the earlier windows, when there are any", async () => {
  assert.match((await window(seeded())).out, /\nEarlier windows: meter window --list\n$/);
  assert.doesNotMatch((await window(seeded(), "--at", "2026-12-01 11:00")).out, /Earlier windows/);
  const one = tempEnv();
  seedProject(one, "shop", { tsUtc: "2026-12-01T10:05:00.000Z", input: 1_000_000 });
  read(one, "2026-12-01T10:10:00.000Z", 6, "2026-12-01T15:00:00.000Z");
  const { out } = await window(one);
  assert.doesNotMatch(out, /Earlier windows/);
  assert.match(out, / · 1 request · 1 session\n/);
});

test("without --at a window that was used up earlier has the command that explains it", async () => {
  const env = seeded();
  read(env, "2026-12-01T10:50:00.000Z", 100, "2026-12-01T15:00:00.000Z");
  assert.match(
    (await window(env)).out,
    /\nThe last one that was used up: meter window --at "2026-12-01 10:00"\nEarlier windows: meter window --list\n$/,
  );
  assert.match((await window(env, "--at", "2026-12-01 10:00")).out, /: 100% used by 10:50\n/);
  assert.doesNotMatch((await window(env, "--at", "2026-12-01 10:00")).out, /The last one that was used up/);
  assert.doesNotMatch((await window(seeded())).out, /The last one that was used up/);
});
