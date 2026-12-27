import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  dueWaits,
  type OpenWork,
  type SessionFacts,
  type SessionStatus,
  type Wait,
  waitedMin,
  waitsOf,
} from "../../src/rollup/waiting.js";
import { readWorkBelow } from "../../src/store/families.js";
import { openStore, type Store, upsertRequests } from "../../src/store/index.js";
import { readSaidWaits, writeSaidWaits } from "../../src/store/notices.js";

// Which sessions count as waiting, since when, and which of them are still to be told. It is 12:00; unless a test says otherwise
// the last thing that happened was at 11:00, and a wait counts from 45 minutes on.

const NOW = "2026-12-20T12:00:00.000Z";
const at = (time: string): string => `2026-12-20T${time.length === 5 ? `${time}:00` : time}.000Z`;

const work = (kind: OpenWork["kind"], callId: string, over: Partial<OpenWork> = {}): OpenWork => ({
  kind,
  callId,
  inSubAgent: false,
  openedAt: at("11:00"),
  until: kind === "wakeup" ? at("12:20") : null,
  ...over,
});

const session = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  sessionId: "s1",
  status: "busy",
  statusAt: at("10:00"),
  activeAt: at("11:00"),
  asksPerson: false,
  personAt: at("10:00"),
  open: [],
  ...over,
});

interface More {
  wokeAt?: string;
  now?: string;
  afterMin?: number;
  below?: Record<string, string>;
}

function waits(sessions: SessionFacts[], more: More = {}): Wait[] {
  return waitsOf(
    { told: true, sessions, notTold: 0, wokeAt: more.wokeAt ?? null },
    {
      now: more.now ?? NOW,
      afterMin: more.afterMin ?? 45,
      workBelow: () => new Map(Object.entries(more.below ?? {})),
    },
  );
}

const named = (status: SessionStatus, open: OpenWork[]): (string | null)[] =>
  waits([session({ status, open })]).map((wait) => `${wait.inSubAgent ? "> " : ""}${wait.kind}`);

// what may be named

test("each word of Claude Code against each kind of open work", () => {
  const sub = { inSubAgent: true };
  const all: [string, OpenWork][] = [
    ["command", work("command", "c")],
    ["tool", work("tool", "t")],
    ["background", work("background_command", "b")],
    ["wake-up", work("wakeup", "w")],
    ["> command", work("command", "c", sub)],
    ["> tool", work("tool", "t", sub)],
    ["> background", work("background_command", "b", sub)],
  ];
  const byStatus = (status: SessionStatus): string[] =>
    all.filter(([, open]) => named(status, [open]).length === 1).map(([name]) => name);
  assert.deepEqual(byStatus("waiting"), []);
  assert.deepEqual(byStatus("idle"), ["wake-up"]);
  assert.deepEqual(byStatus("shell"), ["background"]);
  assert.deepEqual(byStatus("busy"), ["command", "tool", "> command", "> tool", "> background"]);
});

test("a session with nothing open waits for nothing, whatever its word", () => {
  for (const status of ["busy", "waiting", "idle", "shell"] as const) assert.deepEqual(named(status, []), []);
});

test("busy for an hour with a server open and no open call is at work", () => {
  assert.deepEqual(named("busy", [work("background_command", "b", { openedAt: at("08:00") })]), []);
});

test("an open question silences everything else of the session", () => {
  assert.deepEqual(waits([session({ asksPerson: true, open: [work("command", "c")] })]), []);
});

test("of several things a call is named before a background command, and the call made last", () => {
  const [wait] = waits([
    session({
      open: [
        work("background_command", "b", { inSubAgent: true, openedAt: at("10:59") }),
        work("command", "c", { openedAt: at("10:00") }),
        work("tool", "t", { inSubAgent: true, openedAt: at("10:58") }),
      ],
    }),
  ]);
  assert.deepEqual([wait?.kind, wait?.inSubAgent, wait?.openedAt], ["tool", true, at("10:58")]);
  assert.deepEqual(wait?.keys.toSorted(), ["s1:b", "s1:c", "s1:t"]);
});

