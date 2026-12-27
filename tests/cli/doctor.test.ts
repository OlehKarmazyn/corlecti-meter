import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Check } from "../../src/cli/checks.js";
import { doctorCommand } from "../../src/cli/doctor.js";
import { main } from "../../src/cli/index.js";
import type { Exec } from "../../src/secrets/index.js";
import { renderPlist } from "../../src/service/plist.js";
import { renderPlugin } from "../../src/service/plugin.js";
import { programVersion } from "../../src/service/version.js";
import { inspectStore, openStore, setMeta, upsertRequests } from "../../src/store/index.js";
import { TABLES_V1 } from "../../src/store/schema.js";
import { forbidden, recorder } from "../service/helpers.js";

// `meter doctor` on a temp HOME with an injected exec: what it finds, what it asks, and that it only looks.

const NOW = "2026-12-22T14:05:00.000Z";
const SUPPORT = (home: string) => join(home, "Library", "Application Support", "corlecti-meter");
const PLUGINS = (home: string) => join(home, "Library", "Application Support", "SwiftBar", "Plugins");

/** A temp HOME where Claude Code has one chat, used two minutes before NOW. */
function machine(): string {
  const home = mkdtempSync(join(tmpdir(), "meter-doctor-home-"));
  const project = join(home, ".claude", "projects", "-work-alpha");
  mkdirSync(join(project, "s1", "subagents"), { recursive: true });
  writeFileSync(join(project, "s1.jsonl"), "");
  writeFileSync(join(project, "s1", "subagents", "a.jsonl"), "");
  writeFileSync(join(home, ".claude", "history.jsonl"), "");
  for (const file of ["s1.jsonl", join("s1", "subagents", "a.jsonl"), join("..", "..", "history.jsonl")]) {
    utimesSync(join(project, file), new Date(NOW), new Date("2026-12-22T14:03:00.000Z"));
  }
  return home;
}

/** The files of an installed program of `version`: the copy, the job's plist, the menu bar file. */
function installed(home: string, version: string): void {
  mkdirSync(join(SUPPORT(home), "app"), { recursive: true });
  writeFileSync(join(SUPPORT(home), "app", ".corlecti-meter-install"), '{"files":[]}');
  writeFileSync(join(SUPPORT(home), "app", "package.json"), JSON.stringify({ version }));
  writeFileSync(join(SUPPORT(home), "app", "cli.js"), "");
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(join(home, "Library", "LaunchAgents", "com.corlecti.meter.plist"), "");
  mkdirSync(PLUGINS(home), { recursive: true });
  writeFileSync(join(PLUGINS(home), "corlecti-meter.1m.sh"), "");
}

/** A store read at `at`, holding one request of `model` at that time. */
function store(home: string, at: string, model: string): void {
  const made = openStore(join(SUPPORT(home), "meter.db"));
  upsertRequests(made, [
    { tsUtc: at, tool: "claude_code", sessionId: "s1", model, messageId: "m1", requestKey: "r1", input: 5 },
  ]);
  setMeta(made, "last_ingest_at", at);
  made.close();
}

async function doctor(home: string, argv: string[], exec: Exec, env: Record<string, string> = {}) {
  let out = "";
  let err = "";
  const code = await main(
    ["doctor", ...argv],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: home, METER_NOW: NOW, ...env },
    },
    [doctorCommand({ exec, uid: 501, applications: [], managedSettings: join(home, "managed.json") })],
  );
  return { code, out, err };
}

async function checks(home: string, exec: Exec, argv: string[] = []): Promise<Record<string, Check>> {
  const result = await doctor(home, ["--json", ...argv], exec);
  assert.equal(result.code, 0, result.err);
  const found = (JSON.parse(result.out) as { checks: Check[] }).checks;
  return Object.fromEntries(found.map((check) => [check.id, check]));
}

/** launchd runs the job, SwiftBar reads `folder`. */
const answering =
  (folder: string): Exec =>
  async (file) => ({ stdout: file === "/usr/bin/defaults" ? `${folder}\n` : "state = not running\n" });

