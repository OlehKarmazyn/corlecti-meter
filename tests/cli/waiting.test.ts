import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { statusCommand } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import { waitingCommand } from "../../src/cli/waiting.js";
import type { Exec } from "../../src/secrets/index.js";
import { getMeta, insertEvents, openStore, upsertRequests, upsertSession } from "../../src/store/index.js";
import { readClickTarget, readNoticeProblems } from "../../src/store/notices.js";
import { validate } from "../contract/validate.js";
import { toFormat10 } from "../store/old-store.js";

// `meter waiting`, and what a sync, the menu's file and a notice make of the same look. It is Sunday, 12:00 UTC; the session `s1`
// of the project shop began at 09:00 and its last word was a command at 11:00. `ps`, `sysctl` and the notice are fakes.

const START = "Sun Dec 20 09:00:00 2026";
const NOW = "2026-12-20T12:00:00Z";
const at = (time: string): string => `2026-12-20T${time}:00.000Z`;
const ms = (time: string): number => Date.parse(at(time));

interface Mac {
  dir: string;
  /** every program that was started */
  calls: { file: string; args: string[] }[];
  psFails: boolean;
  noticeFails: boolean;
}

function mac(config: Record<string, unknown> = {}): Mac {
  const dir = mkdtempSync(join(tmpdir(), "meter-waiting-cli-"));
  mkdirSync(join(dir, ".claude", "projects", "-work-shop"), { recursive: true });
  mkdirSync(join(dir, ".claude", "sessions"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ timezone: "UTC", ...config }));
  return { dir, calls: [], psFails: false, noticeFails: false };
}

/** The file Claude Code keeps of the process 501, and what `s1` wrote. */
function claude(m: Mac, over: Record<string, unknown>, records: unknown[]): void {
  const file = {
    pid: 501,
    sessionId: "s1",
    cwd: "/SECRET/folder",
    name: "SECRET name",
    procStart: START,
    pidDomain: "darwin",
    startedAt: ms("09:00"),
    status: "busy",
    statusUpdatedAt: ms("10:00"),
    ...over,
  };
  writeFileSync(join(m.dir, ".claude", "sessions", "501.json"), JSON.stringify(file));
  const path = join(m.dir, ".claude", "projects", "-work-shop", "s1.jsonl");
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

const call = (id: string, name: string, time: string) => ({
  type: "assistant",
  timestamp: at(time),
  sessionId: "s1",
  message: {
    id: `msg_${id}`,
    model: "claude-opus-5-5",
    content: [{ type: "tool_use", id, name, input: { command: "SECRET command" } }],
  },
});

const result = (id: string, time: string, toolUseResult: unknown) => ({
  type: "user",
  timestamp: at(time),
  sessionId: "s1",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "SECRET" }] },
  toolUseResult,
});

const COMMAND = [call("toolu_1", "Bash", "11:00")];
const SERVER = [call("toolu_1", "Bash", "11:00"), result("toolu_1", "11:00", { backgroundTaskId: "b1" })];

/** The history knows `s1`: a session of the project shop. */
function known(m: Mac, projectRoot = "/work/shop"): void {
  mkdirSync(join(m.dir, "store"), { recursive: true });
  const store = openStore(join(m.dir, "store", "m.db"));
  upsertSession(store, {
    sessionId: "s1",
    tool: "claude_code",
    firstTs: at("09:00"),
    lastTs: at("11:00"),
    projectRoot,
  });
  store.close();
}

async function run(m: Mac, argv: string[], now = NOW) {
  let out = "";
  let err = "";
  const exec: Exec = async (file, args) => {
    m.calls.push({ file, args });
    if (file === "/usr/sbin/sysctl") return { stdout: "{ sec = 0, usec = 0 } Thu Jan  1 00:00:00 1970\n" };
    if (file === "/usr/bin/env") {
      if (m.psFails) throw new Error("ps failed");
      return { stdout: `  501 ${START}\n${process.pid} Sun Dec 20 11:59:00 2026\n` };
    }
    if (file === "/bin/ps") {
      return {
        stdout: "400 1 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal\n501 400 claude\n",
      };
    }
    if (file === "/usr/bin/defaults") return { stdout: "com.apple.Terminal\n" };
    if (m.noticeFails) throw new Error("not allowed");
    return { stdout: "" };
  };
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: (text: string) => {
      err += text;
    },
    env: { HOME: m.dir, METER_LOCK_DIR: m.dir, METER_STATUS: join(m.dir, "status.json"), METER_NOW: now },
  };
  const files = ["--db", join(m.dir, "store", "m.db"), "--config", join(m.dir, "config.json")];
  const code = await main([...argv, ...files], io, [
    waitingCommand({ exec }),
    statusCommand({ exec }),
    syncCommand({ exec, uptimeSeconds: () => 86400, spoolSettle: async () => {} }),
  ]);
  return { code, out, err };
}

