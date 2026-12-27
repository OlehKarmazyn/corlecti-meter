import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { mock, test } from "node:test";
import { openStore, storeHosts, upsertRequests } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { filesUnder, type Machine, machine, planWords, recorder, runMeter, writeConfig } from "./helpers.js";

const LAUNCHCTL = "/bin/launchctl";
const SUPPORT = (m: Machine) => join(m.home, "Library", "Application Support", "corlecti-meter");
const DB = (m: Machine) => join(SUPPORT(m), "meter.db");
const PLUGIN = (m: Machine) => join(SUPPORT(m), "..", "SwiftBar", "Plugins", "corlecti-meter.1m.sh");
const PLIST = (m: Machine) => join(m.home, "Library", "LaunchAgents", "com.corlecti.meter.plist");

const TWO_TARGETS = {
  publish: [
    { name: "default", boardId: "board-a", url: "https://map.example.test/api/mcp" },
    { name: "public", boardId: "board-b", url: "https://map.example.test/api/mcp" },
  ],
};

/** A machine with the service installed and a store beside it: the database, its two SQLite companions and a status file. */
async function installed(config: Record<string, unknown> = {}): Promise<Machine> {
  const m = machine();
  writeConfig(m, config);
  const result = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  openStore(DB(m)).close();
  writeFileSync(join(SUPPORT(m), "status.json"), '{\n  "schema": "corlecti-meter/status@1"\n}');
  return m;
}

const PAGE = '<!doctype html>\n<html lang="en">\n<head>\n<title>Corlecti Meter</title>';

/** One request of the remote `workstation` in the store, as an ingest of its copy leaves it. */
function requestOfRemote(m: Machine): void {
  const store = openStore(DB(m));
  upsertRequests(
    store,
    [
      {
        tsUtc: "2026-10-09T10:00:00.000Z",
        tool: "claude_code",
        sessionId: "s1",
        model: "claude-opus-5-5",
        messageId: "m1",
        requestKey: "r1",
      },
    ],
    "remote:workstation",
  );
  store.close();
}

const CONFIG = ".config/corlecti-meter/config.json";

test("uninstall --dry-run lists exactly the paths install created", async () => {
  const m = machine();
  writeConfig(m, TWO_TARGETS);
  const install = await runMeter(m, ["install", "--dry-run"]);
  await runMeter(m, ["install"], { exec: recorder().exec });
  const uninstall = await runMeter(m, ["uninstall", "--dry-run"]);
  assert.equal(uninstall.code, 0, uninstall.err);
  const created = planWords(install.out, "would create");
  assert.equal(created.length, 5);
  assert.deepEqual(planWords(uninstall.out, "would remove"), created);
});

test("uninstall removes them and calls deleteKey once per target with its account", async () => {
  const m = await installed(TWO_TARGETS);
  const rec = recorder();
  const result = await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(rec.calls, [
    { file: LAUNCHCTL, args: ["bootout", "gui/501/com.corlecti.meter"] },
    {
      file: "/usr/bin/security",
      args: ["delete-generic-password", "-s", "corlecti-meter", "-a", "tester"],
    },
    {
      file: "/usr/bin/security",
      args: ["delete-generic-password", "-s", "corlecti-meter", "-a", "public"],
    },
  ]);
  assert.equal(existsSync(join(SUPPORT(m), "app")), false);
  assert.equal(existsSync(join(m.home, "Library", "LaunchAgents", "com.corlecti.meter.plist")), false);
  assert.equal(existsSync(join(m.home, "Library", "Logs", "corlecti-meter")), false);
  assert.deepEqual(filesUnder(m.home), [
    CONFIG,
    "Library/Application Support/corlecti-meter/meter.db",
    "Library/Application Support/corlecti-meter/status.json",
  ]);
});

test("uninstall keeps meter.db without --delete-data", async () => {
  const m = await installed();
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(storeHosts(DB(m)), []);
  assert.ok(
    result.out.includes(`kept data: ${DB(m)} (add --delete-data to remove the history)\n`),
    result.out,
  );
});

