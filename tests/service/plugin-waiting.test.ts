import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProgram } from "./plugin-program.js";

// The menu's grey rows about sessions that wait, and the switch of their notice. status.json is of 14:30 UTC on 20 Dec, the
// menu is drawn a minute later.

const GREY = " | color=#7A7570,#837E75";
const RED = " | color=#C0473D,#E08C82";
const TEXT1 = " | color=#211F1B,#FAFAF7";
const PROGRAM = 'param3="/opt/meter/bin/node" param4="/opt/meter/Application Support/app/cli.js"';
const program = loadProgram();

function menu(extra: Record<string, unknown>, now = "2026-12-20T14:31:00Z", log: string[] = []): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-12-20T14:30:00.000Z",
    timezone: "UTC",
    today: { cost_usd: 8 },
    last7: { cost_usd: 14 },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-12-20T14:30:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    warnings: [],
    ...extra,
  };
  const argv = [
    JSON.stringify(status),
    now,
    "501",
    "com.corlecti.meter",
    "10800",
    "1",
    "1",
    "/x/log",
    ...log,
  ];
  return program.run(argv).split("\n");
}

const wait = (over: Record<string, unknown> = {}) => ({
  project: "my-app",
  kind: "command",
  inSubAgent: false,
  openedAt: "2026-12-20T14:05:00.000Z",
  since: "2026-12-20T14:05:00.000Z",
  certainty: "waits",
  until: null,
  ...over,
});

/** The rows about sessions, without their colour; every one of them must be grey and have no click. */
function rows(sessions: unknown, more: Record<string, unknown> = {}, now?: string): string[] {
  const found = menu({ waiting: { afterMinutes: 45, sessions }, ...more }, now).filter((line) =>
    /^(Waiting|Quiet|and \d+ more)/.test(line),
  );
  assert.ok(
    found.every((line) => line.endsWith(GREY)),
    found.join("\n"),
  );
  return found.map((line) => line.slice(0, -GREY.length));
}

test("a row says for which project, for what and since when", () => {
  assert.deepEqual(
    rows([
      wait(),
      wait({ kind: "tool" }),
      wait({ kind: "wakeup", until: "2026-12-20T15:20:00.000Z" }),
      wait({ kind: "background_command", certainty: "runs" }),
    ]),
    [
      "Waiting since 14:05: my-app, a command",
      "Waiting since 14:05: my-app, a tool",
      "Waiting until 15:20: my-app",
      "Quiet since 14:05: my-app, a background command still runs",
    ],
  );
});

test("the time is the one of the config's zone, and another day is said", () => {
  assert.deepEqual(rows([wait()], { timezone: "Europe/Warsaw" }), ["Waiting since 15:05: my-app, a command"]);
  assert.deepEqual(rows([wait({ since: "2026-12-19T22:10:00.000Z" })]), [
    "Waiting since 19 Dec 22:10: my-app, a command",
  ]);
});

test("a session the history does not know has no name, and a name cannot change the row", () => {
  assert.deepEqual(rows([wait({ project: null })]), ["Waiting since 14:05: A session, a command"]);
  assert.deepEqual(rows([wait({ project: "a | bash=/bin/x\nb" })]), [
    "Waiting since 14:05: a ¦ bash=/bin/x b, a command",
  ]);
});

test("five rows at most, and how many more there are", () => {
  const six = Array.from({ length: 7 }, (_, i) => wait({ project: `p${i}` }));
  assert.deepEqual(rows(six).slice(4), ["Waiting since 14:05: p4, a command", "and 2 more"]);
  assert.equal(rows(six.slice(0, 5)).length, 5);
});

test("a kind this menu does not know, or a time that is none, leaves the row out", () => {
  assert.deepEqual(
    rows([
      wait({ kind: "dream" }),
      wait({ kind: "toString" }),
      wait({ since: "soon" }),
      wait({ since: null }),
      wait({ kind: "wakeup", until: null }),
      null,
      "x",
      wait({ project: "good" }),
    ]),
    ["Waiting since 14:05: good, a command"],
  );
});

test("a file without the list, with an empty or an odd one has no row", () => {
  for (const waiting of [undefined, null, [], { sessions: [] }, { sessions: "x" }, "x"]) {
    assert.ok(!menu({ waiting }).some((line) => /^(Waiting|Quiet)/.test(line)));
  }
});

test("a late status.json has no such row: nobody knows whether the session still waits", () => {
  assert.equal(rows([wait()]).length, 1);
  assert.deepEqual(rows([wait()], {}, "2026-12-20T18:00:00Z"), []);
});

test("a wait is not red, and stands under the computers that were not reached", () => {
  const lines = menu({
    waiting: { afterMinutes: 45, sessions: [wait()] },
    remotes: [{ label: "workstation", since: "2026-12-20T08:05:00.000Z" }],
  });
  assert.equal(lines[0]?.endsWith(RED), false);
  const at = lines.findIndex((line) => line.startsWith("workstation: not reached"));
  assert.match(lines[at + 1] ?? "", /^Waiting since 14:05/);
});

// the switch

const LIMITS = { fetchedAt: null, windows: [], problem: null };

test("with the plan limits off, Notifications has the switch of the waiting sessions alone, and a test", () => {
  const lines = menu({ notify: { asleepMinutes: null } });
  const at = lines.indexOf(`--Notifications ›${TEXT1}`);
  assert.deepEqual(lines.slice(at + 1, at + 4), [
    `----When an agent has waited for 45 min | bash=/bin/sh param1=-c param2='"$0" "$1" config set "$2" "$3" && "$0" "$1" status && "$0" "$1" notify test' ${PROGRAM} param5=notify.asleepMinutes param6=45 terminal=false refresh=true`,
    `----Send a test | bash=/bin/sh param1=-c param2='"$0" "$1" notify test' ${PROGRAM} terminal=false`,
    `--Limits: off | color=#5C574F,#A8A29A`,
  ]);
});