test("a background command only runs; everything else is waited for", () => {
  const certainty = (status: SessionStatus, open: OpenWork) =>
    waits([session({ status, open: [open] })])[0]?.certainty;
  assert.equal(certainty("shell", work("background_command", "b")), "runs");
  assert.equal(certainty("busy", work("background_command", "b", { inSubAgent: true })), "runs");
  assert.equal(certainty("busy", work("command", "c")), "waits");
  assert.equal(certainty("busy", work("tool", "t")), "waits");
  assert.equal(certainty("idle", work("wakeup", "w")), "waits");
});

test("a wake-up has the time it is due", () => {
  const [wait] = waits([session({ status: "idle", open: [work("wakeup", "w", { until: at("12:20") })] })]);
  assert.deepEqual([wait?.until, wait?.keys], [at("12:20"), ["s1:wakeup"]]);
});

// since when

test("44 minutes are no wait, 45 are", () => {
  const open = [work("command", "c", { openedAt: at("11:15") })];
  assert.deepEqual(waits([session({ activeAt: at("11:15:01"), open })]), []);
  const [wait] = waits([session({ activeAt: at("11:15"), open })]);
  assert.equal(wait?.since, at("11:15"));
  assert.equal(waitedMin(wait as Wait, NOW), 45);
  assert.equal(waitedMin(wait as Wait, at("12:00:59")), 45);
});

test("a permission given a minute ago to a call an hour old: the wait begins with the permission", () => {
  const open = [work("command", "c", { openedAt: at("11:00") })];
  assert.deepEqual(waits([session({ statusAt: at("11:59"), open })]), []);
  assert.equal(waits([session({ statusAt: at("11:10"), open })])[0]?.since, at("11:10"));
});

test("a session in which something moves does not wait", () => {
  const open = [work("command", "c", { inSubAgent: true })];
  assert.deepEqual(waits([session({ activeAt: at("11:50"), open })]), []);
});

test("time the Mac slept is not waited: it counts from the last wake", () => {
  const open = [work("command", "c", { openedAt: at("08:00") })];
  const facts = session({ activeAt: at("08:00"), statusAt: at("08:00"), open });
  assert.deepEqual(waits([facts], { wokeAt: at("11:30") }), []);
  assert.equal(waits([facts], { wokeAt: at("11:10") })[0]?.since, at("11:10"));
  assert.equal(waits([facts], { wokeAt: at("07:00") })[0]?.since, at("08:00"));
});

test("a session whose clock is ahead of this one waits for nothing", () => {
  assert.deepEqual(waits([session({ activeAt: at("13:00"), open: [work("command", "c")] })]), []);
});

test("the certain waits come first, then the longest", () => {
  const list = waits([
    session({
      sessionId: "server",
      status: "shell",
      activeAt: at("10:00"),
      open: [work("background_command", "b")],
    }),
    session({ sessionId: "short", activeAt: at("11:10"), open: [work("tool", "t")] }),
    session({ sessionId: "long", activeAt: at("10:30"), open: [work("command", "c")] }),
  ]);
  assert.deepEqual(
    list.map((wait) => wait.sessionId),
    ["long", "short", "server"],
  );
});

// runs of its own

test("a run below the session that worked after the silence began means that it works; an older one does not", () => {
  const open = [work("command", "c")];
  assert.deepEqual(waits([session({ open })], { below: { s1: at("11:20") } }), []);
  assert.equal(waits([session({ open })], { below: { s1: at("11:00") } }).length, 1);
  assert.equal(waits([session({ open })], { below: { s2: at("11:20") } }).length, 1);
});

test("the runs are asked for once, from the earliest silence on, and not when nobody waits", () => {
  const asked: string[] = [];
  const rules = {
    now: NOW,
    afterMin: 45,
    workBelow: (since: string) => {
      asked.push(since);
      return new Map<string, string>();
    },
  };
  const look = (sessions: SessionFacts[]) => ({ told: true as const, sessions, notTold: 0, wokeAt: null });
  waitsOf(look([session()]), rules);
  assert.deepEqual(asked, []);
  const open = [work("command", "c")];
  waitsOf(look([session({ open }), session({ sessionId: "s2", activeAt: at("10:30"), open })]), rules);
  assert.deepEqual(asked, [at("10:30")]);
});

