import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { ingestCommand } from "../../src/cli/ingest.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import type { PullRunner } from "../../src/sources/remote/index.js";
import { openStore } from "../../src/store/index.js";
import { validate } from "../contract/validate.js";

const LOCAL = resolve("tests/fixtures/claude-code");
const REMOTE = resolve("tests/fixtures/remote");

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
  copy: string;
}

function tempEnv(remote: Record<string, unknown> = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-remote-cli-"));
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      timezone: "UTC",
      hostLabel: "laptop",
      remotes: [{ label: "workstation", ssh: "workstation", ...remote }],
    }),
  );
  return {
    dir,
    db: join(dir, "store", "m.db"),
    config,
    status: join(dir, "status.json"),
    copy: join(dir, "store", "remotes", "workstation"),
  };
}

/** A runner that copies the remote fixture where rsync would put it, and succeeds. */
const copying: PullRunner = (_command, args) => {
  cpSync(REMOTE, args[args.length - 1] as string, { recursive: true });
  return { status: 0 };
};

const refused: PullRunner = () => ({ status: 255 });

const neverCalled: PullRunner = () => {
  throw new Error("the network was touched");
};

async function run(
  argv: string[],
  env: Env,
  pull: PullRunner,
  now = "2026-10-09T12:00:00Z",
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(
    [...argv, "--db", env.db, "--config", env.config],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_STATUS: env.status, METER_NOW: now },
    },
    [ingestCommand({ pull }), syncCommand({ pull }), status],
  );
  return { code, out, err };
}

function hosts(env: Env): { host: string; n: number }[] {
  const store = openStore(env.db);
  const rows = store.db
    .prepare("SELECT host_id, count(*) AS n FROM requests GROUP BY host_id ORDER BY host_id")
    .all()
    .map((r) => ({ host: r.host_id === store.hostId ? "local" : String(r.host_id), n: Number(r.n) }));
  store.close();
  return rows;
}

function statusFile(env: Env): Record<string, unknown> {
  return JSON.parse(readFileSync(env.status, "utf8"));
}

test("ingest pulls the remote and counts its copy under remote:<label>", async () => {
  const env = tempEnv();
  const result = await run(["ingest", "--root", LOCAL], env, copying);
  assert.equal(result.code, 0);
  assert.equal(result.err, "");
  assert.deepEqual(hosts(env), [
    { host: "local", n: 6 },
    { host: "remote:workstation", n: 1 },
  ]);
});

test("a config without a remotes entry starts no program and counts the local logs", async () => {
  const env = tempEnv();
  writeFileSync(env.config, '{"timezone":"UTC","hostLabel":"laptop"}');
  const result = await run(["ingest", "--root", LOCAL], env, neverCalled);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(hosts(env), [{ host: "local", n: 6 }]);
});

test("a failed pull still ingests the local logs, exits 1 and says so in one line without a path", async () => {
  const env = tempEnv();
  const result = await run(["ingest", "--root", LOCAL], env, refused);
  assert.equal(result.code, 1);
  assert.equal(result.err, "remote workstation: not reached (ssh failed); its last copy is counted\n");
  assert.deepEqual(hosts(env), [{ host: "local", n: 6 }]);
});

test("links of the remote that were left out are said in one line, with their number and no name; the run is a good one", async () => {
  const env = tempEnv();
  const linked: PullRunner = (command, args, timeoutMs) => ({
    ...copying(command, args, timeoutMs),
    output:
      'skipping non-regular file "projects/-home-you-secret"\nskipping non-regular file "projects/-home-you-other"\n',
  });
  const result = await run(["ingest", "--root", LOCAL], env, linked);
  assert.equal(result.code, 0);
  assert.equal(
    result.err,
    "remote workstation: 2 symbolic links of its Claude Code folder were not copied; chats behind them are not counted\n",
  );
});

