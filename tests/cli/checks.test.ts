import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Check,
  type CheckId,
  checksOf,
  checkText,
  type Facts,
  verdictText,
} from "../../src/cli/checks.js";
import { offPath } from "../../src/cli/facts.js";
import type { PublishTarget } from "../../src/config/index.js";

// Every check in each of its states, from literal facts. The base is a Mac where everything works.

const HEALTHY: Facts = {
  now: "2026-12-22T14:05:00.000Z",
  home: "/Users/you",
  logs: {
    dir: "/Users/you/.claude",
    enabled: true,
    chats: 3214,
    newestAt: "2026-12-22T14:03:00.000Z",
    closed: [],
    elsewhere: null,
  },
  config: { path: "/Users/you/.config/corlecti-meter/config.json", there: true },
  reads: {
    at: "2026-12-22T14:01:00.000Z",
    unread: 0,
    notUnderstood: null,
    running: false,
    trouble: null,
    why: null,
  },
  copies: {
    folder: "/Users/you/backups",
    closed: null,
    stored: { hostId: "a", requests: 484_000, snapshots: 900 },
    own: {
      count: 2,
      bytes: 1_634_000_000,
      newestAt: "2026-12-19T14:00:00.000Z",
      weeklyAt: "2026-12-19T14:00:00.000Z",
    },
    foreign: null,
    best: null,
    broken: [],
    newer: false,
    poorer: null,
    failure: null,
    emptied: true,
  },
  dbPath: "/Users/you/meter.db",
  intervalSeconds: 3600,
  program: { version: "0.1.0", installed: "0.1.0", missing: null },
  offPath: null,
  git: true,
  job: { file: true, loaded: true, nodeGone: null, exitCode: null },
  swiftbar: {
    installed: true,
    running: true,
    folder: "/Users/you/Plugins",
    ours: "/Users/you/Plugins",
    same: true,
    file: true,
    nodeGone: null,
    blocked: false,
  },
  statusLine: "installed",
  limits: { enabled: true, newestAt: "2026-12-22T14:01:00.000Z", sentTo: [] },
  notices: { on: { show: true, look: true }, problem: null, hooks: null },
  keepChats: {
    path: "/Users/you/.claude/settings.json",
    days: 30,
    set: false,
    managed: false,
    readable: true,
    refusal: null,
  },
  unpriced: [],
  recost: false,
  priceTable: "2026-12-21",
  targets: [],
  oauthUsage: false,
  settings: { path: "/Users/you/.config/corlecti-meter/config.json", unknown: [] },
};

function check(id: CheckId, change: Partial<Facts> = {}): Pick<Check, "state" | "line" | "fix"> {
  const found = checksOf({ ...HEALTHY, ...change }).find((item) => item.id === id);
  assert.ok(found);
  return { state: found.state, line: found.line, fix: found.fix };
}

const target = (change: Partial<PublishTarget>): PublishTarget => ({
  name: "default",
  boardId: null,
  url: "https://map.example.test/api/mcp",
  projects: "all",
  hostLabel: null,
  byHour: true,
  tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
  kind: "corlecti-map",
  dir: null,
  enabled: true,
  ...change,
});

test("a Mac where everything works: twelve checks, all ok, nothing to fix", () => {
  const checks = checksOf(HEALTHY);
  assert.deepEqual(
    checks.map((item) => [item.id, item.state]),
    [
      ["logs", "ok"],
      ["reading", "ok"],
      ["history-copy", "ok"],
      ["program", "ok"],
      ["git", "ok"],
      ["job", "ok"],
      ["menu-bar", "ok"],
      ["status-line", "ok"],
      ["plan-limits", "ok"],
      ["notifications", "ok"],
      ["chats-kept", "ok"],
      ["prices", "ok"],
      ["leaves-this-mac", "ok"],
    ],
  );
  assert.equal(verdictText(checks), "Nothing to fix.");
});

test("the text: a mark, the label, the line, and the command under a fix", () => {
  const checks = checksOf({ ...HEALTHY, program: { version: "0.2.0", installed: "0.1.0", missing: null } });
  const text = checkText(checks);
  assert.ok(text.includes("  ✓ Claude Code logs     3,214 chats, the newest used 2 min ago\n"), text);
  assert.ok(
    text.includes(
      "  ! Program              the installed copy is 0.1.0, this program is 0.2.0\n                         Fix: meter install\n",
    ),
    text,
  );
  assert.equal(verdictText(checks), "1 thing to fix.");
});