function newStore(): Store {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-waiting-")), "m.db"));
}

function request(store: Store, sessionId: string, time: string): void {
  upsertRequests(
    store,
    [
      {
        tsUtc: at(time),
        tool: "claude_code",
        sessionId,
        model: "claude-opus-5-5",
        messageId: `${sessionId}-${time}`,
        requestKey: "k",
        input: 1,
        output: 1,
      },
    ],
    "mac",
  );
}

function started(store: Store, child: string, parent: string, via = "subprocess"): void {
  const payload = JSON.stringify({ parentSessionId: parent, via });
  store.db
    .prepare(
      "INSERT INTO events (ts_utc, host_id, session_id, type, payload, payload_hash) VALUES (?, 'mac', ?, 'started_by', ?, ?)",
    )
    .run(at("09:00"), child, payload, `${child}-${parent}`);
}

test("work below a session is that of its runs at every level, not its own, a sibling's or one's in a window of its own", () => {
  const store = newStore();
  started(store, "run", "s1");
  started(store, "deep", "run");
  started(store, "window", "s1", "launch");
  started(store, "sibling", "s2");
  request(store, "s1", "11:50");
  request(store, "deep", "11:20");
  request(store, "deep", "11:30");
  request(store, "run", "11:10");
  request(store, "window", "11:55");
  assert.deepEqual(Object.fromEntries(readWorkBelow(store, at("11:00"))), {
    s1: at("11:30"),
    run: at("11:30"),
  });
  assert.deepEqual(Object.fromEntries(readWorkBelow(store, at("11:30"))), {});
});

test("the newest requests are found through the index by time, not by a scan of every request", () => {
  const store = newStore();
  request(store, "s1", "11:50");
  const asked: string[] = [];
  const prepare = (sql: string) => {
    asked.push(sql);
    return store.db.prepare(sql);
  };
  const db = { prepare } as unknown as Store["db"];
  readWorkBelow({ db }, at("11:00"));
  const sql = asked.find((text) => text.includes("FROM requests")) ?? "";
  const plan = store.db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(at("11:00"))
    .map((row) => String(row.detail));
  assert.ok(
    plan.some((detail) => detail.includes("USING INDEX request_rows_ts (ts_utc>?)")),
    plan.join("\n"),
  );
});

test("sessions that name each other as their starter end the walk", () => {
  const store = newStore();
  started(store, "a", "b");
  started(store, "b", "a");
  request(store, "a", "11:20");
  assert.equal(readWorkBelow(store, at("11:00")).get("b"), at("11:20"));
});

// once

const wait = (over: Partial<Wait> = {}): Wait => ({
  sessionId: "s1",
  kind: "command",
  inSubAgent: false,
  openedAt: at("11:00"),
  since: at("11:00"),
  certainty: "waits",
  until: null,
  keys: ["s1:c"],
  personAt: at("10:00"),
  ...over,
});

test("a wait is told once, also when the command is moved to the background, ends its silence and begins it again", () => {
  const first = dueWaits([wait()], [], NOW);
  assert.deepEqual([first.due.length, first.said], [1, [{ key: "s1:c", at: NOW }]]);
  const later = [
    wait(),
    wait({ kind: "background_command", certainty: "runs" }),
    wait({ since: at("12:30") }),
  ];
  for (const again of later) assert.deepEqual(dueWaits([again], first.said, at("13:30")).due, []);
});

