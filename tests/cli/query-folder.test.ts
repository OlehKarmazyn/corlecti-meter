import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { type Env, ingestFixtures, run, tempEnv } from "./rollup-helpers.js";

// `meter query --by folder`: one row per folder under each project name; `--json --by folder` prints the folder list,
// never a period record. 1 000 000 input tokens of claude-opus-5-5 cost $4.00.

function args(env: Env, extra: string[]): string[] {
  return ["query", "--db", env.db, "--config", env.config, ...extra];
}

/** Project /work/app: one session on 2026-10-01, 750 000 input tokens in /work/app/src and 250 000 in /work/app-fix. */
function seedWorktree(env: Env): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s-app",
      model: "claude-opus-5-5",
      messageId: "msg_1",
      requestKey: "req_1",
      input: 750_000,
      output: 0,
      projectRoot: "/work/app",
      cwd: "/work/app/src",
    },
    {
      tsUtc: "2026-10-01T10:01:00.000Z",
      tool: "claude_code",
      sessionId: "s-app",
      model: "claude-opus-5-5",
      messageId: "msg_2",
      requestKey: "req_2",
      input: 250_000,
      output: 0,
      projectRoot: "/work/app",
      cwd: "/work/app-fix",
    },
  ]);
  store.close();
}

test("folders: query --by folder splits the fixture group into its two folders", async () => {
  const env = tempEnv({ groups: { vanished: ["/vanished"] } });
  await ingestFixtures(env);
  const result = await run(args(env, ["--period", "2026-10", "--by", "folder"]), env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^vanished +other +\$9\.00 +2$/m);
  assert.match(result.out, /^vanished +app +\$4\.25 +4$/m);
  assert.match(result.out, /^project +folder +cost +requests$/m);
});

test("folders: query --json --by folder prints the folder list, not a period record", async () => {
  const env = tempEnv({ groups: { vanished: ["/vanished"] } });
  await ingestFixtures(env);
  const result = await run(args(env, ["--period", "2026-10", "--json", "--by", "folder"]), env);
  assert.equal(result.code, 0, result.err);
  const { schema, folders } = JSON.parse(result.out);
  assert.equal(schema, "corlecti-meter/folders@1");
  assert.deepEqual(
    folders.map(
      (p: {
        project: string;
        folders: { folder: string; cost: number | null; requests: number; unpriced_tokens: number }[];
      }) => [p.project, p.folders.map((f) => [f.folder, f.cost, f.requests, f.unpriced_tokens])],
    ),
    [
      [
        "vanished",
        [
          ["other", 9, 2, 0],
          ["app", 4.25, 4, 390],
        ],
      ],
    ],
  );
});

test("folders: query --by folder splits one row 3:1 by logged cost between a root and its worktree", async () => {
  const env = tempEnv();
  seedWorktree(env);
  const result = await run(args(env, ["--period", "2026-10", "--by", "folder"]), env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^app +app +\$3\.00 +1$/m);
  assert.match(result.out, /^app +app-fix +\$1\.00 +1$/m);
});

test("folders: query --json --by folder of the worktree store", async () => {
  const env = tempEnv();
  seedWorktree(env);
  const result = await run(args(env, ["--period", "2026-10", "--json", "--by", "folder"]), env);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(result.out), {
    schema: "corlecti-meter/folders@1",
    folders: [
      {
        project: "app",
        folders: [
          { folder: "app", cost: 3, unpriced_tokens: 0, tokens: 750_000, requests: 1 },
          { folder: "app-fix", cost: 1, unpriced_tokens: 0, tokens: 250_000, requests: 1 },
        ],
      },
    ],
  });
});

test("folders: query --period activity --by folder is a usage error", async () => {
  const env = tempEnv();
  seedWorktree(env);
  const result = await run(args(env, ["--period", "activity", "--by", "folder"]), env);
  assert.equal(result.code, 2);
  assert.equal(result.err, "query: --by folder needs a usage period, not activity\n");
  assert.equal(result.out, "");
});

test("folders: a worktree folder reaches query --by folder and neither status --dry-run nor the period record", async () => {
  const env = tempEnv();
  seedWorktree(env);
  const now = "2026-10-02T18:00:00Z";
  const status = await run(
    ["status", "--db", env.db, "--config", env.config, "--out", join(env.dir, "s.json"), "--dry-run"],
    env,
    now,
  );
  assert.equal(status.code, 0, status.err);
  const period = await run(args(env, ["--period", "2026-10", "--json"]), env, now);
  assert.equal(period.code, 0, period.err);
  // positive control: the project name does reach both
  assert.ok(JSON.parse(status.out).last7.top_projects.some((p: { name: string }) => p.name === "app"));
  assert.ok(period.out.includes('"app"'));
  const folders = await run(args(env, ["--period", "2026-10", "--by", "folder"]), env, now);
  assert.match(folders.out, /app-fix/);
  assert.ok(!status.out.includes("app-fix"));
  assert.ok(!period.out.includes("app-fix"));
});

test("folders: query --by folder places a request by the configured zone's local day", async () => {
  const env = tempEnv({ timezone: "Europe/Berlin" });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-31T23:30:00.000Z",
      tool: "claude_code",
      sessionId: "s-late",
      model: "claude-opus-5-5",
      messageId: "msg_late",
      requestKey: "req_late",
      input: 1_000_000,
      output: 0,
      projectRoot: "/work/late",
      cwd: "/work/late",
    },
  ]);
  store.close();
  const november = await run(
    args(env, ["--period", "2026-11", "--by", "folder"]),
    env,
    "2026-11-09T12:00:00Z",
  );
  assert.equal(november.code, 0, november.err);
  assert.match(november.out, /^late +late +\$4\.00 +1$/m);
  const october = await run(
    args(env, ["--period", "2026-10", "--by", "folder"]),
    env,
    "2026-11-09T12:00:00Z",
  );
  assert.equal(october.code, 0, october.err);
  assert.doesNotMatch(october.out, /^late /m);
});