test("a fix always carries its command, and nothing else does", () => {
  const broken = checksOf({
    ...HEALTHY,
    logs: { ...HEALTHY.logs, chats: 0, newestAt: null },
    program: { version: "0.1.0", installed: null, missing: null },
    unpriced: ["claude-new"],
  });
  for (const item of [...checksOf(HEALTHY), ...broken]) {
    assert.equal(item.fix !== null, item.state === "fix", item.id);
  }
});

test("logs: found, none, switched off", () => {
  assert.deepEqual(check("logs"), {
    state: "ok",
    line: "3,214 chats, the newest used 2 min ago",
    fix: null,
  });
  assert.deepEqual(check("logs", { logs: { ...HEALTHY.logs, chats: 0, newestAt: null } }), {
    state: "fix",
    line: "none at ~/.claude yet: ask Claude Code something, and Meter finds it at its next read",
    fix: "claude",
  });
  assert.equal(check("logs", { logs: { ...HEALTHY.logs, enabled: false } }).state, "info");
});

test("reading: fresh is ok; three intervals late is a fix", () => {
  assert.deepEqual(check("reading"), { state: "ok", line: "last read 4 min ago", fix: null });
  const mended = { at: "2026-12-20T14:00:00.000Z", rows: 3 };
  assert.equal(
    check("reading", { reads: { ...HEALTHY.reads, at: "2026-12-20T14:05:00.000Z", mended } }).fix,
    "meter sync",
  );
  assert.deepEqual(check("reading", { reads: { ...HEALTHY.reads, at: "2026-12-20T14:05:00.000Z" } }), {
    state: "fix",
    line: "last read 2 days ago, expected every hour",
    fix: "meter sync",
  });
});

test("reading: late without a background job is no fault, the person left it out", () => {
  const late = { ...HEALTHY.reads, at: "2026-12-20T14:05:00.000Z" };
  assert.deepEqual(
    check("reading", { reads: late, job: { file: false, loaded: false, nodeGone: null, exitCode: null } }),
    {
      state: "info",
      line: "last read 2 days ago; meter sync reads again",
      fix: null,
    },
  );
});

test("reading: never read is a fix once installed, and a plain fact before", () => {
  const never = { ...HEALTHY.reads, at: null };
  assert.deepEqual(check("reading", { reads: never }), {
    state: "fix",
    line: "not read yet",
    fix: "meter sync",
  });
  assert.equal(
    check("reading", { reads: never, program: { version: "0.1.0", installed: null, missing: null } }).state,
    "info",
  );
  assert.equal(
    check("reading", { reads: { ...never, running: true } }).line,
    "the first read has started, give it a minute",
  );
});

test("reading: files that could not be opened, and a history of another version", () => {
  assert.deepEqual(check("reading", { reads: { ...HEALTHY.reads, unread: 2 } }), {
    state: "fix",
    line: "2 files or folders could not be opened, so the totals may be low",
    fix: "meter sync",
  });
  const older = { ...HEALTHY.reads, trouble: "older" as const };
  assert.equal(check("reading", { reads: older }).fix, "meter sync");
  // an older copy could not open the history once this program has brought it up to date
  assert.equal(
    check("reading", { reads: older, program: { version: "0.2.0", installed: "0.1.0", missing: null } }).fix,
    "meter install",
  );
  assert.equal(
    check("reading", { reads: { ...HEALTHY.reads, trouble: "newer" } }).fix,
    "npm i -g corlecti-meter@latest",
  );
});

test("reading: records of a changed log format are said for seven days after the last read that met them", () => {
  const met = (at: string) => ({
    ...HEALTHY.reads,
    notUnderstood: { at, records: 1250, version: "2.3.0" },
  });
  assert.deepEqual(check("reading", { reads: met("2026-12-22T12:05:00.000Z") }), {
    state: "fix",
    line: "Claude Code 2.3.0 logs only partly read: totals may be low, update Meter (1,250 records, read 2 hours ago). If this is the newest version, the one that knows the new log format is on its way",
    fix: "npm i -g corlecti-meter@latest",
  });
  assert.equal(check("reading", { reads: met("2026-12-15T14:06:00.000Z") }).state, "fix");
  assert.equal(check("reading", { reads: met("2026-12-15T14:04:00.000Z") }).state, "ok");
});

test("reading: one record of a version that is not known", () => {
  const notUnderstood = { at: "2026-12-22T14:05:00.000Z", records: 1, version: null };
  assert.match(
    check("reading", { reads: { ...HEALTHY.reads, notUnderstood } }).line,
    /^Claude Code logs only partly read: totals may be low, update Meter \(1 record, read just now\)\./,
  );
});