test("uninstall names every file it leaves behind, and the dry run says the same", async () => {
  const m = await installed();
  mkdirSync(join(SUPPORT(m), "spool"), { recursive: true });
  writeFileSync(join(SUPPORT(m), "spool", "last.json"), "{}");
  writeFileSync(join(SUPPORT(m), "dashboard.html"), "<!doctype html>");
  const dry = await runMeter(m, ["uninstall", "--dry-run"], { exec: recorder().exec });
  const real = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(real.code, 0, real.err);
  const named = (out: string, verb: string): string[] =>
    out
      .split("\n")
      .filter((line) => line.startsWith(`${verb}: `) || line.startsWith(`${verb} data: `))
      .map((line) => line.replace(/^[a-z ]+: /, "").replace(/ \(add --delete-data.*/, ""))
      .sort();
  assert.deepEqual(
    named(real.out, "kept"),
    filesUnder(m.home)
      .map((file) => join(m.home, file))
      .sort(),
  );
  assert.deepEqual(named(dry.out, "would keep"), named(real.out, "kept"));
});

test("uninstall names the spool folder when nothing is in it", async () => {
  const m = await installed();
  mkdirSync(join(SUPPORT(m), "spool"), { recursive: true });
  const { out } = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.ok(out.includes(`kept: ${join(SUPPORT(m), "spool")}\n`), out);
});

test("uninstall --dry-run --delete-data lists meter.db as would-remove and removes nothing", async () => {
  const m = await installed();
  const before = filesUnder(m.home);
  const rec = recorder();
  const result = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(
    planWords(result.out, "would remove").filter((line) => line.startsWith("data: ")),
    [`data: ${DB(m)}`],
  );
  assert.deepEqual(filesUnder(m.home), before);
  assert.deepEqual(rec.calls, []);
});

test("uninstall --dry-run without --delete-data says the database stays", async () => {
  const m = await installed();
  const result = await runMeter(m, ["uninstall", "--dry-run"], { exec: recorder().exec });
  assert.ok(result.out.includes(`would keep data: ${DB(m)} (add --delete-data to remove the history)\n`));
  assert.equal(
    planWords(result.out, "would remove").some((line) => line.includes("meter.db")),
    false,
  );
});

test("uninstall --delete-data removes only the meter's own files, never config or a board (no fetch is made)", async () => {
  const m = await installed(TWO_TARGETS);
  writeFileSync(join(SUPPORT(m), "notes.txt"), "mine");
  const fetched = mock.method(globalThis, "fetch", async () => {
    throw new Error("uninstall must not touch the network");
  });
  try {
    const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
    assert.equal(result.code, 0, result.err);
    assert.equal(fetched.mock.callCount(), 0);
  } finally {
    fetched.mock.restore();
  }
  assert.deepEqual(filesUnder(m.home), [CONFIG, "Library/Application Support/corlecti-meter/notes.txt"]);
  assert.equal(
    JSON.parse(readFileSync(join(m.home, CONFIG), "utf8")).publish[1].boardId,
    "board-b",
    "the config is as it was",
  );
});

test("uninstall --delete-data keeps meter.db when a sync holds the lock, and exits 1", async () => {
  const m = await installed();
  await withLock(
    INSTANCE_LOCK,
    async () => {
      const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
      assert.equal(result.code, 1);
      assert.match(result.err, /kept .*meter\.db: another meter run is in progress/);
    },
    { dir: SUPPORT(m) },
  );
  assert.deepEqual(storeHosts(DB(m)), []);
});

test("uninstall --delete-data removes the pulled logs of a remote, status.json and the dashboard page; the dry run lists them", async () => {
  const m = await installed({ remotes: [{ label: "workstation", ssh: "workstation" }] });
  requestOfRemote(m);
  const copy = join(SUPPORT(m), "remotes", "workstation");
  mkdirSync(join(copy, "projects", "-app"), { recursive: true });
  writeFileSync(join(copy, "projects", "-app", "s1.jsonl"), "{}");
  writeFileSync(join(copy, "history.jsonl"), "{}");
  writeFileSync(join(SUPPORT(m), "dashboard.html"), PAGE);
  const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
  assert.deepEqual(
    planWords(dry.out, "would remove").filter((line) => line.startsWith("copy: ")),
    [
      `copy: ${join(SUPPORT(m), "status.json")}`,
      `copy: ${join(SUPPORT(m), "dashboard.html")}`,
      `copy: ${copy}`,
    ],
  );
  assert.equal(existsSync(join(copy, "history.jsonl")), true);
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(m.home), [CONFIG]);
  assert.equal(existsSync(join(SUPPORT(m), "remotes")), false);
});