test("a CLAUDE_CONFIG_DIR that is no absolute path is one thing to fix, and the other checks still come", async () => {
  const home = machine();
  const result = await doctor(home, ["--all"], recorder(() => true).exec, { CLAUDE_CONFIG_DIR: "conf" });
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /CLAUDE_CONFIG_DIR is not an absolute path[^\n]*\n +Fix: unset CLAUDE_CONFIG_DIR\n/,
  );
  assert.match(result.out, /Claude Code logs/);
});

test("doctor on a new Mac: one thing to fix, exit 0, and no database is made", async () => {
  const home = machine();
  const result = await doctor(
    home,
    [],
    recorder(({ file }) => !["git", "/usr/bin/xcode-select"].includes(file)).exec,
  );
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /✓ Claude Code logs {5}1 chat, the newest used 2 min ago\n/);
  assert.match(result.out, /! Program {14}not set up yet\n +Fix: meter setup\n/);
  assert.match(result.out, /\n1 thing to fix\. Details: meter doctor --all\n$/);
  assert.doesNotMatch(result.out, /schema version/);
  assert.deepEqual(readdirSync(home), [".claude"]);
});

test("doctor on a Mac where everything works: nothing to fix", async () => {
  const home = machine();
  installed(home, programVersion());
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const result = await doctor(home, [], answering(PLUGINS(home)));
  assert.match(result.out, /✓ Reading them {9}last read 4 min ago\n/);
  assert.match(result.out, /✓ Background job {7}running/);
  assert.match(result.out, /✓ Menu bar {13}SwiftBar shows Meter\n/);
  assert.match(result.out, /\nNothing to fix\. Details: meter doctor --all\n$/);
});

test("doctor finds what is wrong: an old copy, a job that is not loaded, another plugin folder, an unknown model", async () => {
  const home = machine();
  installed(home, "0.0.1");
  store(home, "2026-12-20T14:01:00.000Z", "claude-unheard-of");
  const exec: Exec = async (file) => {
    if (file === "/usr/bin/defaults") return { stdout: `${join(home, "MyBar")}\n` };
    throw new Error("Could not find service");
  };
  const found = await checks(home, exec);
  assert.equal(found.program?.fix, "meter install");
  assert.equal(found.job?.fix, "meter install");
  assert.equal(found.reading?.fix, "meter sync");
  assert.equal(found["menu-bar"]?.fix, "meter setup");
  assert.match(found["menu-bar"]?.line ?? "", /SwiftBar reads ~\/MyBar/);
  assert.match(found.prices?.line ?? "", /^claude-unheard-of has no price yet/);
  assert.match(found.prices?.line ?? "", /\(price table of \d{4}-\d{2}-\d{2}\)$/);
});

test("doctor asks five questions of other programs, and all only look", async () => {
  const rec = recorder();
  await doctor(machine(), [], rec.exec);
  assert.deepEqual(rec.calls, [
    { file: "/usr/bin/xcode-select", args: ["-p"] },
    { file: "git", args: ["--version"] },
    { file: "/bin/launchctl", args: ["print", "gui/501/com.corlecti.meter"] },
    { file: "/usr/bin/defaults", args: ["read", "com.ameba.SwiftBar", "PluginDirectory"] },
    { file: "/usr/bin/pgrep", args: ["-a", "-x", "-U", "501", "SwiftBar"] },
  ]);
});

test("doctor --dry-run starts no program and says what it did not ask", async () => {
  const home = machine();
  installed(home, "0.0.1");
  const found = await checks(home, forbidden, ["--dry-run"]);
  assert.equal(found.job?.state, "info");
  assert.match(found.job?.line ?? "", /a dry run does not ask/);
});

test("doctor --all adds the technical lines under the checks", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const result = await doctor(home, ["--all"], recorder().exec);
  assert.match(result.out, /✓ Claude Code logs/);
  assert.match(result.out, /^schema version: 11$/m);
  assert.match(result.out, /^ {2}requests: 1 rows$/m);
  assert.match(result.out, /^status line: not installed$/m);
});