test("a failed pull shows in status.json until a later pull succeeds", async () => {
  const env = tempEnv();
  await run(["ingest", "--root", LOCAL], env, refused, "2026-10-09T10:00:00Z");
  await run(["ingest", "--root", LOCAL], env, refused, "2026-10-09T11:00:00Z");
  assert.equal((await run(["status"], env, neverCalled)).code, 0);
  assert.deepEqual(statusFile(env).remotes, [{ label: "workstation", since: "2026-10-09T10:00:00.000Z" }]);
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, statusFile(env)), []);
  await run(["ingest", "--root", LOCAL], env, copying, "2026-10-09T12:00:00Z");
  await run(["status"], env, neverCalled);
  assert.equal("remotes" in statusFile(env), false);
});

test("sync: a failed pull exits 1, and the status stage writes the failure", async () => {
  const env = tempEnv();
  const result = await run(["sync", "--root", LOCAL], env, refused);
  assert.equal(result.code, 1);
  assert.ok(result.err.includes("remote workstation: not reached (ssh failed)"));
  assert.deepEqual(hosts(env), [{ host: "local", n: 6 }]);
  assert.deepEqual(statusFile(env).remotes, [{ label: "workstation", since: "2026-10-09T12:00:00.000Z" }]);
});

test("sync pulls and counts the remote", async () => {
  const env = tempEnv();
  const result = await run(["sync", "--root", LOCAL], env, copying);
  assert.equal(result.code, 0);
  assert.deepEqual(hosts(env), [
    { host: "local", n: 6 },
    { host: "remote:workstation", n: 1 },
  ]);
});

test("--dry-run never pulls and reads the copy already there", async () => {
  const env = tempEnv();
  mkdirSync(env.copy, { recursive: true });
  cpSync(REMOTE, env.copy, { recursive: true });
  const result = await run(["ingest", "--dry-run", "--root", LOCAL], env, neverCalled);
  assert.equal(result.code, 0);
  assert.match(result.out, /^dry run: 8 files read, requests inserted 7,/);
  assert.equal(existsSync(env.db), false);
});

test("--no-remotes skips the pull and still reads the copy already there", async () => {
  const env = tempEnv();
  mkdirSync(env.copy, { recursive: true });
  cpSync(REMOTE, env.copy, { recursive: true });
  const result = await run(["ingest", "--no-remotes", "--root", LOCAL], env, neverCalled);
  assert.equal(result.code, 0);
  assert.deepEqual(hosts(env), [
    { host: "local", n: 6 },
    { host: "remote:workstation", n: 1 },
  ]);
});

test("sync --no-remotes does not touch the network", async () => {
  const env = tempEnv();
  const result = await run(["sync", "--no-remotes", "--root", LOCAL], env, neverCalled);
  assert.equal(result.code, 0);
});

test("a disabled remote is neither pulled nor read nor shown", async () => {
  const env = tempEnv({ enabled: false });
  mkdirSync(env.copy, { recursive: true });
  cpSync(REMOTE, env.copy, { recursive: true });
  const result = await run(["ingest", "--root", LOCAL], env, neverCalled);
  assert.equal(result.code, 0);
  assert.deepEqual(hosts(env), [{ host: "local", n: 6 }]);
});

test("a copy folder that cannot be made is a failed pull: local rows stored, failure recorded, exit 1, no path", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, "store"), { recursive: true });
  writeFileSync(join(env.dir, "store", "remotes"), "a file where the folder of the copies goes");
  const result = await run(["ingest", "--root", LOCAL], env, neverCalled);
  assert.equal(result.code, 1);
  assert.equal(
    result.err,
    "remote workstation: not reached (copy folder could not be made); its last copy is counted\n",
  );
  assert.deepEqual(hosts(env), [{ host: "local", n: 6 }]);
  await run(["status"], env, neverCalled);
  assert.deepEqual(statusFile(env).remotes, [{ label: "workstation", since: "2026-10-09T12:00:00.000Z" }]);
});
