import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { periodObject } from "../../src/rollup/read.js";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { pathMapper } from "../../src/sources/claude-code/project.js";
import { runIngest } from "../../src/sources/ingest.js";
import { openStore } from "../../src/store/index.js";

const LOCAL = resolve("tests/fixtures/claude-code");
const REMOTE = resolve("tests/fixtures/remote");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-remote-host-"));
}

test("pathMap: the longest matching prefix wins", () => {
  const map = pathMapper([
    ["/home/you/", "/Users/you/"],
    ["/home/you/work/", "/Volumes/work/"],
  ]);
  assert.equal(map("/home/you/work/app"), "/Volumes/work/app");
  assert.equal(map("/home/you/notes"), "/Users/you/notes");
});

test("pathMap: the prefix folder itself is mapped, with or without its slash", () => {
  const map = pathMapper([["/home/you/", "/Users/you/"]]);
  assert.equal(map("/home/you"), "/Users/you");
  assert.equal(map("/home/you/"), "/Users/you/");
});

test("pathMap: a folder that only starts with the same letters is not mapped", () => {
  const map = pathMapper([["/home/you/", "/Users/you/"]]);
  assert.equal(map("/home/youx/app"), "/home/youx/app");
});

test("a remote session run in the remote home folder is published as home, never the remote user name", () => {
  const home = realpathSync(tempDir());
  const root = tempDir();
  mkdirSync(join(root, "projects", "-home-you"), { recursive: true });
  writeFileSync(
    join(root, "projects", "-home-you", "h1.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      uuid: "u-h1",
      requestId: "req_h1",
      timestamp: "2026-10-05T10:00:00.000Z",
      sessionId: "0f0e0d0c-0000-4000-8000-0000000000h1",
      cwd: "/home/you",
      message: {
        id: "msg_h1",
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    })}\n`,
  );
  const store = openStore(join(tempDir(), "m.db"));
  ensurePricingVersion(store);
  runIngest(createClaudeCodeSource({ pathMap: [["/home/you/", `${home}/`]] }), root, {
    reader: store,
    writer: store,
    hostId: "remote:workstation",
  });
  const object = periodObject(
    store,
    { timezone: "UTC", hostLabel: "laptop", aliases: {}, groups: {} },
    "2026-10-05",
    {
      now: "2026-10-09T12:00:00.000Z",
      home,
    },
  ) as PeriodObject;
  store.close();
  assert.deepEqual(
    object.rows.map((r) => [r.host, r.project]),
    [["workstation", "home"]],
  );
});

test("pathMap: a path no prefix matches is unchanged", () => {
  const map = pathMapper([["/home/you/", "/Users/you/"]]);
  assert.equal(map("/srv/app"), "/srv/app");
});

test("pathMap: no pairs leaves every path as it is", () => {
  assert.equal(pathMapper([])("/home/you/work/app"), "/home/you/work/app");
});

test("rows ingested with a remote host id carry it; this computer's rows keep the store's own", () => {
  const store = openStore(join(tempDir(), "m.db"));
  runIngest(createClaudeCodeSource(), LOCAL, { reader: store, writer: store });
  runIngest(createClaudeCodeSource(), REMOTE, { reader: store, writer: store, hostId: "remote:workstation" });
  const hosts = (table: string) =>
    store.db
      .prepare(`SELECT host_id, count(*) AS n FROM ${table} GROUP BY host_id ORDER BY host_id`)
      .all()
      .map((r) => ({ host: r.host_id === store.hostId ? "local" : String(r.host_id), n: Number(r.n) }));
  assert.deepEqual(hosts("requests"), [
    { host: "local", n: 6 },
    { host: "remote:workstation", n: 1 },
  ]);
  assert.deepEqual(hosts("prompts"), [
    { host: "local", n: 2 },
    { host: "remote:workstation", n: 1 },
  ]);
  assert.deepEqual(
    hosts("sessions").find((h) => h.host === "remote:workstation"),
    { host: "remote:workstation", n: 1 },
  );
  store.close();
});

test("a remote cwd mapped onto a local git repo resolves to that repo, and the mapped cwd is what is stored", () => {
  const home = realpathSync(tempDir());
  mkdirSync(join(home, "work", "app"), { recursive: true });
  execFileSync("git", ["-C", join(home, "work", "app"), "init", "-q"]);
  const store = openStore(join(tempDir(), "m.db"));
  runIngest(createClaudeCodeSource({ pathMap: [["/home/you/", `${home}/`]] }), REMOTE, {
    reader: store,
    writer: store,
    hostId: "remote:workstation",
  });
  const request = {
    ...store.db.prepare("SELECT cwd, project_root FROM requests WHERE message_id = 'msg_r1'").get(),
  };
  assert.deepEqual(request, { cwd: `${home}/work/app`, project_root: `${home}/work/app` });
  const prompt = { ...store.db.prepare("SELECT project_root FROM prompts").get() };
  assert.deepEqual(prompt, { project_root: `${home}/work/app` });
  store.close();
});

test("a remote cwd no prefix matches falls back to the transcript slug", () => {
  const store = openStore(join(tempDir(), "m.db"));
  runIngest(createClaudeCodeSource({ pathMap: [["/srv/", "/Users/you/"]] }), REMOTE, {
    reader: store,
    writer: store,
    hostId: "remote:workstation",
  });
  const request = {
    ...store.db.prepare("SELECT cwd, project_root FROM requests WHERE message_id = 'msg_r1'").get(),
  };
  assert.deepEqual(request, { cwd: "/home/you/work/app", project_root: "-home-you-work-app" });
  store.close();
});