test("uninstall --delete-data keeps a file of somebody else in a remote's copy and a page the meter did not write", async () => {
  const m = await installed({ remotes: [{ label: "workstation", ssh: "workstation" }] });
  requestOfRemote(m);
  const copy = join(SUPPORT(m), "remotes", "workstation");
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(copy, "history.jsonl"), "{}");
  writeFileSync(join(copy, "notes.txt"), "mine");
  writeFileSync(join(SUPPORT(m), "dashboard.html"), "<!doctype html><title>Notes on Corlecti Meter</title>");
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(SUPPORT(m)), ["dashboard.html", "remotes/workstation/notes.txt"]);
});

test("uninstall --delete-data keeps a remotes folder the store holds nothing of, and the dry run says the same", async () => {
  const m = await installed({ remotes: [{ label: "workstation", ssh: "workstation" }] });
  const mine = join(SUPPORT(m), "remotes", "workstation", "projects");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "thesis.txt"), "mine");
  const line = `keep copy: ${dirname(mine)}: the store holds nothing of it; delete it by hand if a pull made it\n`;
  const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
  assert.ok(dry.out.includes(`would ${line}`), dry.out);
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes(line.replace("keep", "kept")), result.out);
  assert.equal(readFileSync(join(mine, "thesis.txt"), "utf8"), "mine");
});

test("uninstall --delete-data keeps a remote's copy that is a symbolic link, and names it", async () => {
  const m = await installed({ remotes: [{ label: "workstation", ssh: "workstation" }] });
  requestOfRemote(m);
  const real = join(m.home, "elsewhere");
  mkdirSync(real);
  writeFileSync(join(real, "history.jsonl"), "{}");
  mkdirSync(join(SUPPORT(m), "remotes"));
  symlinkSync(real, join(SUPPORT(m), "remotes", "workstation"));
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^kept copy: .*workstation: a symbolic link; delete it by hand$/m);
  assert.equal(existsSync(join(real, "history.jsonl")), true);
});

test("uninstall --delete-data keeps a statusPath that names a file the meter did not write", async () => {
  const m = await installed();
  writeFileSync(join(SUPPORT(m), "status.json"), '{"tasks":["mine"]}');
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(SUPPORT(m)), ["status.json"]);
});

test("uninstall --delete-data on a database that is a symbolic link says that only the link went", async () => {
  const m = await installed();
  const real = join(m.home, "real.db");
  renameSync(DB(m), real);
  symlinkSync(real, DB(m));
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes(`removed only the symbolic link of data: ${DB(m)}\n`), result.out);
  assert.equal(existsSync(real), true);
});

test("uninstall --delete-data keeps a dbPath that is not a meter store, and exits 1; the dry run says so", async () => {
  const m = await installed();
  writeFileSync(DB(m), "my notes");
  const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
  assert.ok(dry.out.includes(`would keep data: ${DB(m)} (not a meter store)\n`), dry.out);
  assert.ok(!dry.out.includes("remove copy: "), dry.out);
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 1);
  assert.ok(result.err.includes(`kept data: ${DB(m)} (not a meter store)`), result.err);
  assert.equal(readFileSync(DB(m), "utf8"), "my notes");
  assert.equal(existsSync(join(SUPPORT(m), "status.json")), true);
});

const COPIES = (m: Machine) => join(SUPPORT(m), "backups");

