import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import { gate } from "../../src/hook/gate.js";
import { runHook } from "../../src/hook/run.js";
import { dueWaits, waitsOf } from "../../src/rollup/waiting.js";
import type { Exec } from "../../src/secrets/index.js";
import { lookAtSessions } from "../../src/sources/claude-code/live.js";
import { insertEvents, openStore, upsertSession } from "../../src/store/index.js";
import { readClickTarget, readNoticeProblems, readSaidWaits } from "../../src/store/notices.js";
import { lookAt } from "../../src/store/sources.js";

// When the hook speaks of a session, and in which words. A made-up Sunday, 12:00 UTC: the session `s1` of the project shop runs
// in Cursor, its person typed at 11:48. Every program, the clock and the wait of 3 s are fakes; the Mac is a temp HOME.

const NOW = "2026-12-20T12:00:00.000Z";
const START = "Sun Dec 20 09:00:00 2026";
const at = (time: string): string => `2026-12-20T${time}:00.000Z`;
const ms = (time: string): number => Date.parse(at(time));

const CURSOR = "com.todesktop.230313mzl4w4u92";
const ITERM = "com.googlecode.iterm2";
const TERMINAL = "com.apple.Terminal";

const turn = (time: string) => ({
  type: "user",
  timestamp: at(time),
  sessionId: "s1",
  turnOrigin: "human",
  message: { role: "user", content: "SECRET prompt" },
});
const call = (id: string, name: string, time: string) => ({
  type: "assistant",
  timestamp: at(time),
  sessionId: "s1",
  message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input: { command: "SECRET" } }] },
});
const result = (id: string, time: string, toolUseResult: unknown) => ({
  type: "user",
  timestamp: at(time),
  sessionId: "s1",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "SECRET" }] },
  toolUseResult,
});
const SERVER = [call("toolu_1", "Bash", "11:50"), result("toolu_1", "11:50", { backgroundTaskId: "b1" })];

interface Mac {
  home: string;
  db: string;
  /** what the session's process has in its environment */
  env: Record<string, string>;
  /** the app above the session: its bundle id, or null for a session in the background */
  app: string | null;
  /** the app in front, and how long ago the keyboard was used (ns) */
  front: string;
  idle: number;
  calls: { file: string; args: string[] }[];
  slept: number[];
  log: string[];
  showFails: boolean;
  /** what tmux answers when asked for the process of the client that shows the pane; null: it fails */
  client: string | null;
  /** what happens while the hook waits */
  meanwhile(): void;
}

function mac(config: Record<string, unknown> = {}): Mac {
  const home = mkdtempSync(join(tmpdir(), "meter-hook-"));
  mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
  mkdirSync(join(home, ".claude", "projects", "-work-shop"), { recursive: true });
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(
    join(home, ".config", "corlecti-meter", "config.json"),
    JSON.stringify({ notify: { sessionDone: true, sessionAsks: true }, ...config }),
  );
  const m: Mac = {
    home,
    db: join(home, "Library", "Application Support", "corlecti-meter", "meter.db"),
    env: { CLAUDE_PID: "501", CLAUDE_PROJECT_DIR: "/work/shop", CLAUDE_CODE_ENTRYPOINT: "cli" },
    app: CURSOR,
    front: "com.example.other",
    idle: 1e9,
    calls: [],
    slept: [],
    log: [],
    showFails: false,
    client: "600\n",
    meanwhile: () => {},
  };
  session(m, {});
  transcript(m, [turn("11:48")]);
  const store = openStore(m.db);
  upsertSession(store, {
    sessionId: "s1",
    tool: "claude_code",
    firstTs: at("09:00"),
    lastTs: at("11:50"),
    projectRoot: "/work/shop",
  });
  store.close();
  return m;
}

/** The file Claude Code keeps of the process 501. */
function session(m: Mac, over: Record<string, unknown>): void {
  const file = {
    pid: 501,
    sessionId: "s1",
    cwd: "/SECRET/folder",
    name: "SECRET name",
    procStart: START,
    pidDomain: "darwin",
    startedAt: ms("09:00"),
    status: "idle",
    statusUpdatedAt: ms("12:00"),
    ...over,
  };
  writeFileSync(join(m.home, ".claude", "sessions", "501.json"), JSON.stringify(file));
}