/** What status.json says of the two notices about a session while neither is on and no hook is installed. */
const QUIET = { sessionDone: false, sessionAsks: false, cacheExpires: false, hooks: "not installed" };

// the command

test("waiting names the session by its project, with what it waits for and since when", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  assert.deepEqual(await run(m, ["waiting"]), {
    code: 0,
    out: "Waiting since 11:00: shop, a command\n",
    err: "",
  });
});

test("waiting says it in the words of the menu, in the zone of the config", async () => {
  const words = async (over: Record<string, unknown>, records: unknown[]) => {
    const m = mac({ timezone: "Europe/Warsaw" });
    known(m);
    claude(m, over, records);
    return (await run(m, ["waiting"])).out;
  };
  assert.equal(
    await words({}, [call("toolu_1", "WebFetch", "11:00")]),
    "Waiting since 12:00: shop, a tool\n",
  );
  assert.equal(
    await words({ status: "shell" }, SERVER),
    "Quiet since 12:00: shop, a background command still runs\n",
  );
  const asleep = [
    call("toolu_1", "ScheduleWakeup", "11:00"),
    result("toolu_1", "11:00", { scheduledFor: ms("12:20") }),
  ];
  assert.equal(await words({ status: "idle" }, asleep), "Waiting until 13:20: shop\n");
});

test("a wait that began on another day says the day", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  const { out } = await run(m, ["waiting"], "2026-12-21T07:00:00Z");
  assert.equal(out, "Waiting since 20 Dec 11:00: shop, a command\n");
});

test("waiting --json is the object of the contract", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  const { code, out } = await run(m, ["waiting", "--json"]);
  assert.equal(code, 0);
  const printed = JSON.parse(out);
  assert.deepEqual(
    validate(JSON.parse(readFileSync("src/contract/waiting.v1.schema.json", "utf8")), printed),
    [],
  );
  assert.deepEqual(printed, {
    schema: "corlecti-meter/waiting@1",
    generated_at: "2026-12-20T12:00:00.000Z",
    timezone: "UTC",
    after_min: 45,
    woke_at: null,
    live: 1,
    not_told: 0,
    sessions: [
      {
        session_id: "s1",
        project: "shop",
        kind: "command",
        in_sub_agent: false,
        opened_at: "2026-12-20T11:00:00.000Z",
        since: "2026-12-20T11:00:00.000Z",
        waited_min: 60,
        certainty: "waits",
        until: null,
      },
    ],
  });
});

test("when nobody waits it says so, exit 0", async () => {
  const m = mac();
  known(m);
  claude(m, { status: "waiting" }, COMMAND);
  assert.deepEqual(await run(m, ["waiting"]), { code: 0, out: "No session is waiting.\n", err: "" });
  const json = JSON.parse((await run(m, ["waiting", "--json"])).out);
  assert.deepEqual([json.live, json.sessions], [1, []]);
});

test("a session that cannot be read is said, never left out without a word", async () => {
  const m = mac();
  claude(m, { status: "dreaming" }, COMMAND);
  const { code, out, err } = await run(m, ["waiting"]);
  assert.deepEqual([code, out], [2, ""], "it never says that nobody waits");
  assert.match(err, /This version of Meter does not know how Claude Code lists its running sessions\./);
});