/** Two copies, a copy that was cut off with its journal, and the note of a failure. */
function withCopies(m: Machine): string[] {
  mkdirSync(COPIES(m));
  const names = [
    "meter.db.failed",
    "meter.db.schema-9-2026-12-01T10-00-00Z",
    "meter.db.weekly-2026-12-08T10-00-00Z",
    "meter.db.weekly-2026-12-15T10-00-00Z.77.tmp",
    "meter.db.weekly-2026-12-15T10-00-00Z.77.tmp-journal",
  ];
  for (const name of names) writeFileSync(join(COPIES(m), name), "x");
  return names.map((name) => join(COPIES(m), name));
}

test("uninstall keeps the copies of the history and names each; the dry run says the same", async () => {
  const m = await installed();
  const copies = withCopies(m);
  const dry = await runMeter(m, ["uninstall", "--dry-run"], { exec: recorder().exec });
  const real = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  for (const path of copies) {
    assert.ok(dry.out.includes(`would keep: ${path}\n`), dry.out);
    assert.ok(real.out.includes(`kept: ${path}\n`), real.out);
    assert.equal(existsSync(path), true);
  }
});

test("uninstall --delete-data removes the copies and their folder, and an install after it starts anew", async () => {
  const m = await installed();
  const copies = withCopies(m);
  const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
  for (const path of copies) assert.ok(dry.out.includes(`would remove history copy: ${path}\n`), dry.out);
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  for (const path of copies) assert.ok(result.out.includes(`removed history copy: ${path}\n`), result.out);
  assert.equal(existsSync(COPIES(m)), false);
  assert.ok(result.out.indexOf("history copy: ") < result.out.indexOf("removed data: "), result.out);
  openStore(DB(m)).close();
  assert.deepEqual(storeHosts(DB(m)), []);
});

test("uninstall --delete-data keeps the folder of the copies while something else is in it", async () => {
  const m = await installed();
  withCopies(m);
  writeFileSync(join(COPIES(m), "photos.zip"), "mine");
  await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.deepEqual(readdirSync(COPIES(m)), ["photos.zip"]);
});

for (const [state, spoil] of [
  ["gone", (db: string) => rmSync(db)],
  ["empty", (db: string) => writeFileSync(db, "")],
] as const) {
  test(`uninstall --delete-data removes the copies also when the database is ${state}`, async () => {
    const m = await installed();
    withCopies(m);
    spoil(DB(m));
    const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
    assert.doesNotMatch(dry.out, /not a meter store/);
    const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
    assert.equal(result.code, 0, result.err);
    assert.equal(existsSync(COPIES(m)), false);
    assert.equal(existsSync(DB(m)), false);
  });
}

test("uninstall --delete-data keeps a damaged database with its copies, and says that it may be damaged", async () => {
  const m = await installed();
  const copies = withCopies(m);
  const bytes = readFileSync(DB(m));
  bytes.fill(0xff, 100);
  writeFileSync(DB(m), bytes);
  const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
  assert.ok(dry.out.includes(`would keep data: ${DB(m)} (damaged, or not a meter store)\n`), dry.out);
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.equal(result.code, 1);
  assert.ok(result.err.includes(`kept data: ${DB(m)} (damaged, or not a meter store)`), result.err);
  for (const path of copies) {
    assert.equal(existsSync(path), true);
    assert.ok(dry.out.includes(`would keep: ${path}\n`), dry.out);
    assert.ok(result.out.includes(`kept: ${path}\n`), result.out);
  }
});

test("uninstall --delete-data keeps a backups folder that is a link, and what is behind it", async () => {
  const m = await installed();
  const elsewhere = join(m.home, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "meter.db.weekly-2026-12-08T10-00-00Z"), "x");
  symlinkSync(elsewhere, COPIES(m));
  const dry = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: recorder().exec });
  const result = await runMeter(m, ["uninstall", "--delete-data"], { exec: recorder().exec });
  assert.deepEqual(readdirSync(elsewhere), ["meter.db.weekly-2026-12-08T10-00-00Z"]);
  assert.ok(dry.out.includes(`would keep: ${COPIES(m)}\n`), dry.out);
  assert.ok(result.out.includes(`kept: ${COPIES(m)}\n`), result.out);
  // the person has just deleted this history: the next install begins a new one
  openStore(DB(m)).close();
  assert.deepEqual(storeHosts(DB(m)), []);
});