test("reading: a file at dbPath that is no history, a damaged one, one that is held", () => {
  const at = (trouble: "not a store" | "damaged" | "locked") =>
    check("reading", { reads: { ...HEALTHY.reads, trouble } });
  assert.deepEqual(at("not a store"), {
    state: "fix",
    line: "the file at ~/meter.db is not a history of Meter: move it away, or set another dbPath in the config",
    fix: "open -R '/Users/you/meter.db'",
  });
  assert.equal(at("damaged").fix, "open -R '/Users/you/meter.db'");
  assert.equal(at("locked").fix, "lsof '/Users/you/meter.db'");
});

const WITH_BEST: Facts["copies"] = {
  ...HEALTHY.copies,
  best: {
    path: "/Users/you/backups/meter.db.weekly-2026-12-19T14-00-00Z",
    at: "2026-12-19T14:00:00.000Z",
    hostId: "a",
    requests: 470_000,
    snapshots: 900,
  },
};

test("reading: a history that is gone: the command that puts a copy back is the same, whatever is there", () => {
  const gone = { ...HEALTHY.reads, at: null, trouble: "gone" as const };
  const copies = { ...WITH_BEST, stored: null };
  assert.deepEqual(check("reading", { reads: gone, copies }), {
    state: "fix",
    line: "the history is gone: ~/meter.db is empty. This puts back the copy made 3 days ago, with 470,000 requests. The copy does not hold what was recorded after 2026-12-19 14:00 UTC: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back",
    fix: "meter restore",
  });
  assert.deepEqual(check("reading", { reads: gone, copies: { ...copies, emptied: false } }), {
    state: "fix",
    line: "the history is gone: ~/meter.db is missing. This puts back the copy made 3 days ago, with 470,000 requests. The copy does not hold what was recorded after 2026-12-19 14:00 UTC: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back",
    fix: "meter restore",
  });
  assert.deepEqual(check("reading", { reads: gone, copies: { ...copies, best: null } }), {
    state: "fix",
    line: "the history is gone: ~/meter.db is empty. None of its copies could be opened",
    fix: "open -R '/Users/you/backups'",
  });
});

test("reading: no command that moves files is given while a run holds the lock", () => {
  for (const trouble of ["gone", "damaged"] as const) {
    const found = check("reading", {
      reads: { ...HEALTHY.reads, trouble, running: true },
      copies: WITH_BEST,
    });
    assert.equal(found.state, "info");
    assert.equal(found.fix, null);
    assert.match(found.line, /\. A read is running: look again when it has ended$/);
  }
});

test("reading: a damaged history offers its copy, and says the words of before when there is none", () => {
  const reads = { ...HEALTHY.reads, trouble: "damaged" as const };
  assert.deepEqual(check("reading", { reads, copies: WITH_BEST }), {
    state: "fix",
    line: "the history at ~/meter.db is damaged. This moves it aside and puts back the copy made 3 days ago, with 470,000 requests. What the copy does not hold goes aside with it (at least 14,000 requests), all that was recorded after 2026-12-19 14:00 UTC included: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back",
    fix: "meter restore",
  });
  assert.deepEqual(check("reading", { reads, copies: { ...HEALTHY.copies, best: null } }), {
    state: "fix",
    line: "the history at ~/meter.db is damaged: put a backup in its place, or move it away and the next read starts a new one",
    fix: "open -R '/Users/you/meter.db'",
  });
});

test("reading: a history out of reach: the reason, no copy offered, and it is shown in Finder", () => {
  const why = "this user may not open /Users/you/meter.db, which may be whole. It belongs to root";
  const reads = { ...HEALTHY.reads, trouble: "out of reach" as const, why };
  assert.deepEqual(check("reading", { reads }), {
    state: "fix",
    line: why,
    fix: "open -R '/Users/you/meter.db'",
  });
});

test("history-copy: made, before the first, and a history that cannot be read", () => {
  const none = { count: 0, bytes: 0, newestAt: null, weeklyAt: null };
  assert.deepEqual(check("history-copy"), {
    state: "ok",
    line: "made 3 days ago, 2 copies, 1.6 GB",
    fix: null,
  });
  assert.deepEqual(check("history-copy", { copies: { ...HEALTHY.copies, own: none, best: null } }), {
    state: "info",
    line: "made by the next read",
    fix: null,
  });
  assert.deepEqual(
    check("history-copy", { copies: { ...HEALTHY.copies, own: none, best: null, stored: null } }),
    { state: "info", line: "made by the next read", fix: null },
  );
  assert.deepEqual(
    check("history-copy", {
      reads: { ...HEALTHY.reads, trouble: "gone" },
      copies: { ...HEALTHY.copies, stored: null },
    }),
    { state: "info", line: "not compared: the history itself cannot be read", fix: null },
  );
});