test("a server is spoken of once, and a new command beside it once more", () => {
  const server = wait({ kind: "background_command", certainty: "runs", keys: ["s1:server"] });
  const first = dueWaits([server], [], NOW);
  assert.deepEqual(dueWaits([server], first.said, at("13:00")).due, []);
  const both = wait({ kind: "background_command", certainty: "runs", keys: ["s1:tests", "s1:server"] });
  const second = dueWaits([both], first.said, at("13:00"));
  assert.equal(second.due.length, 1);
  assert.deepEqual(second.said.map((entry) => entry.key).toSorted(), ["s1:server", "s1:tests"]);
  assert.deepEqual(dueWaits([both], second.said, at("14:00")).due, []);
});

test("a server was spoken of, then a wake-up is asked for beside it: that is told", () => {
  const said = [{ key: "s1:server", at: at("11:00") }];
  const { due } = dueWaits([wait({ kind: "wakeup", keys: ["s1:wakeup"] })], said, NOW);
  assert.equal(due.length, 1);
});

test("one wake-up after another is told once, until a person has begun a turn again", () => {
  const said = [{ key: "s1:wakeup", at: at("11:00") }];
  const loop = wait({ kind: "wakeup", keys: ["s1:wakeup"], personAt: at("10:00") });
  assert.deepEqual(dueWaits([loop], said, NOW).due, []);
  const again = dueWaits([{ ...loop, personAt: at("11:05") }], said, NOW);
  assert.equal(again.due.length, 1);
  assert.deepEqual(again.said, [{ key: "s1:wakeup", at: NOW }]);
});

test("a turn of a person makes nothing else new", () => {
  const said = [{ key: "s1:c", at: at("11:00") }];
  assert.deepEqual(dueWaits([wait({ personAt: at("11:05") })], said, NOW).due, []);
});

test("what was said is kept 30 days", () => {
  const said = [
    { key: "s8:old", at: "2026-11-20T11:59:59.000Z" },
    { key: "s9:kept", at: "2026-11-20T12:00:01.000Z" },
  ];
  assert.deepEqual(
    dueWaits([wait()], said, NOW).said.map((entry) => entry.key),
    ["s9:kept", "s1:c"],
  );
});

test("what still waits is not forgotten after 30 days: a server left on is told once", () => {
  const said = [{ key: "s1:server", at: "2026-11-10T12:00:00.000Z" }];
  const server = wait({ kind: "background_command", certainty: "runs", keys: ["s1:server"] });
  assert.deepEqual(dueWaits([server], said, NOW), { due: [], said });
});

test("the memory is one row of ids and times; an unreadable one reads as none", () => {
  const store = newStore();
  assert.deepEqual(readSaidWaits(store), []);
  writeSaidWaits(store, [{ key: "s1:c", at: NOW }]);
  assert.deepEqual(readSaidWaits(store), [{ key: "s1:c", at: NOW }]);
  const set = store.db.prepare("UPDATE meta SET value = ? WHERE key = 'waits_notified'");
  for (const broken of ["{broken", "{}", '[null, 1, {"key": "s1:c"}, {"key": 1, "at": "x"}]']) {
    set.run(broken);
    assert.deepEqual(readSaidWaits(store), [], broken);
  }
});

test("only the look, the menu's file, the job, the hook and the notices know who waits: nothing that publishes or draws a page does", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".ts"),
  );
  const readers = (module: string) =>
    files.filter((file) => readFileSync(join("src", file), "utf8").includes(module)).sort();
  assert.deepEqual(readers("claude-code/live.js"), ["cli/waiting.ts", "hook/run.ts"]);
  assert.deepEqual(readers("/waiting.js"), [
    "cli/index.ts",
    "cli/notify.ts",
    "cli/setup-apply.ts",
    "cli/setup-plan.ts",
    "cli/status.ts",
    "cli/sync.ts",
    "cli/waiting.ts",
    "hook/run.ts",
    "rollup/cache.ts",
    "rollup/notices.ts",
    "sources/claude-code/live.ts",
  ]);
  assert.deepEqual(
    files
      .filter((file) => /^(sinks|tables)\//.test(file))
      .filter((file) =>
        /corlecti-meter\/waiting|waits_notified|asleepMinutes/.test(readFileSync(join("src", file), "utf8")),
      ),
    [],
  );
});