test("uninstall names what putting a copy back leaves, and never removes it", async () => {
  const m = await installed();
  const left = [
    "meter.db.new",
    "meter.db.old-2026-12-24T12-00-00Z",
    "meter.db.old-2026-12-24T12-00-00Z-new",
    "meter.db.old-2026-12-24T12-00-00Z-shm",
    "meter.db.old-2026-12-24T12-00-00Z-wal",
  ];
  for (const name of left) writeFileSync(join(SUPPORT(m), name), "x");
  writeFileSync(join(SUPPORT(m), "meter.db.older"), "mine");
  for (const argv of [["--dry-run"], ["--dry-run", "--delete-data"], [], ["--delete-data"]]) {
    const result = await runMeter(m, ["uninstall", ...argv], { exec: recorder().exec });
    for (const name of left) {
      const said = `${argv.includes("--dry-run") ? "would keep" : "kept"}: ${join(SUPPORT(m), name)}\n`;
      assert.ok(result.out.includes(said), `${argv.join(" ")}\n${result.out}`);
      assert.equal(existsSync(join(SUPPORT(m), name)), true);
    }
    assert.doesNotMatch(result.out, /meter\.db\.older/);
  }
});

test("uninstall never removes a file it did not install", async () => {
  const m = await installed();
  const app = join(SUPPORT(m), "app");
  writeFileSync(join(app, "notes.txt"), "mine");
  mkdirSync(join(app, "mine"));
  writeFileSync(join(app, "mine", "keep.txt"), "mine too");
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(app), ["mine/keep.txt", "notes.txt"]);
  assert.ok(result.out.includes(`kept ${app}/notes.txt: meter did not install it\n`), result.out);
  assert.equal(existsSync(join(app, "cli.js")), false);
  assert.equal(existsSync(join(app, "lib")), false);
});

test("uninstall with nothing installed removes nothing, exits 0 and does not need the job to be loaded", async () => {
  const m = machine();
  writeConfig(m, {});
  const rec = recorder((call) => call.args[0] === "bootout");
  const result = await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(m.home), [CONFIG]);
  assert.deepEqual(readdirSync(m.home), [".config"]);
  assert.match(
    result.out,
    /^nothing is installed: no program, no background job, no menu bar file and no log of meter$/m,
  );
  assert.doesNotMatch(result.out, /not found|not there|kept data|removed (app|launchd|menu|logs)/);
});

test("a key that cannot be removed exits 1 and the rest is still removed", async () => {
  const m = await installed(TWO_TARGETS);
  // a target named like the user would read the item of target default: the secrets API refuses it
  writeConfig(m, {
    publish: [
      { name: "tester", boardId: "board-a", url: "https://map.example.test/api/mcp" },
      { name: "other", boardId: "board-b", url: "https://map.example.test/api/mcp" },
    ],
  });
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 1);
  assert.match(result.err, /the Keychain item of target tester: /);
  assert.equal(existsSync(join(SUPPORT(m), "app")), false);
  assert.match(result.out, /removed the Keychain item of target other/);
});

const security = (call: { file: string }) => call.file === "/usr/bin/security";

test("a Keychain item that security fails to delete is a warning naming the account and exit 1; the rest is still removed", async () => {
  const m = await installed(TWO_TARGETS);
  const rec = recorder((call) => security(call) && call.args.includes("public") && 1);
  const result = await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.equal(result.code, 1);
  assert.match(result.err, /uninstall: the Keychain item of target public: .*account "public"/);
  assert.ok(!result.out.includes("no Keychain item for target public"), result.out);
  assert.match(result.out, /removed the Keychain item of target default/);
  assert.equal(existsSync(join(SUPPORT(m), "app")), false);
  assert.equal(existsSync(join(m.home, "Library", "LaunchAgents", "com.corlecti.meter.plist")), false);
});