test("history-copy: the last one failed, with its reason and the age of the last good one", () => {
  const failure = "needs 1.7 GB free, 0.9 GB is";
  assert.deepEqual(check("history-copy", { copies: { ...HEALTHY.copies, failure } }), {
    state: "fix",
    line: "could not be made: needs 1.7 GB free, 0.9 GB is; the last good copy is 3 days old",
    fix: "meter sync",
  });
  const own = { count: 0, bytes: 0, newestAt: null, weeklyAt: null };
  assert.equal(
    check("history-copy", { copies: { ...HEALTHY.copies, failure, own } }).line,
    "could not be made: needs 1.7 GB free, 0.9 GB is; there is none",
  );
});

test("history-copy: a newest weekly one over 14 days old is a fix only while the logs are read", () => {
  const at = "2026-12-07T14:00:00.000Z";
  const copies = { ...HEALTHY.copies, own: { count: 1, bytes: 817_000_000, newestAt: at, weeklyAt: at } };
  assert.deepEqual(check("history-copy", { copies }), {
    state: "fix",
    line: "the newest is 15 days old, although the logs were read 4 min ago",
    fix: "meter sync",
  });
  const reads = { ...HEALTHY.reads, at: "2026-12-14T14:00:00.000Z" };
  assert.equal(check("history-copy", { copies, reads }).state, "ok");
});

test("history-copy: a copy that holds more than the history: both numbers and the command, none while a run is on", () => {
  const copies = { ...WITH_BEST, stored: { hostId: "a", requests: 1_200, snapshots: 7 } };
  assert.deepEqual(check("history-copy", { copies }), {
    state: "fix",
    line: "the copy made 3 days ago holds 470,000 requests and 900 limit readings, the history 1,200 and 7. This puts the copy back and moves the history aside. What the copy does not hold goes aside with it, all that was recorded after 2026-12-19 14:00 UTC included: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back",
    fix: "meter restore",
  });
  assert.deepEqual(check("history-copy", { copies, reads: { ...HEALTHY.reads, running: true } }), {
    state: "info",
    line: "the copy made 3 days ago holds 470,000 requests and 900 limit readings, the history 1,200 and 7. A read is running: look again when it has ended",
    fix: null,
  });
});

test("damaged copies are named: beside the one that is offered, and when none is left", () => {
  const broken = ["meter.db.weekly-2026-12-21T14-00-00Z"];
  const reads = { ...HEALTHY.reads, trouble: "gone" as const };
  assert.equal(
    check("reading", { reads, copies: { ...WITH_BEST, stored: null, broken } }).line,
    "the history is gone: ~/meter.db is empty. This puts back the copy made 3 days ago, with 470,000 requests. The copy does not hold what was recorded after 2026-12-19 14:00 UTC: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back. meter.db.weekly-2026-12-21T14-00-00Z is damaged and left out",
  );
  assert.deepEqual(check("reading", { reads, copies: { ...HEALTHY.copies, stored: null, broken } }), {
    state: "fix",
    line: "the history is gone: ~/meter.db is empty. None of its copies is whole. meter.db.weekly-2026-12-21T14-00-00Z is damaged and left out",
    fix: "open -R '/Users/you/backups'",
  });
  assert.deepEqual(check("history-copy", { copies: { ...HEALTHY.copies, broken } }), {
    state: "fix",
    line: "a copy holds more than the history, but it cannot be put back. meter.db.weekly-2026-12-21T14-00-00Z is damaged and left out",
    fix: "open -R '/Users/you/backups'",
  });
});

test("history-copy: more requests and fewer limit readings: the line says what goes aside", () => {
  const copies = { ...WITH_BEST, stored: { hostId: "a", requests: 1_200, snapshots: 1_900 } };
  assert.deepEqual(check("history-copy", { copies }), {
    state: "fix",
    line: "the copy made 3 days ago holds 470,000 requests and 900 limit readings, the history 1,200 and 1,900. This puts the copy back and moves the history aside. What the copy does not hold goes aside with it (at least 1,000 limit readings), all that was recorded after 2026-12-19 14:00 UTC included: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back",
    fix: "meter restore",
  });
});

test("history-copy: a copy with more limit readings and fewer requests: all four numbers, no command, and how the line ends", () => {
  const poorer = {
    path: "/Users/you/backups/meter.db.weekly-2026-12-19T14-00-00Z",
    at: "2026-12-19T14:00:00.000Z",
    requests: 6,
    snapshots: 901,
  };
  assert.deepEqual(check("history-copy", { copies: { ...HEALTHY.copies, poorer } }), {
    state: "info",
    line: "the copy made 3 days ago holds 6 requests and 901 limit readings, the history 484,000 and 900. Putting it back would lose requests, so it is not offered. Delete meter.db.weekly-2026-12-19T14-00-00Z from ~/backups to end this line",
    fix: null,
  });
});