test("--after sets the minutes; else the number of the notice counts, else 45", async () => {
  const minutes = async (config: Record<string, unknown>, ...flags: string[]) => {
    const m = mac(config);
    claude(m, {}, COMMAND);
    const json = JSON.parse((await run(m, ["waiting", "--json", ...flags])).out);
    return [json.after_min, json.sessions.length];
  };
  assert.deepEqual(await minutes({}), [45, 1]);
  assert.deepEqual(await minutes({ notify: { asleepMinutes: 90 } }), [90, 0]);
  assert.deepEqual(await minutes({ notify: { asleepMinutes: null } }), [45, 1]);
  assert.deepEqual(await minutes({}, "--after", "60"), [60, 1]);
  assert.deepEqual(await minutes({}, "--after", "61"), [61, 0]);
  assert.deepEqual(await minutes({}, "--after", "1440"), [1440, 0]);
});

test("--after takes whole minutes from 1 to 1440", async () => {
  for (const wrong of ["0", "1441", "4.5", "soon", "1e2"]) {
    const { code, out, err } = await run(mac(), ["waiting", "--after", wrong]);
    assert.deepEqual([code, out], [2, ""]);
    assert.equal(err, `waiting: --after takes whole minutes from 1 to 1440, got "${wrong}"\n`);
  }
});

test("when life cannot be told it is one sentence and exit 2, also with --json", async () => {
  const noFolder = mkdtempSync(join(tmpdir(), "meter-waiting-cli-"));
  writeFileSync(join(noFolder, "config.json"), '{"timezone":"UTC"}');
  const failing = mac();
  claude(failing, {}, COMMAND);
  failing.psFails = true;
  const off = mac({ sources: { claudeCode: { enabled: false } } });
  claude(off, {}, COMMAND);
  for (const m of [{ dir: noFolder, calls: [], psFails: false, noticeFails: false }, failing, off]) {
    for (const argv of [["waiting"], ["waiting", "--json"]]) {
      const { code, out, err } = await run(m, argv);
      assert.deepEqual([code, out], [2, ""]);
      assert.match(err, /^[^\n]+\.\n$/);
    }
  }
  assert.equal((await run(off, ["waiting"])).err, "The Claude Code source is switched off.\n");
  assert.deepEqual(off.calls, []);
});

test("a history of an older format names the session by what it has, and shows no error of SQL", async () => {
  const m = mac();
  known(m, "-work-slug");
  claude(m, {}, COMMAND);
  const db = new DatabaseSync(join(m.dir, "store", "m.db"));
  toFormat10(db);
  db.close();
  const got = await run(m, ["waiting"]);
  assert.deepEqual([got.code, got.err], [0, ""]);
  assert.match(got.out, /^Waiting since 11:00: project-[0-9a-f]+, a command\n$/);
});

test("without a history the session has no project, and no history is made", async () => {
  const m = mac();
  claude(m, {}, COMMAND);
  assert.equal((await run(m, ["waiting"])).out, "Waiting since 11:00: A session, a command\n");
  assert.equal(JSON.parse((await run(m, ["waiting", "--json"])).out).sessions[0].project, null);
  assert.equal(existsSync(join(m.dir, "store")), false);
});

test("a project whose folder is gone is named after the folder its requests ran in", async () => {
  const m = mac();
  known(m, "-work-old-shop");
  const store = openStore(join(m.dir, "store", "m.db"));
  upsertRequests(store, [
    {
      tsUtc: at("10:30"),
      tool: "claude_code",
      sessionId: "s1",
      messageId: "m1",
      requestKey: "r1",
      model: "claude-opus-5-5",
      projectRoot: "-work-old-shop",
      cwd: "/work/old-shop",
    },
  ]);
  store.close();
  claude(m, {}, COMMAND);
  assert.equal(JSON.parse((await run(m, ["waiting", "--json"])).out).sessions[0].project, "old-shop");
});

test("a session whose own run has worked since does not wait", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  const store = openStore(join(m.dir, "store", "m.db"));
  insertEvents(store, [
    {
      type: "started_by",
      tsUtc: at("11:01"),
      sessionId: "run",
      payload: { parentSessionId: "s1", via: "subprocess" },
    },
  ]);
  const request = { tool: "claude_code", sessionId: "run", model: "claude-opus-5-5", requestKey: "k" };
  upsertRequests(store, [{ ...request, tsUtc: at("11:40"), messageId: "m1", input: 1, output: 1 }]);
  store.close();
  assert.equal((await run(m, ["waiting"])).out, "No session is waiting.\n");
});