test("a Keychain item that is not there (security exit 44) is said so and is no failure", async () => {
  const m = await installed();
  const rec = recorder((call) => security(call) && 44);
  const result = await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /no Keychain item for target default/);
});

test("uninstall of an appDir that has no install marker keeps everything in it and says so", async () => {
  const m = machine();
  const app = join(SUPPORT(m), "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), "mine");
  writeFileSync(join(app, "cli.js"), "mine too");
  const rec = recorder();
  const dry = await runMeter(m, ["uninstall", "--dry-run"], { exec: rec.exec });
  assert.equal(dry.code, 0, dry.err);
  assert.ok(
    dry.out.includes(`would keep app copy: ${app} (no install marker: meter did not install it)\n`),
    dry.out,
  );
  const result = await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(
    result.out.includes(`kept app copy: ${app} (no install marker: meter did not install it)\n`),
    result.out,
  );
  assert.equal(readFileSync(join(app, "package.json"), "utf8"), "mine");
  assert.equal(readFileSync(join(app, "cli.js"), "utf8"), "mine too");
});

test("uninstall removes a planned name only when the install marker lists it, and removes the marker", async () => {
  const m = await installed();
  const app = join(SUPPORT(m), "app");
  // a file the build has now and the install did not write (somebody put one of that name there since)
  writeFileSync(join(app, ".corlecti-meter-install"), JSON.stringify({ files: ["cli.js", "package.json"] }));
  writeFileSync(join(app, "lib", "greeting.js"), "mine");
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(app), ["lib/greeting.js"]);
  assert.equal(readFileSync(join(app, "lib", "greeting.js"), "utf8"), "mine");
});

// The round trip: install, uninstall, install again. Finder writes a `.DS_Store` into a folder the owner opens; uninstall removes
// it when it is the last thing left, so the folder goes too and nothing is left to make the next install refuse.
test("uninstall, then install again: Finder's .DS_Store does not lock the folder", async () => {
  const m = await installed();
  const app = join(SUPPORT(m), "app");
  writeFileSync(join(app, ".DS_Store"), "finder");
  writeFileSync(join(app, "lib", ".DS_Store"), "finder");
  const gone = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(gone.code, 0, gone.err);
  assert.equal(existsSync(app), false, "the folder is gone");
  assert.ok(!gone.out.includes(`kept ${app}`), gone.out);
  const again = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(filesUnder(app), [
    ".corlecti-meter-install",
    "Corlecti Meter.app/Contents/MacOS/CocoaApplet",
    "Corlecti Meter.app/Contents/Resources/Base.lproj/MainMenu.nib",
    "Corlecti Meter.app/Contents/Resources/CocoaAppletAppDelegate.scpt",
    "Corlecti Meter.app/Contents/Resources/Scripts/main.scpt",
    "Corlecti Meter.app/Contents/Resources/applet.icns",
    "Corlecti Meter.app/Contents/Resources/open.sh",
    "cli.js",
    "lib/greeting.js",
    "package.json",
  ]);
});

test("uninstall keeps .DS_Store and the folder while a file of the owner's is left, and the next install refuses", async () => {
  const m = await installed();
  const app = join(SUPPORT(m), "app");
  writeFileSync(join(app, ".DS_Store"), "finder");
  writeFileSync(join(app, "my-notes.txt"), "mine");
  const gone = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(gone.code, 0, gone.err);
  assert.deepEqual(filesUnder(app), [".DS_Store", "my-notes.txt"]);
  const again = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(again.code, 2);
  assert.match(again.err, /is not empty and was not made by meter install/);
  assert.equal(readFileSync(join(app, "my-notes.txt"), "utf8"), "mine");
});

