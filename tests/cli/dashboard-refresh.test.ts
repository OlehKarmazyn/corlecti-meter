import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { dashboardCommand, READ_BUSY } from "../../src/cli/dashboard.js";
import { main } from "../../src/cli/index.js";
import { status } from "../../src/cli/status.js";
import { readForPage, syncCommand } from "../../src/cli/sync.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { type Env, tempEnv } from "./rollup-helpers.js";

// `Open dashboard`: the page that is ready opens at once, marked as being refreshed; the new logs are read behind it and the
// finished page takes its place. The browser is a fake that keeps what the file held at the moment it was opened.

const FIXTURE = resolve("tests/fixtures/claude-code");

interface Opened {
  code: number;
  out: string;
  err: string;
  /** the page's text at each start of the browser */
  seen: string[];
}

async function open(
  env: Env,
  now: string,
  read = readForPage,
  argv = ["--open", "--refresh"],
): Promise<Opened> {
  const seen: string[] = [];
  let out = "";
  let err = "";
  const code = await main(
    ["dashboard", ...argv, "--db", env.db, "--config", env.config],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: now },
    },
    [
      dashboardCommand({
        exec: async (_file, args) => {
          seen.push(readFileSync(String(args[0]), "utf8"));
          return { stdout: "" };
        },
        read: (ctx) => read(ctx),
      }),
      syncCommand(),
      status,
    ],
  );
  return { code, out, err, seen };
}

function logs(): { env: Env; page: string } {
  const env = tempEnv({ claudeDir: FIXTURE, statusPath: "~/status.json", limits: { enabled: false } });
  return { env, page: join(env.dir, "dashboard.html") };
}

test("the first click opens a waiting page, then puts the finished page in the same file", async () => {
  const { env, page } = logs();
  const result = await open(env, "2026-10-09T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.seen.length, 1);
  assert.match(result.seen[0] ?? "", /<body data-meter-page [^>]*data-refresh="2026-10-09T12:00:00.000Z">/);
  assert.match(result.seen[0] ?? "", /Your page is being made\./);
  const after = readFileSync(page, "utf8");
  assert.match(after, /<body data-meter-page data-refresh-ms="\d+">/);
  assert.match(after, /class="project-panel"|data-panel/);
});

test("a later click opens the page that is ready, with its figures, and says that it is being refreshed", async () => {
  const { env, page } = logs();
  await open(env, "2026-10-09T12:00:00Z");
  const result = await open(env, "2026-10-09T13:00:00Z");
  assert.match(result.seen[0] ?? "", /data-refresh="2026-10-09T13:00:00.000Z">/);
  assert.match(result.seen[0] ?? "", /data-ago="2026-10-09T12:00:00.000Z"/);
  assert.doesNotMatch(result.seen[0] ?? "", /Your page is being made\./);
  assert.match(readFileSync(page, "utf8"), /data-ago="2026-10-09T13:00:00.000Z"/);
});

test("a click reads the new logs: a chat written since the last reading is on the page and in status.json", async () => {
  const claude = join(tempEnv().dir, "claude");
  mkdirSync(join(claude, "projects", "p"), { recursive: true });
  const env = tempEnv({ claudeDir: claude, statusPath: "~/status.json", limits: { enabled: false } });
  await open(env, "2026-10-09T12:00:00Z");
  const line = {
    type: "assistant",
    timestamp: "2026-10-09T12:30:00.000Z",
    sessionId: "s1",
    requestId: "r1",
    cwd: "/x/zz-new-project",
    message: {
      id: "m1",
      model: "claude-opus-5-6",
      usage: {
        input_tokens: 1000,
        output_tokens: 1000,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  };
  writeFileSync(join(claude, "projects", "p", "s1.jsonl"), `${JSON.stringify(line)}\n`);
  await open(env, "2026-10-09T13:00:00Z");
  const status = JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8")) as {
    today: { requests: number };
  };
  assert.equal(status.today.requests, 1);
  assert.match(readFileSync(join(env.dir, "dashboard.html"), "utf8"), /zz-new-project/);
});

test("a second click while the first still works opens the page and starts no second reading", async () => {
  const { env, page } = logs();
  await open(env, "2026-10-09T12:00:00Z");
  let second: Opened | null = null;
  let readings = 0;
  await open(env, "2026-10-09T13:00:00Z", async (ctx) => {
    readings++;
    second = await open(env, "2026-10-09T13:00:05Z", async () => {
      readings++;
      return 0;
    });
    return readForPage(ctx);
  });
  assert.equal(readings, 1);
  assert.equal((second as Opened | null)?.seen.length, 1);
  assert.match(readFileSync(page, "utf8"), /data-ago="2026-10-09T13:00:00.000Z"/);
});

test("a mark left by a click that was cut off does not stop the next one", async () => {
  const { env, page } = logs();
  await open(env, "2026-10-09T12:00:00Z");
  const cut = readFileSync(page, "utf8").replace(
    /<body data-meter-page [^>]*>/,
    '<body data-meter-page data-refresh-ms="4000" data-refresh="2026-10-09T12:30:00.000Z">',
  );
  writeFileSync(page, cut);
  await open(env, "2026-10-09T13:00:00Z");
  assert.match(readFileSync(page, "utf8"), /data-ago="2026-10-09T13:00:00.000Z"/);
});

test("while the background job holds the lock, the page is made from the store as it stands", async () => {
  const { env, page } = logs();
  await open(env, "2026-10-09T12:00:00Z");
  const result = await withLock(INSTANCE_LOCK, () => open(env, "2026-10-09T13:00:00Z"), { dir: env.dir });
  assert.equal(result.code, 0, result.err);
  const after = readFileSync(page, "utf8");
  assert.match(after, /<body data-meter-page data-refresh-ms="\d+">/);
  assert.match(after, /data-ago="2026-10-09T12:00:00.000Z"/);
});

test("a refresh that writes no page keeps the earlier figures, says so and exits 1", async () => {
  const { env, page } = logs();
  await open(env, "2026-10-09T12:00:00Z");
  const result = await open(env, "2026-10-09T13:00:00Z", async () => 1);
  assert.equal(result.code, 1);
  const after = readFileSync(page, "utf8");
  assert.match(after, /data-refresh-failed="2026-10-09T13:00:00.000Z">/);
  assert.match(after, /data-ago="2026-10-09T12:00:00.000Z"/);
});

test("--open alone reads no logs: the store as it stands", async () => {
  const { env, page } = logs();
  let readings = 0;
  const result = await open(
    env,
    "2026-10-09T12:00:00Z",
    async () => {
      readings++;
      return READ_BUSY;
    },
    ["--open"],
  );
  assert.equal(result.code, 0, result.err);
  assert.equal(readings, 0);
  assert.equal(existsSync(page), true);
});

test("a page of an older build is replaced by the waiting page, which can load itself again", async () => {
  const { env, page } = logs();
  writeFileSync(page, "<!doctype html>\n<html>\n<body>\nold page</body></html>\n");
  const result = await open(env, "2026-10-09T12:00:00Z");
  assert.match(result.seen[0] ?? "", /Your page is being made\./);
  assert.doesNotMatch(readFileSync(page, "utf8"), /old page/);
});

test("--refresh with --out is refused: the reading writes the page of this Mac only", async () => {
  const { env } = logs();
  const result = await open(env, "2026-10-09T12:00:00Z", readForPage, [
    "--refresh",
    "--out",
    join(env.dir, "x.html"),
  ]);
  assert.equal(result.code, 2);
  assert.match(result.err, /--refresh does not go with --out/);
});