test("the row names the number that is set, and a click turns it off", () => {
  const lines = menu({ notify: { asleepMinutes: 20 } });
  assert.ok(
    lines.includes(
      `----When an agent has waited for 20 min | checked=true bash=/bin/sh param1=-c param2='"$0" "$1" config set "$2" "$3" && "$0" "$1" status' ${PROGRAM} param5=notify.asleepMinutes param6=null terminal=false refresh=true`,
    ),
    lines.join("\n"),
  );
});

test("with the plan limits on it stands under their switches, before the test", () => {
  const notify = { fiveHour: true, week: true, speed: true };
  const lines = menu({ limits: { ...LIMITS, notify }, notify: { asleepMinutes: 45 } });
  const at = lines.indexOf(`--Notifications ›${TEXT1}`);
  assert.deepEqual(
    lines.slice(at + 1, at + 6).map((line) => line.split(" | ")[0]),
    [
      "----Before the 5-hour limit ends",
      "----Before the weekly limit ends",
      "----When the 5-hour limit burns fast",
      "----When an agent has waited for 45 min",
      "----Send a test",
    ],
  );
});

test("a number that is none gives no switch", () => {
  for (const notify of [
    undefined,
    null,
    {},
    { asleepMinutes: "45" },
    { asleepMinutes: -1 },
    { asleepMinutes: 4.5 },
  ]) {
    assert.ok(!menu({ notify }).some((line) => line.includes("Notifications")), JSON.stringify(notify));
  }
});

test("notifications that do not come are a red line with the command for it, and none while they work", () => {
  const problem = { reason: "the last one could not be shown", since: "2026-12-20T12:05:00.000Z" };
  const lines = menu({ notify: { asleepMinutes: 45, problem } });
  const at = lines.indexOf(`Notifications do not come: the last one could not be shown${RED}`);
  assert.ok(at > 0);
  assert.match(lines[at + 1] ?? "", /^--Since 20 Dec 12:05\. What to do: meter doctor/);
  assert.equal(
    menu({ notify: { asleepMinutes: 45 } })
      .join("\n")
      .includes("do not come"),
    false,
  );
  assert.equal(menu({}).join("\n").includes("do not come"), false);
});

// the session notices and the two notices beside them

const SESSION = { asleepMinutes: 45, sessionDone: false, sessionAsks: true, cacheExpires: false };

/** The rows of `Notifications ›` without their clicks and colours. */
function notificationRows(lines: string[]): string[] {
  const at = lines.indexOf(`--Notifications ›${TEXT1}`);
  assert.ok(at >= 0, lines.join("\n"));
  const rows: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith("----")) break;
    rows.push(line.split(" | ")[0] as string);
  }
  return rows;
}

const allOn = (notify: Record<string, unknown>) =>
  menu({
    limits: { ...LIMITS, notify: { fiveHour: true, week: true, speed: true, back: false } },
    notify,
  });

test("the menu words follow the notices", () => {
  assert.deepEqual(notificationRows(allOn({ ...SESSION, hooks: "installed" })), [
    "----Before the 5-hour limit ends",
    "----Before the weekly limit ends",
    "----When the 5-hour limit burns fast",
    "----When a used-up limit is back",
    "----When a session is done",
    "----When a session waits for you",
    "----When the cache of a session expires",
    "----When an agent has waited for 45 min",
    "----Send a test",
  ]);
});

test("each of the new switches writes its own key", () => {
  const lines = allOn({ ...SESSION, hooks: "by hand" });
  for (const [label, key, value] of [
    ["When a used-up limit is back", "limits.notify.back", "true"],
    ["When a session is done", "notify.sessionDone", "true"],
    ["When a session waits for you", "notify.sessionAsks", "false"],
    ["When the cache of a session expires", "notify.cacheExpires", "true"],
  ]) {
    const row = lines.find((line) => line.startsWith(`----${label} | `));
    assert.ok(row?.includes(`param5=${key} param6=${value} `), `${label}: ${row}`);
  }
});

test("without the hooks the two session rows are one grey row that names the command", () => {
  for (const hooks of ["not installed", "the hook of Stop is gone: run meter hooks install"]) {
    const rows = notificationRows(allOn({ ...SESSION, hooks }));
    assert.ok(
      allOn({ ...SESSION, hooks }).includes(
        `----Session done or waiting: in a terminal, meter hooks install${GREY}`,
      ),
      rows.join("\n"),
    );
    assert.ok(!rows.some((row) => /When a session/.test(row)), hooks);
  }
  assert.ok(
    allOn({ ...SESSION, hooks: "switched off" }).includes(
      `----Session done or waiting: the hooks of Claude Code are switched off (disableAllHooks)${GREY}`,
    ),
  );
});

test("an older status.json has none of these rows", () => {
  const lines = menu({
    limits: { ...LIMITS, notify: { fiveHour: true, week: true, speed: true } },
    notify: { asleepMinutes: 45 },
  });
  assert.ok(!lines.some((line) => /used-up|a session|cache of/.test(line)), lines.join("\n"));
  // the switches without the word of the hooks: nothing to say about them
  assert.ok(!allOn(SESSION).some((line) => /When a session|Session done/.test(line)));
});

test("with the plan limits off the session rows and the cache row are still there", () => {
  assert.deepEqual(notificationRows(menu({ notify: { ...SESSION, hooks: "installed" } })), [
    "----When a session is done",
    "----When a session waits for you",
    "----When the cache of a session expires",
    "----When an agent has waited for 45 min",
    "----Send a test",
  ]);
});