/** Every file under a folder with its bytes and the time it was written; a `-shm` by name alone (SQLite keeps its reader marks there). */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .sort()
    .map((path) =>
      path.endsWith("-shm")
        ? path
        : `${path} ${statSync(path).mtimeMs} ${readFileSync(path).toString("base64")}`,
    );
}

test("it writes nothing: two runs leave every file as it was", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  const before = filesOf(m.dir);
  assert.equal((await run(m, ["waiting"])).code, 0);
  assert.equal((await run(m, ["waiting", "--json"])).code, 0);
  assert.deepEqual(filesOf(m.dir), before);
});

test("no command, path or name of the session is printed", async () => {
  const m = mac();
  known(m);
  claude(m, {}, [...COMMAND, { type: "ai-title", aiTitle: "SECRET title" }]);
  for (const argv of [["waiting"], ["waiting", "--json"]]) {
    const { out, err } = await run(m, argv);
    assert.match(out, /shop/);
    assert.doesNotMatch(out + err, /SECRET|toolu_|\/work/);
  }
});

test("of a background command nothing says that the session is waiting", async () => {
  const m = mac();
  known(m);
  claude(m, { status: "shell" }, SERVER);
  const { out } = await run(m, ["waiting"]);
  assert.match(out, /shop/);
  assert.doesNotMatch(out, /waiting/i);
});

// the file of the menu

interface StatusFile {
  generatedAt: string;
  notify: unknown;
  waiting?: { afterMinutes: number; sessions: Record<string, unknown>[] };
}

const statusOf = (m: Mac) => JSON.parse(readFileSync(join(m.dir, "status.json"), "utf8")) as StatusFile;
const waitsIn = (m: Mac) => statusOf(m).waiting?.sessions.map((wait) => [wait.project, wait.kind]);

test("status.json has the waits without a session id, and validates", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync"], "2026-12-20T11:10:00Z");
  assert.equal((await run(m, ["status"])).code, 0);
  const file = statusOf(m);
  assert.deepEqual(file.notify, { asleepMinutes: null, ...QUIET });
  assert.deepEqual(file.waiting, {
    afterMinutes: 45,
    sessions: [
      {
        project: "shop",
        kind: "command",
        inSubAgent: false,
        openedAt: "2026-12-20T11:00:00.000Z",
        since: "2026-12-20T11:00:00.000Z",
        certainty: "waits",
        until: null,
      },
    ],
  });
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, file), []);
  assert.doesNotMatch(readFileSync(join(m.dir, "status.json"), "utf8"), /SECRET|toolu_|"s1"/);
});

test("a dry run of status looks too; an empty list says that nobody waits", async () => {
  const m = mac({ notify: { asleepMinutes: 90 } });
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync"]);
  const { out } = await run(m, ["status", "--dry-run"]);
  assert.deepEqual(JSON.parse(out).waiting, { afterMinutes: 90, sessions: [] });
  assert.deepEqual(JSON.parse(out).notify, { asleepMinutes: 90, ...QUIET });
});

test("status.json says which notices about a session are on, and what became of the hooks", async () => {
  const m = mac({ notify: { sessionAsks: true } });
  const entry = join(m.dir, "Library", "Application Support", "corlecti-meter", "app", "hook.js");
  const hooks = { Stop: [{ hooks: [{ type: "command", command: `node '${entry}'` }] }] };
  writeFileSync(join(m.dir, ".claude", "settings.json"), JSON.stringify({ disableAllHooks: true, hooks }));
  const { out } = await run(m, ["status", "--dry-run"]);
  const file = JSON.parse(out);
  assert.deepEqual(file.notify, {
    asleepMinutes: null,
    sessionDone: false,
    sessionAsks: true,
    cacheExpires: false,
    hooks: "switched off",
  });
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, file), []);
});

test("status.json says nothing of waits when life cannot be told or the source is off", async () => {
  const m = mac();
  known(m);
  claude(m, {}, COMMAND);
  m.psFails = true;
  const failed = await run(m, ["status"]);
  assert.deepEqual([failed.code, failed.err, statusOf(m).waiting], [0, "", undefined]);
  m.psFails = false;
  writeFileSync(join(m.dir, "config.json"), '{"timezone":"UTC","sources":{"claudeCode":{"enabled":false}}}');
  await run(m, ["status"]);
  assert.equal(statusOf(m).waiting, undefined);
});