function transcript(m: Mac, records: unknown[]): void {
  const path = join(m.home, ".claude", "projects", "-work-shop", "s1.jsonl");
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

/** `settings.json` of Claude Code. */
function settings(m: Mac, value: unknown): void {
  writeFileSync(join(m.home, ".claude", "settings.json"), JSON.stringify(value));
}

const APPS: Record<string, string> = {
  [CURSOR]: "/Applications/Cursor.app",
  [ITERM]: "/Applications/iTerm.app",
  "com.mitchellh.ghostty": "/Applications/Ghostty.app",
  "net.kovidgoyal.kitty": "/Applications/kitty.app",
  [TERMINAL]: "/System/Applications/Utilities/Terminal.app",
};

function execOf(m: Mac): Exec {
  return async (file, args) => {
    m.calls.push({ file, args });
    if (file === "/usr/bin/env")
      return { stdout: `  501 ${START}\n${process.pid} Sun Dec 20 11:59:00 2026\n` };
    if (file === "tmux") {
      if (m.client === null) throw new Error("no server running");
      return { stdout: m.client };
    }
    if (file === "/bin/ps" && m.env.TMUX !== undefined) {
      // the session hangs below the tmux server; the client that shows it hangs below the app
      const server = `400 1 /usr/local/bin/tmux\n501 400 claude\n`;
      return { stdout: `${server}600 599 tmux\n599 1 ${APPS[m.app as string]}/Contents/MacOS/app\n` };
    }
    if (file === "/bin/ps") {
      const above = m.app === null ? "/usr/local/bin/tmux" : `${APPS[m.app]}/Contents/MacOS/app`;
      return { stdout: `400 1 ${above}\n501 400 claude\n` };
    }
    if (file === "/usr/bin/defaults") return { stdout: `${m.app}\n` };
    if (file === "/usr/bin/lsappinfo") {
      return { stdout: args[0] === "front" ? "ASN:0x0-0x1:\n" : `"CFBundleIdentifier"="${m.front}"\n` };
    }
    if (file === "/usr/sbin/ioreg") return { stdout: `  "HIDIdleTime" = ${m.idle}\n` };
    if (m.showFails) throw new Error("not allowed");
    return { stdout: "" };
  };
}

/** One run of the hook, as Claude Code starts it: the quick look first, then the rest. */
async function hook(m: Mac, input: Record<string, unknown>, now = NOW) {
  const env = { HOME: m.home, ...m.env };
  const first = gate(JSON.stringify({ session_id: "s1", ...input }), [], env);
  if ("silent" in first) return first;
  return runHook(first.event, loadConfig({ env, lenient: true }), {
    env,
    exec: execOf(m),
    now: () => now,
    sleep: async (wait) => {
      m.slept.push(wait);
      m.meanwhile();
    },
    log: (line) => m.log.push(line),
  });
}

const STOP = { hook_event_name: "Stop", background_tasks: [], session_crons: [] };
const FAILURE = { hook_event_name: "StopFailure", error: "rate_limit" };
const ASK = { hook_event_name: "Notification", notification_type: "permission_prompt", message: "SECRET" };
const SHELL = { id: "b1", type: "shell", status: "running", command: "SECRET" };

const DONE = { title: "shop is done", body: "It took 12 min. In Cursor." };
const WAITS = { title: "shop waits for you", body: "For your permission or an answer. In Cursor." };

interface Row {
  name: string;
  input: Record<string, unknown>;
  set?: (m: Mac) => void;
  want: { title: string; body: string } | string;
}

const waiting = (m: Mac) => session(m, { status: "waiting", statusUpdatedAt: ms("11:59") });
const startedBy = (via: string) => (m: Mac) => {
  const store = openStore(m.db);
  insertEvents(store, [
    { type: "started_by", tsUtc: at("09:00"), sessionId: "s1", payload: { parentSessionId: "s0", via } },
  ]);
  store.close();
};
const inTerminal = (app: string) => (m: Mac) => {
  m.app = app;
};

/** Two changes of one Mac, the first first. */
const both =
  (...changes: ((m: Mac) => void)[]) =>
  (m: Mac): void => {
    for (const change of changes) change(m);
  };

const TABLE: Row[] = [
  { name: "a turn that ended", input: STOP, want: DONE },
  { name: "a question for a permission", input: ASK, set: waiting, want: WAITS },
  {
    name: "a question of an MCP server",
    input: { ...ASK, notification_type: "elicitation_dialog" },
    set: waiting,
    want: WAITS,
  },
  {
    name: "a link of an MCP server to open",
    input: { ...ASK, notification_type: "elicitation_url_dialog" },
    set: waiting,
    want: WAITS,
  },
  { name: "the switch of done is off", input: STOP, set: (m) => off(m, "sessionDone"), want: "switched off" },
  { name: "the switch of asks is off", input: ASK, set: (m) => off(m, "sessionAsks"), want: "switched off" },
  { name: "a sub-agent", input: { ...STOP, agent_id: "a1" }, want: "a sub-agent" },
  {
    name: "a program's session",
    input: STOP,
    set: (m) => {
      m.env.CLAUDE_CODE_ENTRYPOINT = "sdk-cli";
    },
    want: "not a session a person works in",
  },
  {
    name: "a session of the desktop app",
    input: ASK,
    set: (m) => {
      m.env.CLAUDE_CODE_ENTRYPOINT = "claude-desktop";
    },
    want: "not a session a person works in",
  },
  {
    name: "any other notification",
    input: { ...ASK, notification_type: "idle_prompt" },
    want: "another kind of notification",
  },
  { name: "any other event", input: { hook_event_name: "SubagentStop" }, want: "another event" },
  { name: "the input names no session", input: { ...STOP, session_id: "../x" }, want: "no session" },
  {
    name: "the source of Claude Code is off",
    input: STOP,
    set: (m) => config(m, { sources: { claudeCode: { enabled: false } } }),
    want: "the source is off",
  },
  {
    name: "a sub-agent still runs beside",
    input: { ...STOP, background_tasks: [{ type: "subagent", status: "running" }] },
    want: "a task still runs",
  },
  {
    name: "a workflow that ended",
    input: { ...STOP, background_tasks: [{ type: "workflow", status: "completed" }] },
    want: DONE,
  },
  {
    name: "a monitor that runs",
    input: { ...STOP, background_tasks: [{ type: "monitor", status: "running" }] },
    want: DONE,
  },
  {
    name: "a background command that runs",
    input: { ...STOP, background_tasks: [SHELL] },
    want: { title: "shop is done", body: "It took 12 min. A background command still runs. In Cursor." },
  },
  {
    name: "under a minute",
    input: STOP,
    set: (m) => transcript(m, [turn("12:00")]),
    want: { title: "shop is done", body: "In Cursor." },
  },
  { name: "a cron", input: { ...STOP, session_crons: [{ id: "c1" }] }, want: "a wake-up is set" },
  {
    name: "an open wake-up",
    input: STOP,
    set: (m) =>
      transcript(m, [
        turn("11:48"),
        call("toolu_w", "ScheduleWakeup", "11:59"),
        result("toolu_w", "11:59", { scheduledFor: ms("13:00") }),
      ]),
    want: "a wake-up is set",
  },
  {
    name: "started by a program of another session",
    input: STOP,
    set: startedBy("subprocess"),
    want: "started by another session",
  },
  {
    name: "launched by another session",
    input: STOP,
    set: startedBy("launch"),
    want: "started by another session",
  },
  { name: "what follows a /clear", input: STOP, set: startedBy("clear"), want: DONE },
  {
    name: "a launched session that asks",
    input: ASK,
    set: both(startedBy("launch"), waiting),
    want: WAITS,
  },
  {
    name: "went on: busy again",
    input: STOP,
    set: (m) => (m.meanwhile = () => session(m, { status: "busy" })),
    want: "went on",
  },
  { name: "waits for the person", input: STOP, set: waiting, want: "went on" },
  {
    name: "gone",
    input: STOP,
    set: (m) => {
      m.meanwhile = () => rmSync(join(m.home, ".claude", "sessions", "501.json"));
    },
    want: "gone",
  },
  { name: "answered already when the hook looks", input: ASK, want: "not waiting any more" },
  {
    name: "the person is at the app",
    input: STOP,
    set: (m) => {
      m.front = CURSOR;
    },
    want: "the person is there",
  },
  {
    name: "the app is in front but nobody touched the Mac for 3 minutes",
    input: STOP,
    set: (m) => {
      m.front = CURSOR;
      m.idle = 180e9;
    },
    want: DONE,
  },
  {
    name: "iTerm2 speaks itself",
    input: STOP,
    set: inTerminal(ITERM),
    want: "Claude Code speaks there",
  },
  {
    name: "Ghostty speaks itself",
    input: ASK,
    set: both(inTerminal("com.mitchellh.ghostty"), waiting),
    want: "Claude Code speaks there",
  },
  {
    name: "Kitty speaks itself, also with a channel named",
    input: STOP,
    set: both(inTerminal("net.kovidgoyal.kitty"), (m) => settings(m, { preferredNotifChannel: "kitty" })),
    want: "Claude Code speaks there",
  },
  {
    name: "iTerm2 with Claude Code's notifications off",
    input: STOP,
    set: both(inTerminal(ITERM), (m) => settings(m, { preferredNotifChannel: "notifications_disabled" })),
    want: { title: "shop is done", body: "It took 12 min. In one of your iTerm windows." },
  },
  {
    name: "Ghostty with the bell alone",
    input: STOP,
    set: both(inTerminal("com.mitchellh.ghostty"), (m) =>
      settings(m, { preferredNotifChannel: "terminal_bell" }),
    ),
    want: { title: "shop is done", body: "It took 12 min. In one of your Ghostty windows." },
  },
  {
    name: "Terminal: only the app is known",
    input: STOP,
    set: inTerminal(TERMINAL),
    want: { title: "shop is done", body: "It took 12 min. In one of your Terminal windows." },
  },
  {
    name: "a session with no app",
    input: STOP,
    set: (m) => {
      m.app = null;
    },
    want: { title: "shop is done", body: "It took 12 min. It runs in the background." },
  },
  {
    name: "a session the history does not know yet is named by its folder",
    input: STOP,
    set: (m) => {
      rmSync(m.db);
      m.env.CLAUDE_PROJECT_DIR = "/work/new-app";
    },
    want: { title: "new-app is done", body: "It took 12 min. In Cursor." },
  },
  {
    name: "a session of which neither the history nor the folder is known",
    input: STOP,
    set: (m) => {
      rmSync(m.db);
      delete m.env.CLAUDE_PROJECT_DIR;
    },
    want: { title: "A session is done", body: "It took 12 min. In one of your Cursor windows." },
  },
  {
    name: "stopped by the usage limit",
    input: FAILURE,
    want: { title: "shop stopped", body: "Claude's usage limit is reached. In Cursor." },
  },
  ...["authentication_failed", "oauth_org_not_allowed", "cloud_credential_error"].map((error) => ({
    name: `stopped: ${error}`,
    input: { ...FAILURE, error },
    want: { title: "shop stopped", body: "Claude Code needs you to sign in. In Cursor." },
  })),
  {
    name: "stopped by anything else",
    input: { ...FAILURE, error: "SECRET words" },
    want: { title: "shop stopped", body: "The API gave an error. In Cursor." },
  },
  {
    name: "a session file this version does not know: done speaks without a time",
    input: STOP,
    set: (m) => session(m, { status: "dreaming" }),
    want: { title: "shop is done", body: "In Cursor." },
  },
  {
    name: "no list of sessions at all: asks speaks",
    input: ASK,
    set: (m) => rmSync(join(m.home, ".claude", "sessions"), { recursive: true }),
    want: WAITS,
  },
  {
    name: "the look failed and the switch is off",
    input: STOP,
    set: both(
      (m) => session(m, { status: "dreaming" }),
      (m) => off(m, "sessionDone"),
    ),
    want: "switched off",
  },
];

function config(m: Mac, more: Record<string, unknown>): void {
  writeFileSync(
    join(m.home, ".config", "corlecti-meter", "config.json"),
    JSON.stringify({ notify: { sessionDone: true, sessionAsks: true }, ...more }),
  );
}

function off(m: Mac, key: "sessionDone" | "sessionAsks"): void {
  config(m, { notify: { sessionDone: true, sessionAsks: true, [key]: false } });
}

test("of what Claude Code hands it the hook takes the named fields alone", () => {
  const home = mac().home;
  const input = {
    ...STOP,
    session_id: "s1",
    transcript_path: "/SECRET",
    cwd: "/SECRET",
    last_assistant_message: "SECRET",
    stop_hook_active: false,
    background_tasks: [SHELL],
    session_crons: [{ prompt: "SECRET" }],
  };
  assert.deepEqual(gate(JSON.stringify(input), [], { HOME: home }), {
    configPath: undefined,
    event: {
      kind: "done",
      sessionId: "s1",
      error: null,
      tasks: [{ type: "shell", status: "running" }],
      crons: 1,
    },
  });
});

for (const row of TABLE) {
  test(`the hook: ${row.name}`, async () => {
    const m = mac();
    row.set?.(m);
    const got = await hook(m, row.input);
    const shown = m.calls
      .filter(({ file }) => file === "/usr/bin/osascript")
      .map(({ args }) => args.slice(-2));
    if (typeof row.want === "string") {
      assert.deepEqual(got, { silent: row.want });
      assert.deepEqual(shown, []);
    } else {
      assert.deepEqual(got, { said: row.want });
      assert.deepEqual(shown, [[row.want.title, row.want.body]]);
    }
    assert.doesNotMatch(JSON.stringify([got, m.log]), /SECRET|toolu_|s1|\/work/);
  });
}

test("done waits 3 s before it looks, asks does not wait", async () => {
  const m = mac();
  await hook(m, STOP);
  assert.deepEqual(m.slept, [3000]);
  waiting(m);
  await hook(m, ASK);
  assert.deepEqual(m.slept, [3000]);
});

test("a run that is silent by its input starts no program", async () => {
  const m = mac();
  await hook(m, { ...STOP, session_crons: [{}] });
  await hook(m, { ...STOP, agent_id: "a1" });
  assert.deepEqual([m.calls, m.slept], [[], []]);
});

test("one prompt of the person is answered with done once; the next one again", async () => {
  const m = mac();
  assert.deepEqual(await hook(m, STOP), { said: DONE });
  assert.deepEqual(await hook(m, STOP), { silent: "said already" });
  transcript(m, [turn("11:48"), turn("11:59")]);
  assert.deepEqual(await hook(m, STOP), {
    said: { title: "shop is done", body: "It took 1 min. In Cursor." },
  });
});

test("after 'a background command still runs' it is said once more, when none runs any longer", async () => {
  const m = mac();
  const running = { ...STOP, background_tasks: [SHELL] };
  assert.ok("said" in (await hook(m, running)));
  assert.deepEqual(await hook(m, running), { silent: "said already" });
  assert.deepEqual(await hook(m, STOP), { said: DONE });
  assert.deepEqual(await hook(m, STOP), { silent: "said already" });
});

test("a turn that stopped on an error is said once, and takes nothing from the done that follows", async () => {
  const m = mac();
  assert.ok("said" in (await hook(m, FAILURE)));
  assert.deepEqual(await hook(m, FAILURE), { silent: "said already" });
  assert.deepEqual(await hook(m, STOP), { said: DONE });
});

test("one ask is said once: its wait is told by the time it began", async () => {
  const m = mac();
  waiting(m);
  assert.deepEqual(await hook(m, ASK), { said: WAITS });
  assert.deepEqual(await hook(m, ASK), { silent: "said already" });
  session(m, { status: "waiting", statusUpdatedAt: ms("12:00") });
  assert.deepEqual(await hook(m, ASK), { said: WAITS });
});

test("two hooks of one session at the same moment: one of them speaks", async () => {
  const m = mac();
  const both = await Promise.all([hook(m, STOP), hook(m, STOP)]);
  assert.equal(both.filter((got) => "said" in got).length, 1, JSON.stringify(both));
});

test("what the session has open when it speaks counts as said for the notice about waiting", async () => {
  const m = mac();
  transcript(m, [turn("11:48"), ...SERVER]);
  session(m, { status: "shell" });
  await hook(m, { ...STOP, background_tasks: [SHELL] });
  assert.deepEqual(
    lookAt(m.db, (reader) => readSaidWaits(reader as NonNullable<typeof reader>)),
    [{ key: "s1:toolu_1", at: NOW }],
  );
});

test("a history that another run holds: the notice is shown all the same, once, and nothing of it is kept", async () => {
  const m = mac();
  mkdirSync(dirname(m.db), { recursive: true });
  const held = new DatabaseSync(m.db);
  held.exec("BEGIN IMMEDIATE");
  try {
    assert.deepEqual(await hook(m, STOP), { said: DONE });
  } finally {
    held.exec("ROLLBACK");
    held.close();
  }
  assert.equal(m.calls.filter(({ file }) => file === "/usr/bin/osascript").length, 1);
  assert.deepEqual(m.log, ["the history is in use, so this notice is not remembered"]);
  assert.deepEqual(await hook(m, STOP), { said: DONE });
});

test("through Meter's own app a click goes back to the folder of the session: the notification carries a key alone", async () => {
  const m = mac();
  const resources = join(dirname(m.db), "app", "Corlecti Meter.app", "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, "CocoaAppletAppDelegate.scpt"), "");
  await hook(m, STOP);
  const [opened] = m.calls.filter(({ file }) => file === "/usr/bin/open");
  const [title, body, key] = (opened?.args ?? []).slice(-3);
  assert.deepEqual([title, body], [DONE.title, DONE.body]);
  assert.match(key ?? "", /^[0-9a-f]{16}$/);
  assert.deepEqual(
    lookAt(m.db, (reader) => readClickTarget(reader as NonNullable<typeof reader>, key as string, NOW)),
    { bundleId: CURSOR, folder: "/work/shop" },
  );
});

test("a notice that cannot be shown is one line of the log, and the menu and doctor learn of it", async () => {
  const m = mac();
  m.showFails = true;
  await hook(m, STOP);
  assert.deepEqual(m.log, ["the notice could not be shown"]);
  assert.deepEqual(
    lookAt(m.db, (reader) =>
      readNoticeProblems(reader as NonNullable<typeof reader>).map(({ kind }) => kind),
    ),
    ["show"],
  );
});

const saidWaits = (m: Mac) => lookAt(m.db, (reader) => readSaidWaits(reader as NonNullable<typeof reader>));

test("a session still busy after 3 s is looked at again every 5 s, and done is said once it has ended", async () => {
  const m = mac();
  m.meanwhile = () => session(m, { status: m.slept.length < 2 ? "busy" : "idle" });
  assert.deepEqual(await hook(m, STOP), { said: DONE });
  assert.deepEqual(m.slept, [3000, 5000]);
  assert.deepEqual(await hook(m, STOP), { silent: "said already" });
});

test("a busy session whose person began a new turn is left to that turn", async () => {
  const m = mac();
  m.meanwhile = () => {
    session(m, { status: "busy" });
    if (m.slept.length === 2) transcript(m, [turn("11:48"), turn("12:00")]);
  };
  assert.deepEqual(await hook(m, STOP), { silent: "went on" });
  assert.deepEqual(m.slept, [3000, 5000]);
});

test("a session that stays busy is given up after 5 minutes", async () => {
  const m = mac();
  m.meanwhile = () => session(m, { status: "busy" });
  assert.deepEqual(await hook(m, STOP), { silent: "went on" });
  assert.equal(m.slept.length, 61);
});

test("a busy session that ends while the hook looks is gone", async () => {
  const m = mac();
  m.meanwhile = () => {
    if (m.slept.length === 1) session(m, { status: "busy" });
    else rmSync(join(m.home, ".claude", "sessions", "501.json"), { force: true });
  };
  assert.deepEqual(await hook(m, STOP), { silent: "gone" });
});

test("a look that fails while the session is busy is tried again, not taken for an end", async () => {
  const m = mac();
  m.meanwhile = () => session(m, { status: ["busy", "dreaming", "idle"][m.slept.length - 1] });
  assert.deepEqual(await hook(m, STOP), { said: DONE });
  assert.deepEqual(m.slept, [3000, 5000, 5000]);
});

test("an approved command that then hangs still gets the notice about waiting", async () => {
  const m = mac();
  transcript(m, [turn("11:48"), call("toolu_1", "Bash", "11:59")]);
  waiting(m);
  assert.ok("said" in (await hook(m, ASK)));
  session(m, { status: "busy", statusUpdatedAt: ms("12:00") });
  const now = at("12:46");
  const claudeDir = join(m.home, ".claude");
  const look = await lookAtSessions({ claudeDir, exec: execOf(m), now, sessionId: "s1" });
  assert.ok(look.told);
  const waits = waitsOf(look, { now, afterMin: 45, workBelow: () => new Map() });
  assert.equal(dueWaits(waits, saidWaits(m), now).due.length, 1);
});

test("asks while the person is at the app is looked at every 15 s, and said once they are not there", async () => {
  const m = mac();
  waiting(m);
  m.front = CURSOR;
  m.idle = 100e9;
  m.meanwhile = () => {
    m.idle = 130e9;
  };
  assert.deepEqual(await hook(m, ASK), { said: WAITS });
  assert.deepEqual(m.slept, [15000]);
  assert.deepEqual(await hook(m, ASK), { silent: "said already" });
});

test("asks that the person answers at the app is never said", async () => {
  const m = mac();
  waiting(m);
  m.front = CURSOR;
  m.meanwhile = () => session(m, { status: "busy" });
  assert.deepEqual(await hook(m, ASK), { silent: "not waiting any more" });
  assert.deepEqual(m.slept, [15000]);
});

test("asks leaves a newer wait to the hook of that wait", async () => {
  const m = mac();
  waiting(m);
  m.front = CURSOR;
  m.meanwhile = () => session(m, { status: "waiting", statusUpdatedAt: ms("12:00") });
  assert.deepEqual(await hook(m, ASK), { silent: "not waiting any more" });
});

test("asks gives up after 9 minutes of a person at the app", async () => {
  const m = mac();
  waiting(m);
  m.front = CURSOR;
  assert.deepEqual(await hook(m, ASK), { silent: "the person is there" });
  assert.equal(m.slept.length, 36);
});

/** The session runs in a pane of tmux, in iTerm2, whose own address the environment still holds. */
function inTmux(m: Mac, app: string): void {
  m.app = app;
  m.env.TMUX = "/private/tmp/tmux-501/default,400,0";
  m.env.TMUX_PANE = "%3";
  m.env.ITERM_SESSION_ID = "w0t0p0:SECRET";
}

test("under tmux the app is that of the client which shows the pane, and Claude Code does not notify there", async () => {
  const m = mac();
  inTmux(m, ITERM);
  assert.deepEqual(await hook(m, STOP), {
    said: { title: "shop is done", body: "It took 12 min. In one of your iTerm windows." },
  });
  assert.deepEqual(
    m.calls.filter(({ file }) => file === "tmux").map(({ args }) => args),
    [["display-message", "-p", "-t", "%3", "#{client_pid}"]],
  );
});

test("through tmux only the app is known: a click takes neither a folder nor a terminal's address", async () => {
  for (const app of [CURSOR, ITERM]) {
    const m = mac();
    inTmux(m, app);
    const resources = join(dirname(m.db), "app", "Corlecti Meter.app", "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(resources, "CocoaAppletAppDelegate.scpt"), "");
    await hook(m, STOP);
    const [opened] = m.calls.filter(({ file }) => file === "/usr/bin/open");
    const key = (opened?.args ?? []).at(-1) as string;
    assert.deepEqual(
      lookAt(m.db, (reader) => readClickTarget(reader as NonNullable<typeof reader>, key, NOW)),
      { bundleId: app },
    );
  }
});

test("a tmux that fails or has no client gives no app", async () => {
  for (const client of [null, "", "\n"]) {
    const m = mac();
    inTmux(m, ITERM);
    m.client = client;
    assert.deepEqual(await hook(m, STOP), {
      said: { title: "shop is done", body: "It took 12 min. It runs in the background." },
    });
  }
});

test("the sessions are read in the folder CLAUDE_CONFIG_DIR names", async () => {
  const m = mac();
  const other = join(m.home, "claude-two");
  mkdirSync(other);
  for (const name of ["sessions", "projects"]) renameSync(join(m.home, ".claude", name), join(other, name));
  m.env.CLAUDE_CONFIG_DIR = other;
  assert.deepEqual(await hook(m, STOP), { said: DONE });
});