test("doctor --json keeps its fields, adds checks, and prints the same bytes twice", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const first = await doctor(home, ["--json"], recorder().exec);
  const second = await doctor(home, ["--json"], recorder().exec);
  assert.equal(second.out, first.out);
  const report = JSON.parse(first.out);
  assert.deepEqual(Object.keys(report), [
    "blockedFiles",
    "checks",
    "config",
    "dbPath",
    "hostId",
    "journalMode",
    "lock",
    "schemaVersion",
    "statusLine",
    "tables",
    "targets",
    "timezone",
    "timezoneSource",
  ]);
  assert.equal(report.schemaVersion, 11);
  assert.equal(report.journalMode, "wal");
  assert.equal(report.lock, "free");
  assert.equal(report.tables.requests, 1);
  assert.deepEqual(report.checks[0], {
    fix: null,
    id: "logs",
    label: "Claude Code logs",
    line: "1 chat, the newest used 2 min ago",
    state: "ok",
  });
});

test("doctor reads the newest limit reading from the store and from the status line's own memory", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  mkdirSync(join(SUPPORT(home), "spool"));
  writeFileSync(
    join(SUPPORT(home), "spool", "last.json"),
    '{"seven_day":{"at":"2026-12-22T14:00:00.000Z","used_pct":42,"resets_at":null}}',
  );
  assert.equal((await checks(home, recorder().exec))["plan-limits"]?.line, "read 5 min ago");
});

test("doctor on a foreign SQLite file prints its checks, that one as a fix, exits 1 and leaves the file untouched", async () => {
  const home = machine();
  const db = join(home, "foreign.db");
  const foreign = new DatabaseSync(db);
  foreign.exec("CREATE TABLE notes (x)");
  foreign.close();
  const result = await doctor(home, ["--db", db], recorder().exec);
  assert.equal(result.code, 1);
  assert.match(result.out, /! Reading them {9}the file at ~\/foreign\.db is not a history of Meter/);
  assert.ok(result.out.includes(`Fix: open -R '${db}'\n`), result.out);
  assert.equal((await doctor(home, ["--db", db, "--dry-run"], forbidden)).code, 0);
  const check = new DatabaseSync(db);
  assert.deepEqual(
    check
      .prepare("SELECT name FROM sqlite_master")
      .all()
      .map((row) => row.name),
    ["notes"],
  );
  assert.equal(check.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
  check.close();
});

test("doctor on a store of an older version says what brings it up to date, and changes neither its version nor its bytes", async () => {
  const home = machine();
  mkdirSync(SUPPORT(home), { recursive: true });
  const path = join(SUPPORT(home), "meter.db");
  // the first schema: most of today's tables and columns are not there
  const old = new DatabaseSync(path);
  for (const sql of TABLES_V1) old.exec(sql);
  old.exec("INSERT INTO meta VALUES ('schema_version', '1'), ('host_id', 'h1')");
  old.close();
  const before = readFileSync(path);

  const result = await doctor(home, ["--all"], recorder().exec);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /! Reading them {9}the history was made by an older version/);
  assert.match(result.out, /^schema version: 1$/m);
  assert.deepEqual(readFileSync(path), before);
  assert.equal(inspectStore(path)?.schemaVersion, 1);
});

test("doctor finds the Node of the job's plist gone", async () => {
  const home = machine();
  installed(home, "0.0.1");
  writeFileSync(
    join(home, "Library", "LaunchAgents", "com.corlecti.meter.plist"),
    renderPlist({
      label: "com.corlecti.meter",
      nodePath: join(home, "R&D", "node"),
      cliPath: "/x/cli.js",
      tickSeconds: 300,
      stdoutPath: "/x/out",
      stderrPath: "/x/err",
    }),
  );
  const found = await checks(home, recorder().exec);
  assert.equal(found.job?.line, "cannot start: the Node it runs is gone (~/R&D/node)");
  assert.equal(found.job?.fix, "meter install");
});

test("doctor does not run the git of macOS without its tools: that would open an install dialog", async () => {
  const rec = recorder(({ file }) => file === "/usr/bin/xcode-select");
  const found = await checks(machine(), rec.exec);
  assert.equal(found.git?.fix, "xcode-select --install");
  assert.equal(
    rec.calls.some((call) => call.file === "git"),
    false,
  );
});

test("doctor asks another git on the PATH at once", async () => {
  const home = machine();
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin", "git"), "", { mode: 0o755 });
  const rec = recorder();
  await doctor(home, [], rec.exec, { PATH: `${join(home, "bin")}:/usr/bin` });
  assert.deepEqual(rec.calls[0], { file: "git", args: ["--version"] });
});