// the notice and the job

const NOTICE = "shop has been waiting for 45 min";
const shown = (m: Mac) =>
  m.calls.filter((call) => call.file === "/usr/bin/osascript").map((call) => call.args.slice(-2));
/** `notify.asleepMinutes` on and the plan limits off: the job then has nothing else to do between two full syncs. */
const ASLEEP = { limits: { enabled: false }, notify: { asleepMinutes: 45 } };

test("with the limits off, three ticks give the notice once, and status.json gets the wait and loses it", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync", "--scheduled"], "2026-12-20T11:40:00Z");
  assert.deepEqual([shown(m), waitsIn(m)], [[], []]);
  const first = await run(m, ["sync", "--scheduled"], "2026-12-20T11:45:00Z");
  assert.deepEqual(shown(m), [[NOTICE, "For a command that has not come back since 11:00."]]);
  assert.match(first.out, /^notify: "shop has been waiting for 45 min" through macOS itself$/m);
  assert.match(first.out, /^sync: sessions only, started 2026-12-20T11:45:00\.000Z, took /m);
  assert.deepEqual(waitsIn(m), [["shop", "command"]]);
  const second = await run(m, ["sync", "--scheduled"], "2026-12-20T11:50:00Z");
  assert.deepEqual([second.code, second.out, second.err], [0, "", ""]);
  claude(m, { status: "idle", statusUpdatedAt: ms("11:51") }, COMMAND);
  await run(m, ["sync", "--scheduled"], "2026-12-20T11:52:00Z");
  assert.deepEqual([shown(m).length, waitsIn(m)], [1, []]);
});

test("through meter's own app the notice of a wait carries a key to the app its session runs in", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  const app = join(m.dir, "Library", "Application Support", "corlecti-meter", "app", "Corlecti Meter.app");
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(app, "Contents", "Resources", "CocoaAppletAppDelegate.scpt"), "");
  await run(m, ["sync", "--scheduled"], "2026-12-20T11:45:00Z");
  const open = m.calls.find((call) => call.file === "/usr/bin/open");
  const key = open?.args.at(-1) ?? "";
  assert.match(key, /^[0-9a-f]{16}$/);
  const store = openStore(join(m.dir, "store", "m.db"));
  assert.deepEqual(readClickTarget(store, key, "2026-12-20T11:45:00Z"), { bundleId: "com.apple.Terminal" });
  store.close();
});

test("a full sync gives the notice too, once, and the menu's file has the wait", async () => {
  const m = mac({ notify: { asleepMinutes: 45 } });
  known(m);
  claude(m, {}, COMMAND);
  const first = await run(m, ["sync"]);
  assert.equal(first.code, 0, first.err);
  assert.equal(shown(m).length, 1);
  assert.deepEqual(waitsIn(m), [["shop", "command"]]);
  await run(m, ["sync"], "2026-12-20T12:20:00Z");
  assert.equal(shown(m).length, 1);
});

test("a tick with the same list writes nothing", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync"]);
  const before = filesOf(m.dir);
  const tick = await run(m, ["sync", "--scheduled"], "2026-12-20T12:05:00Z");
  assert.deepEqual([tick.code, tick.out, tick.err], [0, "", ""]);
  assert.deepEqual(filesOf(m.dir), before);
});

test("a look that fails empties the list of the menu: silent in a tick, one line in a full sync, never a failure", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync"]);
  m.psFails = true;
  const tick = await run(m, ["sync", "--scheduled"], "2026-12-20T12:05:00Z");
  assert.deepEqual([tick.code, tick.err, waitsIn(m)], [0, "", undefined]);
  const again = await run(m, ["sync", "--scheduled"], "2026-12-20T12:06:00Z");
  assert.equal(again.out + again.err, "");
  const full = await run(m, ["sync"], "2026-12-20T12:10:00Z");
  assert.deepEqual([full.code, full.err], [0, "waiting: macOS did not say which processes run (ps).\n"]);
});