// The owner develops the plugin by linking the repository's file into SwiftBar's folder, and the repository is usually under
// ~/Documents. Install refuses such a link (it would write through it); uninstall never writes through anything: it takes the
// link itself away, leaves what it points at, says so, and still removes everything else.
/** An installed machine whose file at `path` is replaced by a link to a file of the owner's; `into` is where that file lives. */
async function linkedAfterInstall(
  path: (m: Machine) => string,
  into: string,
  { targetExists = true } = {},
): Promise<{ m: Machine; target: string }> {
  const m = await installed();
  const target = join(m.home, into, "repo", "swiftbar", "tracked-file");
  mkdirSync(dirname(target), { recursive: true });
  if (targetExists) writeFileSync(target, "tracked");
  rmSync(path(m));
  symlinkSync(target, path(m));
  return { m, target };
}

test("uninstall removes a plugin file that is a link into ~/Documents as a link, leaves the file it points at, and removes the rest", async () => {
  const { m, target } = await linkedAfterInstall(PLUGIN, "Documents");
  const rec = recorder();
  const result = await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(
    result.out.includes(`removed only the symbolic link of menu bar plugin: ${PLUGIN(m)}\n`),
    result.out,
  );
  assert.throws(() => lstatSync(PLUGIN(m)), /ENOENT/);
  assert.equal(readFileSync(target, "utf8"), "tracked");
  assert.equal(existsSync(PLIST(m)), false);
  assert.equal(existsSync(join(SUPPORT(m), "app")), false);
  assert.deepEqual(rec.calls[0], { file: LAUNCHCTL, args: ["bootout", "gui/501/com.corlecti.meter"] });
});

test("uninstall --dry-run with a plugin file that is a link into ~/Documents plans the removal and changes nothing", async () => {
  const { m, target } = await linkedAfterInstall(PLUGIN, "Documents");
  const before = filesUnder(m.home);
  const result = await runMeter(m, ["uninstall", "--dry-run"]);
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes(`would remove menu bar plugin: ${PLUGIN(m)}\n`), result.out);
  assert.equal(lstatSync(PLUGIN(m)).isSymbolicLink(), true);
  assert.equal(readFileSync(target, "utf8"), "tracked");
  assert.deepEqual(filesUnder(m.home), before);
});

test("uninstall removes a launchd plist that is a link into ~/Documents as a link too", async () => {
  const { m, target } = await linkedAfterInstall(PLIST, "Documents");
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(
    result.out.includes(`removed only the symbolic link of launchd plist: ${PLIST(m)}\n`),
    result.out,
  );
  assert.throws(() => lstatSync(PLIST(m)), /ENOENT/);
  assert.equal(readFileSync(target, "utf8"), "tracked");
});

test("a plugin file that is a link to nothing (its target is gone) is removed as the link it is", async () => {
  const { m } = await linkedAfterInstall(PLUGIN, "dev", { targetExists: false });
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes("removed only the symbolic link of menu bar plugin: "), result.out);
  assert.throws(() => lstatSync(PLUGIN(m)), /ENOENT/);
});

// What stays refused for both commands: a FOLDER that leads into ~/Documents (the plist or the plugin would be written or
// removed there), even though a link in place of the file itself is no longer a reason to refuse uninstall.
for (const [name, folder] of [
  ["LaunchAgents", (m: Machine) => join(m.home, "Library", "LaunchAgents")],
  [
    "the SwiftBar plugin folder",
    (m: Machine) => join(m.home, "Library", "Application Support", "SwiftBar", "Plugins"),
  ],
] as const) {
  test(`${name} that is a link into ~/Documents is refused by install and uninstall, nothing is touched`, async () => {
    const m = machine();
    const inDocuments = join(m.home, "Documents", "folder");
    mkdirSync(inDocuments, { recursive: true });
    mkdirSync(dirname(folder(m)), { recursive: true });
    symlinkSync(inDocuments, folder(m));
    const rec = recorder();
    for (const argv of [["install"], ["uninstall"]]) {
      const result = await runMeter(m, argv, { exec: rec.exec });
      assert.equal(result.code, 2, `${argv}: ${result.err}`);
      assert.match(result.err, /lies under ~\/Documents/);
    }
    assert.deepEqual(filesUnder(m.home), []);
    assert.deepEqual(rec.calls, []);
  });
}