test("doctor sees the git of macOS behind a link on the PATH", async () => {
  const home = machine();
  mkdirSync(join(home, "bin"));
  symlinkSync("/usr/bin/git", join(home, "bin", "git"));
  const rec = recorder(({ file }) => file === "/usr/bin/xcode-select");
  await doctor(home, [], rec.exec, { PATH: join(home, "bin") });
  assert.deepEqual(
    rec.calls.filter((call) => call.file === "git"),
    [],
  );
});

test("doctor finds an installed copy without its cli.js, or without a file its marker lists", async () => {
  const home = machine();
  installed(home, programVersion());
  const app = join(SUPPORT(home), "app");
  writeFileSync(join(app, ".corlecti-meter-install"), '{"files":["cli.js","store/index.js","package.json"]}');
  assert.equal(
    (await checks(home, recorder().exec)).program?.line,
    "the installed copy is not whole: store/index.js is missing",
  );
  writeFileSync(join(app, ".corlecti-meter-install"), '{"files":[]}');
  rmSync(join(app, "cli.js"));
  const found = await checks(home, recorder().exec);
  assert.equal(found.program?.line, "the installed copy is not whole: cli.js is missing");
  assert.equal(found.program?.fix, "meter install");
});

test("doctor finds the Node of the menu bar file gone", async () => {
  const home = machine();
  installed(home, programVersion());
  const values = {
    cli: "/x/cli.js",
    status: "/x/status.json",
    label: "com.corlecti.meter",
    staleAfterSeconds: 60,
    logPath: "/x/log",
    spool: "/x/last.json",
    lock: "/x/lock",
  };
  const template = readFileSync("swiftbar/corlecti-meter.1m.sh", "utf8");
  const plugin = join(PLUGINS(home), "corlecti-meter.1m.sh");
  writeFileSync(plugin, renderPlugin(template, { ...values, node: join(home, "gone", "node") }));
  const found = await checks(home, answering(PLUGINS(home)));
  assert.match(found["menu-bar"]?.line ?? "", /the Node it names is gone \(~\/gone\/node\)/);
  assert.equal(found["menu-bar"]?.fix, "meter install");
  writeFileSync(plugin, renderPlugin(template, { ...values, node: process.execPath }));
  assert.equal((await checks(home, answering(PLUGINS(home))))["menu-bar"]?.state, "ok");
});

test("doctor reads how the job's last run ended, and does not while it is running", async () => {
  const home = machine();
  installed(home, programVersion());
  const saying =
    (text: string): Exec =>
    async (file) => ({ stdout: file === "/bin/launchctl" ? text : "" });
  const print = (state: string, code: string): string =>
    `gui/501/com.corlecti.meter = {\n\tactive count = 0\n\tstate = ${state}\n\n\truns = 12\n\tlast exit code = ${code}\n}\n`;
  const job = async (state: string, code: string) => (await checks(home, saying(print(state, code)))).job;
  assert.match(
    (await job("not running", "1"))?.line ?? "",
    /its last run could not finish everything \(exit code 1\): a board or another computer was not reached/,
  );
  assert.match((await job("not running", "78: EX_CONFIG"))?.line ?? "", /\(exit code 78\)/);
  assert.equal((await job("not running", "0"))?.state, "ok");
  assert.equal((await job("not running", "(never exited)"))?.state, "ok");
  assert.equal((await job("running", "1"))?.state, "ok");
});

/** Every file of the store's folder with its bytes; the `-shm` file by name alone (SQLite keeps its reader marks there). */
const folder = (home: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(SUPPORT(home))
      .sort()
      .map((name) => [
        name,
        name.endsWith("-shm") ? "" : readFileSync(join(SUPPORT(home), name)).toString("base64"),
      ]),
  );

test("doctor on a closed store leaves no file beside it and no byte changed", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const before = folder(home);
  assert.deepEqual(Object.keys(before), ["meter.db"]);
  const result = await doctor(home, ["--all"], recorder().exec);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /last read 4 min ago/);
  assert.deepEqual(folder(home), before);
});

test("doctor on a store another run is writing reads what is only in its -wal, and changes neither file", async () => {
  const home = machine();
  const live = openStore(join(SUPPORT(home), "meter.db"));
  try {
    setMeta(live, "last_ingest_at", "2026-12-22T14:02:00.000Z");
    const before = folder(home);
    assert.deepEqual(Object.keys(before), ["meter.db", "meter.db-shm", "meter.db-wal"]);
    const result = await doctor(home, ["--all"], recorder().exec);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /last read 3 min ago/);
    assert.deepEqual(folder(home), before);
  } finally {
    live.close();
  }
});