/** Why no notice about a wait can come, as `meter doctor` and the menu read it. */
function lookProblem(m: Mac): string | undefined {
  const store = openStore(join(m.dir, "store", "m.db"));
  try {
    return readNoticeProblems(store).find((problem) => problem.kind === "look")?.reason;
  } finally {
    store.close();
  }
}

test("who asked for the notice hears that it cannot come: no folder of sessions, or most of them unreadable", async () => {
  const m = mac(ASLEEP);
  known(m);
  rmSync(join(m.dir, ".claude", "sessions"), { recursive: true });
  await run(m, ["sync"]);
  assert.match(lookProblem(m) ?? "", /keeps no list of its running sessions/);
  mkdirSync(join(m.dir, ".claude", "sessions"));
  claude(m, { status: "idle" }, COMMAND);
  await run(m, ["sync"], "2026-12-20T12:05:00Z");
  assert.equal(lookProblem(m), undefined);
  writeFileSync(join(m.dir, ".claude", "sessions", "502.json"), '{"another":"format"}');
  await run(m, ["sync"], "2026-12-20T12:10:00Z");
  assert.match(lookProblem(m) ?? "", /cannot read 1 of 2 running sessions/);
});

test("without the number a missing folder of sessions is no trouble", async () => {
  const m = mac();
  known(m);
  rmSync(join(m.dir, ".claude", "sessions"), { recursive: true });
  await run(m, ["sync"]);
  assert.equal(lookProblem(m), undefined);
});

test("without the folder of the sessions a sync says nothing about it", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  rmSync(join(m.dir, ".claude", "sessions"), { recursive: true });
  const full = await run(m, ["sync"]);
  assert.deepEqual([full.code, full.err], [0, ""]);
});

test("no notice without the number, in a dry run or from meter status; the menu's file has the wait all the same", async () => {
  const off = mac();
  known(off);
  claude(off, {}, COMMAND);
  await run(off, ["sync"]);
  assert.deepEqual([shown(off), waitsIn(off)], [[], [["shop", "command"]]]);
  const on = mac({ notify: { asleepMinutes: 45 } });
  known(on);
  claude(on, {}, COMMAND);
  await run(on, ["sync", "--dry-run"]);
  await run(on, ["status"]);
  assert.deepEqual(shown(on), []);
});

test("with the source off nobody looks", async () => {
  const m = mac({ ...ASLEEP, sources: { claudeCode: { enabled: false } } });
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync"]);
  await run(m, ["sync", "--scheduled"], "2026-12-20T12:05:00Z");
  assert.deepEqual(m.calls, []);
});

test("a notice that fails is one line, no exit code, and is not tried again", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  m.noticeFails = true;
  const first = await run(m, ["sync"]);
  assert.deepEqual(
    [first.code, first.err],
    [0, 'notify: "shop has been waiting for 1 h" was not shown: not allowed\n'],
  );
  await run(m, ["sync"], "2026-12-20T12:20:00Z");
  assert.equal(shown(m).length, 1);
});

test("a server left on is spoken of once, without the word waiting, and only ids are remembered", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, { status: "shell" }, SERVER);
  await run(m, ["sync"]);
  assert.deepEqual(shown(m), [
    [
      "shop: a background command has been running for 1 h",
      "Nothing else has happened in the session since 11:00.",
    ],
  ]);
  const store = openStore(join(m.dir, "store", "m.db"));
  assert.equal(getMeta(store, "waits_notified"), '[{"key":"s1:toolu_1","at":"2026-12-20T12:00:00.000Z"}]');
  store.close();
});

test("one wait of a project after another between two ticks: the menu's file has the new time", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync"]);
  assert.equal(statusOf(m).waiting?.sessions[0]?.since, at("11:00"));
  claude(m, {}, [...COMMAND, result("toolu_1", "11:10", { stdout: "" }), call("toolu_2", "Bash", "11:12")]);
  await run(m, ["sync", "--scheduled"], "2026-12-20T12:05:00Z");
  assert.equal(statusOf(m).waiting?.sessions[0]?.since, at("11:12"));
});

test("a dry run of sync looks too, with ps and sysctl alone, and gives no notice", async () => {
  const m = mac(ASLEEP);
  known(m);
  claude(m, {}, COMMAND);
  await run(m, ["sync", "--dry-run"]);
  assert.deepEqual([...new Set(m.calls.map(({ file }) => file))].toSorted(), [
    "/usr/bin/env",
    "/usr/sbin/sysctl",
  ]);
});