test("uninstall --dry-run names only what is there, and says when nothing is installed", async () => {
  const m = machine();
  writeConfig(m, {});
  const none = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"]);
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /^nothing is installed: /m);
  assert.match(none.out, /^would remove the Keychain item of target default, if there is one$/m);
  assert.deepEqual(planWords(none.out, "would remove"), []);

  const some = await installed();
  rmSync(PLIST(some));
  const dry = await runMeter(some, ["uninstall", "--dry-run"]);
  assert.doesNotMatch(dry.out, /nothing is installed|launchd plist/);
  assert.match(dry.out, /^would remove menu bar plugin: /m);
});

/** The settings of Claude Code and the copy meter made of them, beside a config that remembers the line meter replaced. */
async function withBackup(settings: string): Promise<{ m: Machine; path: string; backup: string }> {
  const m = await installed({
    limits: { statusLine: { previous: { type: "command", command: "echo mine" } } },
  });
  const path = join(m.home, ".claude", "settings.json");
  mkdirSync(join(m.home, ".claude"));
  writeFileSync(path, settings);
  writeFileSync(`${path}.meter-backup`, '{"model":"opus"}');
  return { m, path, backup: `${path}.meter-backup` };
}

for (const [name, settings] of [
  ["the person has another line", '{"statusLine":{"type":"command","command":"echo other"}}'],
  ["the person took the line away", "{}"],
  ["settings.json is not valid JSON", "{"],
  ["settings.json is a link", null],
] as const) {
  test(`uninstall names the copy of settings.json it leaves when ${name}, and the dry run says the same`, async () => {
    const { m, path, backup } = await withBackup(settings ?? "{}");
    if (settings === null) {
      const app = join(SUPPORT(m), "app");
      const command = `'/opt/node-22/bin/node' '${app}/statusline.js' --db '${DB(m)}' --chain 'echo mine'`;
      writeFileSync(
        join(m.home, "shared.json"),
        JSON.stringify({ statusLine: { type: "command", command } }),
      );
      rmSync(path);
      symlinkSync(join(m.home, "shared.json"), path);
    }
    const dry = await runMeter(m, ["uninstall", "--dry-run"]);
    assert.ok(dry.out.includes(`would keep: ${backup}\n`), dry.out);
    const real = await runMeter(m, ["uninstall"], { exec: recorder().exec });
    assert.ok(real.out.includes(`kept: ${backup}\n`), real.out);
    assert.equal(readFileSync(backup, "utf8"), '{"model":"opus"}');
  });
}

test("uninstall that only stops a job whose files are gone says so, not that nothing is installed", async () => {
  const m = machine();
  writeConfig(m, {});
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^stopped the background job: gui\/501\/com\.corlecti\.meter$/m);
  assert.doesNotMatch(result.out, /nothing is installed/);
});

test("uninstall names a config.json.bak that is a link to nowhere, and the dry run says the same", async () => {
  const m = await installed();
  const backup = join(m.home, `${CONFIG}.bak`);
  symlinkSync(join(m.home, "gone.json"), backup);
  const dry = await runMeter(m, ["uninstall", "--dry-run"]);
  assert.ok(dry.out.includes(`would keep: ${backup}\n`), dry.out);
  const real = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.ok(real.out.includes(`kept: ${backup}\n`), real.out);
});

test("uninstall removes the files of another version that install left, by its marker, and none outside the folder", async () => {
  const m = await installed();
  const app = join(SUPPORT(m), "app");
  const marker = join(app, readdirSync(app).find((name) => name.startsWith(".")) ?? "");
  const { files } = JSON.parse(readFileSync(marker, "utf8"));
  writeFileSync(join(app, "gone-in-this-version.js"), "");
  writeFileSync(join(SUPPORT(m), "mine.txt"), "mine");
  writeFileSync(marker, JSON.stringify({ files: [...files, "gone-in-this-version.js", "../mine.txt"] }));
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.equal(existsSync(app), false);
  assert.equal(existsSync(join(SUPPORT(m), "mine.txt")), true);
});