test("doctor on a damaged store prints its checks, that one as a fix that names the file, and exits 1", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const path = join(SUPPORT(home), "meter.db");
  const bytes = readFileSync(path);
  bytes.fill(0xff, 100);
  writeFileSync(path, bytes);
  const result = await doctor(home, ["--all"], recorder().exec);
  assert.equal(result.code, 1);
  assert.match(result.out, /✓ Claude Code logs/);
  assert.match(
    result.out,
    /! Reading them {9}the history at ~\/Library\/Application Support\/corlecti-meter\/meter\.db is damaged/,
  );
  assert.ok(result.out.includes(`Fix: open -R '${path}'\n`), result.out);
  assert.doesNotMatch(result.out + result.err, /malformed|error:/);
  assert.deepEqual(readFileSync(path), bytes);
});

test("doctor on a store that another program holds says so", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const path = join(SUPPORT(home), "meter.db");
  const holder = new DatabaseSync(path);
  holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE meta SET value = value");
  try {
    const result = await doctor(home, [], recorder().exec);
    assert.equal(result.code, 1);
    assert.match(result.out, /! Reading them {9}the history at .*meter\.db is held by another program/);
    assert.ok(result.out.includes(`Fix: lsof '${path}'\n`), result.out);
  } finally {
    holder.close();
  }
});

test("doctor on a store that is locked after its first look prints its checks and says who holds it", async () => {
  const home = machine();
  store(home, "2026-12-22T14:01:00.000Z", "claude-opus-5-5");
  const path = join(SUPPORT(home), "meter.db");
  let holder: DatabaseSync | null = null;
  // the questions to other programs come after the look for the checks and before the one for the technical lines
  const exec: Exec = async () => {
    if (holder === null) {
      holder = new DatabaseSync(path);
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE meta SET value = value");
    }
    return { stdout: "" };
  };
  try {
    const result = await doctor(home, ["--json"], exec);
    assert.equal(result.code, 1);
    assert.equal(result.err, "");
    const report = JSON.parse(result.out);
    const reading = report.checks.find((check: Check) => check.id === "reading");
    assert.match(reading.line, /is held by another program/);
    assert.equal(report.schemaVersion, null);
  } finally {
    (holder as DatabaseSync | null)?.close();
  }
});

test("doctor goes on with a config that has a key it does not know, and that is one of its checks", async () => {
  const home = machine();
  installed(home, programVersion());
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  const path = join(home, ".config", "corlecti-meter", "config.json");
  writeFileSync(path, '{"limits":{"notfy":{}},"publish":{"boardId":"11111111-1111-4111-8111-111111111111"}}');
  const found = await checks(home, answering(PLUGINS(home)));
  assert.equal(found.settings?.state, "fix");
  assert.match(found.settings?.line ?? "", /^limits\.notfy: unknown key\. Did you mean notify\?/);
  assert.equal(found.settings?.fix, `open -e '${path}'`);
  assert.equal(found["leaves-this-mac"]?.line, "nothing: the figures stay here");
});

test("doctor after an update: the older copy stopped publishing at a setting this program knows", async () => {
  const home = machine();
  installed(home, "0.0.9");
  writeFileSync(
    join(SUPPORT(home), "status.json"),
    '{"schema":"corlecti-meter/status@1","unknownSettings":["config.notify: unknown key"]}',
  );
  const found = await checks(home, answering(PLUGINS(home)));
  assert.match(
    found.program?.line ?? "",
    /does not know a setting of config\.json, so it publishes nothing$/,
  );
  assert.equal(found.program?.fix, "meter install");
  assert.equal(found.settings, undefined);
});

test("doctor says that a switch of a session is on and its hook is not there", async () => {
  const home = machine();
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(
    join(home, ".config", "corlecti-meter", "config.json"),
    JSON.stringify({ notify: { sessionDone: true } }),
  );
  const found = (await checks(home, answering(PLUGINS(home)))).notifications;
  assert.match(found?.line ?? "", /the hook is not installed/);
  assert.equal(found?.fix, "meter hooks install");
});