test("a project name with a line break stays on one line of the terminal", async () => {
  const m = mac();
  known(m, "/work/shop\nQuiet since 09:00");
  claude(m, {}, COMMAND);
  assert.equal((await run(m, ["waiting"])).out.trimEnd().split("\n").length, 1);
});

// the cache of an idle session

/** The answer of `s1` to its request at `time`, with `tokens` read from the one-hour cache. */
const answer = (time: string, tokens = 180_000, ttl = "1h") => ({
  type: "assistant",
  timestamp: at(time),
  sessionId: "s1",
  cwd: "/work/shop",
  requestId: `req_${time}`,
  message: {
    id: `msg_${time}`,
    model: "claude-opus-5-5",
    content: [{ type: "text", text: "SECRET answer" }],
    usage: {
      input_tokens: 5,
      output_tokens: 20,
      cache_read_input_tokens: tokens - 1000,
      cache_creation_input_tokens: 1000,
      cache_creation: {
        ephemeral_5m_input_tokens: ttl === "5m" ? 1000 : 0,
        ephemeral_1h_input_tokens: ttl === "1h" ? 1000 : 0,
      },
    },
  },
});

const CACHE = { notify: { cacheExpires: true } };
const titles = (m: Mac): unknown[] =>
  m.calls.filter((call) => call.file === "/usr/bin/osascript").map((call) => call.args.at(-2));

test("the cache of an idle session is told of once, by a sync, ten minutes before it expires", async () => {
  const m = mac(CACHE);
  known(m);
  claude(m, { status: "idle" }, [answer("11:05")]);
  const first = await run(m, ["sync"]);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(titles(m), ["The cache of shop expires soon"]);
  assert.match(first.out, /^notify: "The cache of shop expires soon" through macOS itself$/m);
  const body = m.calls.find((call) => call.file === "/usr/bin/osascript")?.args.at(-1) as string;
  assert.match(
    body,
    /^At 12:05\. After that its 180k tokens are written anew, about \$1\.40 at API prices\.$/,
  );
  assert.doesNotMatch(body, /SECRET|s1/);
  await run(m, ["sync", "--scheduled"], "2026-12-20T12:04:00Z");
  assert.equal(titles(m).length, 1);
});

test("the tick between two full syncs tells of a cache too", async () => {
  const m = mac(CACHE);
  known(m);
  claude(m, { status: "idle" }, [answer("11:05")]);
  await run(m, ["sync"], "2026-12-20T11:52:00Z");
  assert.deepEqual(titles(m), []);
  const tick = await run(m, ["sync", "--scheduled"], "2026-12-20T11:57:00Z");
  assert.match(tick.out, /^notify: "The cache of shop expires soon"/m);
});

test("no notice of a cache: switched off, at work, a small or a five-minute one, or in a dry run", async () => {
  for (const [why, config, over, records, argv] of [
    ["off", {}, { status: "idle" }, [answer("11:05")], ["sync"]],
    ["at work", CACHE, { status: "busy" }, [answer("11:05")], ["sync"]],
    ["small", CACHE, { status: "idle" }, [answer("11:05", 90_000)], ["sync"]],
    ["five minutes", CACHE, { status: "idle" }, [answer("11:05", 180_000, "5m")], ["sync"]],
    ["dry run", CACHE, { status: "idle" }, [answer("11:05")], ["sync", "--dry-run"]],
  ] as [string, Record<string, unknown>, Record<string, unknown>, unknown[], string[]][]) {
    const m = mac(config);
    known(m);
    claude(m, over, records);
    await run(m, argv);
    assert.deepEqual(titles(m), [], why);
  }
});

test("a session that worked again since the logs were read is not warned about", async () => {
  const m = mac(CACHE);
  known(m);
  claude(m, { status: "idle" }, [answer("11:05")]);
  await run(m, ["sync"], "2026-12-20T11:52:00Z");
  claude(m, { status: "idle" }, [answer("11:05"), answer("11:54")]);
  await run(m, ["sync", "--scheduled"], "2026-12-20T11:57:00Z");
  assert.deepEqual(titles(m), []);
});