test("history-copy: a copy of another history that holds fewer is told and asks for nothing", () => {
  const foreign = { at: "2026-12-01T10:00:00.000Z", requests: 90 };
  assert.deepEqual(check("history-copy", { copies: { ...HEALTHY.copies, foreign } }), {
    state: "info",
    line: "made 3 days ago, 2 copies, 1.6 GB. One of another history is there too, of 2026-12-01 with 90 requests: Meter never removes it",
    fix: null,
  });
});

test("history-copy: a folder that is a link, or closed to this user, is shown in Finder", () => {
  assert.deepEqual(check("history-copy", { copies: { ...HEALTHY.copies, closed: "link" } }), {
    state: "fix",
    line: "~/backups is a symbolic link, and Meter makes no copy through one: put a folder in its place",
    fix: "open -R '/Users/you/backups'",
  });
  assert.equal(
    check("history-copy", { copies: { ...HEALTHY.copies, closed: "unreadable" } }).fix,
    "open -R '/Users/you/backups'",
  );
});

test("program: the same version, another one, none", () => {
  assert.deepEqual(check("program"), { state: "ok", line: "0.1.0", fix: null });
  assert.equal(
    check("program", { program: { version: "0.2.0", installed: "0.1.0", missing: null } }).fix,
    "meter install",
  );
  assert.deepEqual(check("program", { program: { version: "0.1.0", installed: null, missing: null } }), {
    state: "fix",
    line: "not set up yet",
    fix: "meter setup",
  });
});

test("job: loaded, installed but not loaded, left out, not asked", () => {
  assert.deepEqual(check("job"), {
    state: "ok",
    line: "running: new logs every hour, plan limits every 5 minutes",
    fix: null,
  });
  assert.deepEqual(check("job", { job: { file: true, loaded: false, nodeGone: null, exitCode: null } }), {
    state: "fix",
    line: "installed, but macOS is not running it",
    fix: "meter install",
  });
  assert.equal(
    check("job", { job: { file: false, loaded: false, nodeGone: null, exitCode: null } }).state,
    "info",
  );
  assert.equal(
    check("job", { job: { file: true, loaded: null, nodeGone: null, exitCode: null } }).state,
    "info",
  );
});

test("job: the Node it names is gone (a Homebrew upgrade), loaded or not", () => {
  assert.deepEqual(
    check("job", {
      job: {
        file: true,
        loaded: true,
        nodeGone: "/opt/homebrew/Cellar/node/22.1.0/bin/node",
        exitCode: null,
      },
    }),
    {
      state: "fix",
      line: "cannot start: the Node it runs is gone (/opt/homebrew/Cellar/node/22.1.0/bin/node)",
      fix: "meter install",
    },
  );
});

test("program: a file of the installed copy is gone, whatever its version", () => {
  assert.deepEqual(
    check("program", { program: { version: "0.1.0", installed: "0.1.0", missing: "cli.js" } }),
    {
      state: "fix",
      line: "the installed copy is not whole: cli.js is missing",
      fix: "meter install",
    },
  );
});

test("job: the last run ended with an error", () => {
  assert.deepEqual(check("job", { job: { file: true, loaded: true, nodeGone: null, exitCode: 2 } }), {
    state: "fix",
    line: "its last run could not finish everything (exit code 2): a board or another computer was not reached, or something failed. The log says which: ~/Library/Logs/corlecti-meter/sync.err.log. This runs the same now",
    fix: "meter sync",
  });
});

test("menu bar: the Node its clicks run is gone", () => {
  const swiftbar = { ...HEALTHY.swiftbar, nodeGone: "/Users/you/.nvm/versions/node/v22.1.0/bin/node" };
  assert.deepEqual(check("menu-bar", { swiftbar }), {
    state: "fix",
    line: "its menu cannot run anything: the Node it names is gone (~/.nvm/versions/node/v22.1.0/bin/node)",
    fix: "meter install",
  });
});

test("status line: nobody is sent to meter setup while it is asking", () => {
  assert.equal(
    check("status-line", { statusLine: "not installed" }).line,
    "not connected; meter setup can connect it, for the plan limits",
  );
  assert.equal(check("status-line", { statusLine: "not installed", asking: true }).line, "not connected");
});

test("git: found, not found, not asked", () => {
  assert.equal(check("git").state, "ok");
  assert.deepEqual(check("git", { git: false }), {
    state: "fix",
    line: "not found, so every folder counts as a project of its own. Meter tries again at every read",
    fix: "xcode-select --install",
  });
  assert.equal(check("git", { git: null }).state, "info");
});

test("command: silent when the terminal finds meter; else the line that adds its folder", () => {
  assert.equal(
    checksOf(HEALTHY).some(({ id }) => id === "command"),
    false,
  );
  assert.deepEqual(check("command", { offPath: "/Users/you/.local/bin" }), {
    state: "fix",
    line: "the terminal does not know the word meter yet: it is in ~/.local/bin. Run this, then open a new terminal window",
    fix: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile`,
  });
});

test("the folder of the typed command is off the PATH only when the PATH lacks it", () => {
  assert.equal(offPath("/Users/you/.local/bin/meter", "/usr/bin:/bin"), "/Users/you/.local/bin");
  assert.equal(offPath("/Users/you/.local/bin/corlecti-meter", undefined), "/Users/you/.local/bin");
  assert.equal(offPath("/Users/you/.local/bin/meter", "/usr/bin:/Users/you/.local/bin"), null);
  assert.equal(offPath("/Users/you/repo/dist/cli.js", "/usr/bin"), null);
  assert.equal(offPath(undefined, "/usr/bin"), null);
});

test("menu bar: shown; no SwiftBar; no folder chosen; another folder; left out", () => {
  const swiftbar = HEALTHY.swiftbar;
  assert.deepEqual(check("menu-bar"), { state: "ok", line: "SwiftBar shows Meter", fix: null });
  assert.equal(
    check("menu-bar", { swiftbar: { ...swiftbar, installed: false } }).fix,
    "open https://github.com/swiftbar/SwiftBar/releases/latest",
  );
  assert.deepEqual(check("menu-bar", { swiftbar: { ...swiftbar, folder: null, same: false } }), {
    state: "fix",
    line: "SwiftBar has no plugin folder yet. This gives it ~/Plugins, so it need not ask",
    fix: "killall SwiftBar; defaults write com.ameba.SwiftBar PluginDirectory '/Users/you/Plugins' && open -a SwiftBar",
  });
  assert.deepEqual(check("menu-bar", { swiftbar: { ...swiftbar, folder: "/Users/you/Bar", same: false } }), {
    state: "fix",
    line: "SwiftBar reads ~/Bar, the file of Meter is in ~/Plugins",
    fix: "meter setup",
  });
  assert.equal(check("menu-bar", { swiftbar: { ...swiftbar, file: false } }).state, "info");
  assert.equal(check("menu-bar", { swiftbar: { ...swiftbar, installed: false, file: false } }).state, "info");
});

test("menu bar: SwiftBar that has the file and is not running is to be started; a dry run does not ask", () => {
  const swiftbar = HEALTHY.swiftbar;
  assert.deepEqual(check("menu-bar", { swiftbar: { ...swiftbar, running: false } }), {
    state: "fix",
    line: "SwiftBar has the file of Meter, and is not running",
    fix: "open -a SwiftBar",
  });
  assert.equal(check("menu-bar", { swiftbar: { ...swiftbar, running: undefined } }).state, "ok");
});

test("logs: a folder whose chats are gone is no green line", () => {
  const { state, line } = check("logs", { logs: { ...HEALTHY.logs, chats: 0 } });
  assert.equal(state, "fix");
  assert.match(line, /^no chats in /);
});

test("status line: connected, none, another one, a Node that is gone", () => {
  assert.deepEqual(check("status-line"), { state: "ok", line: "connected", fix: null });
  assert.equal(check("status-line", { statusLine: "not installed" }).state, "info");
  assert.equal(check("status-line", { statusLine: "another command" }).state, "info");
  assert.deepEqual(
    check("status-line", { statusLine: "node /old/node is gone: run meter statusline install" }),
    {
      state: "fix",
      line: "the Node it runs is gone (/old/node)",
      fix: "meter statusline install",
    },
  );
  assert.equal(check("status-line", { statusLine: "/x/statusline.js is gone" }).fix, "meter install");
});

test("plan limits: fresh; old, which no command mends; none; switched off", () => {
  assert.deepEqual(check("plan-limits"), { state: "ok", line: "read 4 min ago", fix: null });
  const old = { enabled: true, newestAt: "2026-12-19T14:05:00.000Z", sentTo: [] };
  assert.deepEqual(check("plan-limits", { limits: old }), {
    state: "info",
    line: "read 3 days ago: a new reading comes with the next answer in Claude Code, on a Pro, Max or Ultra plan",
    fix: null,
  });
  assert.deepEqual(check("plan-limits", { limits: old, statusLine: "not installed" }), {
    state: "info",
    line: "read 3 days ago; new readings come through the status line",
    fix: null,
  });
  assert.equal(check("plan-limits", { limits: { ...old, newestAt: null } }).state, "info");
  assert.equal(check("plan-limits", { limits: { ...old, enabled: false } }).state, "info");
});

test("chats kept: the default, a set time, the organization's, a value that is no time, a broken file", () => {
  const kept = HEALTHY.keepChats;
  assert.equal(check("chats-kept").line, "30 days, the default of Claude Code");
  assert.equal(check("chats-kept", { keepChats: { ...kept, days: 365, set: true } }).line, "365 days");
  assert.equal(
    check("chats-kept", { keepChats: { ...kept, days: 7, managed: true } }).line,
    "7 days, set by your organization",
  );
  assert.deepEqual(check("chats-kept", { keepChats: { ...kept, days: null, set: true } }), {
    state: "fix",
    line: "cleanupPeriodDays in ~/.claude/settings.json is not a whole number of days, 1 or more",
    fix: "open -e '/Users/you/.claude/settings.json'",
  });
  assert.equal(check("chats-kept", { keepChats: { ...kept, readable: false } }).state, "fix");
});

test("prices: all known, one missing, two missing, nothing read", () => {
  assert.equal(check("prices").state, "ok");
  assert.equal(check("prices").line, "known for every model of the last 30 days (price table of 2026-12-21)");
  assert.deepEqual(check("prices", { unpriced: ["claude-new"] }), {
    state: "fix",
    line: "claude-new has no price yet, so the cost leaves it out. If this is the newest version of Meter, the price is on its way (price table of 2026-12-21)",
    fix: "npm i -g corlecti-meter@latest",
  });
  assert.match(check("prices", { unpriced: ["a", "b"] }).line, /^a and b have no price yet/);
  assert.equal(check("prices", { unpriced: null }).state, "info");
  assert.equal(check("prices", { recost: true }).fix, "meter reprice");
  assert.match(check("prices", { unpriced: null }).line, /\(price table of 2026-12-21\)$/);
});

test("leaves this Mac: nothing; a folder is a copy here; a board; a target that is off or has no board", () => {
  assert.deepEqual(check("leaves-this-mac"), {
    state: "ok",
    line: "nothing: the figures stay here",
    fix: null,
  });
  assert.deepEqual(
    check("leaves-this-mac", { targets: [target({ kind: "file", dir: "/Users/you/figures" })] }),
    { state: "ok", line: "nothing; a copy of the figures goes to ~/figures", fix: null },
  );
  assert.deepEqual(check("leaves-this-mac", { targets: [target({ boardId: "b1" })] }), {
    state: "info",
    line: "daily figures to a Corlecti Map board (default)",
    fix: null,
  });
  assert.equal(
    check("leaves-this-mac", { targets: [target({ boardId: "b1", enabled: false })] }).line,
    "nothing: the figures stay here",
  );
  assert.equal(check("leaves-this-mac", { targets: [target({})] }).line, "nothing: the figures stay here");
  assert.match(check("leaves-this-mac", { oauthUsage: true }).line, /Anthropic/);
});

test("leaves this Mac: plan limits are named for the board that gets them, and for no other", () => {
  const limits = { enabled: true, newestAt: null, sentTo: ["default"] };
  const targets = [target({ boardId: "b1" }), target({ name: "public", boardId: "b2", projects: ["alpha"] })];
  assert.equal(
    check("leaves-this-mac", { targets, limits }).line,
    "daily figures and plan limits to a Corlecti Map board (default) and daily figures to a Corlecti Map board (public)",
  );
});

test("a fix that writes the program again keeps out what was left out", () => {
  const noJob = { ...HEALTHY.job, file: false, loaded: false };
  const noMenu = { ...HEALTHY.swiftbar, file: false };
  const older = { version: "0.2.0", installed: "0.1.0", missing: null };
  const broken = { version: "0.1.0", installed: "0.1.0", missing: "cli.js" };
  const gone = "/opt/node";
  assert.equal(check("program", { program: older, job: noJob }).fix, "meter setup --job no");
  assert.equal(check("program", { program: broken, swiftbar: noMenu }).fix, "meter setup --menu-bar no");
  assert.equal(
    check("program", { program: older, job: noJob, swiftbar: noMenu }).fix,
    "meter setup --job no --menu-bar no",
  );
  assert.equal(
    check("reading", { program: older, job: noJob, reads: { ...HEALTHY.reads, trouble: "older" } }).fix,
    "meter setup --job no",
  );
  assert.equal(
    check("job", { job: { ...HEALTHY.job, nodeGone: gone }, swiftbar: noMenu }).fix,
    "meter setup --menu-bar no",
  );
  assert.equal(
    check("job", { job: { ...HEALTHY.job, loaded: false }, swiftbar: noMenu }).fix,
    "meter setup --menu-bar no",
  );
  assert.equal(
    check("menu-bar", { swiftbar: { ...HEALTHY.swiftbar, nodeGone: gone }, job: noJob }).fix,
    "meter setup --job no",
  );
  assert.equal(
    check("menu-bar", { swiftbar: { ...HEALTHY.swiftbar, folder: "/Users/you/B", same: false }, job: noJob })
      .fix,
    "meter setup --job no",
  );
  assert.equal(
    check("status-line", { statusLine: "/x/statusline.js is gone", job: noJob }).fix,
    "meter setup --job no",
  );
});

test("settings: nothing to say while every key is known", () => {
  assert.ok(!checksOf(HEALTHY).some((found) => found.id === "settings"));
});

test("settings: an unknown key is named with both causes, and the command opens the file", () => {
  assert.deepEqual(
    check("settings", {
      settings: { path: "/Users/you/my config.json", unknown: ["config.notfy: unknown key"] },
    }),
    {
      state: "fix",
      line: "config.notfy: unknown key. Nothing is published until it is solved: correct it if it is a typing error; if a newer Meter wrote it, update this one and run meter install",
      fix: "open -e '/Users/you/my config.json'",
    },
  );
});

test("leaves this Mac: nothing goes to a board while a setting is not known", () => {
  assert.deepEqual(
    check("leaves-this-mac", {
      targets: [target({ boardId: "b" })],
      settings: { path: "/c.json", unknown: ["config.notfy: unknown key"] },
    }),
    { state: "ok", line: "nothing: the figures stay here", fix: null },
  );
});

test("program: an older copy that stopped at a setting this program knows is said to publish nothing", () => {
  assert.deepEqual(
    check("program", { program: { version: "0.2.0", installed: "0.1.0", missing: null, held: true } }),
    {
      state: "fix",
      line: "the installed copy is 0.1.0, this program is 0.2.0. The copy does not know a setting of config.json, so it publishes nothing",
      fix: "meter install",
    },
  );
});

test("notifications: on and working, switched off, and why none comes with the command that shows it", () => {
  const on = { show: true, look: true };
  const since = "2026-12-22T12:05:00.000Z";
  assert.deepEqual(check("notifications"), { state: "ok", line: "switched on", fix: null });
  assert.equal(
    check("notifications", { notices: { on: { show: false, look: false }, problem: null, hooks: null } })
      .state,
    "info",
  );
  const shown = { kind: "show", reason: "the last one could not be shown", since } as const;
  assert.match(
    check("notifications", {
      notices: { on: { show: true, look: true }, problem: null, hooks: null },
      logs: { ...HEALTHY.logs, enabled: false },
    }).line,
    /none comes about a session that waits/,
  );
  assert.deepEqual(check("notifications", { notices: { on, problem: shown, hooks: null } }), {
    state: "fix",
    line: "they do not come: the last one could not be shown (since 2 hours ago)",
    fix: "meter notify test",
  });
  const look = { kind: "look", reason: "macOS did not say which processes run (ps).", since } as const;
  assert.deepEqual(check("notifications", { notices: { on, problem: look, hooks: null } }), {
    state: "fix",
    line: "they do not come: macOS did not say which processes run (ps) (since 2 hours ago)",
    fix: "meter waiting",
  });
});

test("notifications: a switch of a session is on and its hook is not there, with what to do", () => {
  const found = (hooks: string | null) =>
    check("notifications", { notices: { on: { show: true, look: false }, problem: null, hooks } });
  for (const there of [null, "installed", "by hand"]) assert.equal(found(there).state, "ok", String(there));
  assert.deepEqual(found("not installed"), {
    state: "fix",
    line: "switched on, but none comes when a session is done or waits: the hook is not installed",
    fix: "meter hooks install",
  });
  assert.deepEqual(found("switched off"), {
    state: "fix",
    line: "switched on, but none comes when a session is done or waits: disableAllHooks switches the hooks of Claude Code off. Take it out of the file",
    fix: "open -e '/Users/you/.claude/settings.json'",
  });
  assert.deepEqual(found("the hook of Stop is gone: run meter hooks install"), {
    state: "fix",
    line: "switched on, but none comes when a session is done or waits: the hook of Stop is gone",
    fix: "meter hooks install",
  });
  assert.equal(found("node /gone/node is gone: run meter hooks install").fix, "meter hooks install");
  const entry = found("/Users/you/app/hook.js is gone");
  assert.equal(
    entry.line,
    "switched on, but none comes when a session is done or waits: /Users/you/app/hook.js is gone",
  );
  assert.match(entry.fix ?? "", /^meter (setup|install)/);
});
