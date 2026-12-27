import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError } from "../../src/config/index.js";
import { renderPlugin } from "../../src/service/plugin.js";
import { loadProgram } from "./plugin-program.js";
import { clickOf } from "./swiftbar-model.js";

// The menu's `Settings ›`, the fresher limit figures from the spool's last.json, the pace warning and the group headline.

const RED = " | color=#C0473D,#E08C82";
const GREY = " | color=#7A7570,#837E75";
const TEXT1 = " | color=#211F1B,#FAFAF7";
const TEXT3 = " | color=#5C574F,#A8A29A";
const program = loadProgram();

const SET =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" config set "$2" "$3" && "$0" "$1" status\' param3="/opt/meter/bin/node" param4="/opt/meter/Application Support/app/cli.js"';

const ALL_SHOWN = ["prompts", "requests", "tokens", "limits"];

/** The menu of a status file of 1 Dec 12:00 UTC, read at 12:05, with `extra` merged in and `spool` as last.json. */
function menu(extra: Record<string, unknown>, spool: unknown = null, show = ALL_SHOWN): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-12-01T12:00:00.000Z",
    timezone: "UTC",
    today: { cost_usd: 8 },
    last7: { cost_usd: 14 },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-12-01T12:00:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    display: {
      title: { metric: "cost", window: "today", second: null },
      windows: ["today"],
      show,
      tokens: "output",
    },
    warnings: [],
    ...extra,
  };
  const argv = [
    JSON.stringify(status),
    "2026-12-01T12:05:00Z",
    "501",
    "com.corlecti.meter",
    "10800",
    "1",
    "1",
    "/x/log",
    "",
    "",
    spool === null ? "" : JSON.stringify(spool),
  ];
  return program.run(argv).split("\n");
}

const LIMITS = {
  fetchedAt: "2026-12-01T12:00:00.000Z",
  windows: [
    { window: "five_hour", utilization: 12.4, resetsAt: "2026-12-01T15:00:00.000Z", source: "statusline" },
    { window: "seven_day", utilization: 63, resetsAt: "2026-12-04T12:00:00.000Z", source: "statusline" },
  ],
  problem: null,
  plan: "Max 5x",
  planOrigin: "claude_code",
};
/** 2026-12-04T12:00:00Z in epoch seconds: the 7-day reset of LIMITS */
const WEEK_RESET = Date.UTC(2026, 11, 4, 12) / 1000;
const TWO_TARGETS = [
  { name: "work", mapUrl: null, lastPublishAt: null, projects: [], projectsMode: "all", lastRun: null },
  {
    name: "public",
    enabled: false,
    mapUrl: null,
    lastPublishAt: null,
    projects: [],
    projectsMode: "list",
    lastRun: null,
  },
];
const RESETS = "2026-12-04T12:00:00.000Z";
const SHORT = {
  verdict: "short",
  text: "The weekly limit may run out on Thu 3 Dec in the evening",
  resetsAt: RESETS,
};

test("settings: the Settings submenu comes after Display", () => {
  const lines = menu({ limits: LIMITS, targets: TWO_TARGETS });
  const display = lines.indexOf("Display ›");
  const settings = lines.indexOf(`Settings ›${TEXT1}`);
  assert.ok(display >= 0 && settings > display, lines.join("\n"));
});

const ITEMS = [
  { key: "publish.work.tables.prompts", label: "Prompts by day", on: true, sent: true },
  { key: "publish.work.byHour", label: "Hours of the day", on: false, sent: false },
  { key: "publish.work.tables.limits", label: "Plan limits by week", on: true, sent: false },
];
const WITH_ITEMS = [{ ...TWO_TARGETS[0], items: ITEMS }, TWO_TARGETS[1]];

test("settings: each target is a submenu whose first row is its Publish to this board switch", () => {
  const lines = menu({ limits: LIMITS, targets: TWO_TARGETS });
  const at = lines.indexOf(`--work ›${TEXT1}`);
  assert.ok(at >= 0, lines.join("\n"));
  assert.equal(
    lines[at + 1],
    `----Publish to this board | checked=true ${SET} param5=publish.work.enabled param6=false terminal=false refresh=true`,
  );
  assert.ok(lines.includes(`--public ›${TEXT1}`));
  assert.ok(
    lines.includes(
      `----Publish to this board | ${SET} param5=publish.public.enabled param6=true terminal=false refresh=true`,
    ),
  );
});

test("settings: a file target's switch reads Write to this folder", () => {
  const lines = menu({
    targets: [{ ...TWO_TARGETS[0], name: "out", kind: "file" }],
  });
  assert.ok(lines.includes(`--out ›${TEXT1}`), lines.join("\n"));
  assert.ok(lines.some((l) => l.startsWith("----Write to this folder | checked=true ")));
});

test("settings: a table switch is checked when on and its click sets the key to the opposite", () => {
  const lines = menu({ targets: WITH_ITEMS });
  assert.ok(
    lines.includes(
      `----Prompts by day | checked=true ${SET} param5=publish.work.tables.prompts param6=false terminal=false refresh=true`,
    ),
    lines.join("\n"),
  );
  assert.ok(
    lines.includes(
      `----Hours of the day | ${SET} param5=publish.work.byHour param6=true terminal=false refresh=true`,
    ),
  );
});

test("settings: a switch that is on but not sent says (not sent) and stays clickable", () => {
  const lines = menu({ targets: WITH_ITEMS });
  assert.ok(
    lines.includes(
      `----Plan limits by week (not sent) | checked=true ${SET} param5=publish.work.tables.limits param6=false terminal=false refresh=true`,
    ),
    lines.join("\n"),
  );
});

test("settings: a key the plugin does not trust is a grey row with no click", () => {
  const lines = menu({
    targets: [
      {
        ...TWO_TARGETS[0],
        items: [
          { key: "limits.oauthUsage", label: "Odd", on: true, sent: true },
          { key: "publish.work.tables.nope; rm", label: "Odd two", on: false, sent: false },
        ],
      },
    ],
  });
  assert.ok(lines.includes(`----Odd${GREY} checked=true`), lines.join("\n"));
  assert.ok(lines.includes(`----Odd two${GREY}`));
  assert.ok(!lines.some((line) => line.includes("param5=limits.oauthUsage")));
});

test("settings: a target name the plugin does not trust gets no click", () => {
  const lines = menu({
    targets: [{ name: "Bad Name", mapUrl: null, lastPublishAt: null, projects: [], lastRun: null }],
  });
  assert.ok(lines.includes(`----Publish to this board${GREY} checked=true`), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("param5=publish.Bad")));
});

test("settings: without the program the switches are shown grey", () => {
  const status = JSON.stringify({
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-12-01T12:00:00.000Z",
    lastIngestAt: "2026-12-01T12:00:00.000Z",
    targets: WITH_ITEMS,
    warnings: [],
  });
  const lines = program
    .run([status, "2026-12-01T12:05:00Z", "501", "com.corlecti.meter", "10800", "0", "1", "/x/log"])
    .split("\n");
  assert.ok(lines.includes(`----Publish to this board${GREY} checked=true`), lines.join("\n"));
  assert.ok(lines.includes(`----Prompts by day${GREY} checked=true`));
  assert.ok(lines.includes(`--Run setup…${GREY}`));
});

test("settings: Send plan limits to boards follows limits.publish and its click sets that key", () => {
  const on = menu({ limits: { ...LIMITS, publish: true }, targets: TWO_TARGETS });
  assert.ok(
    on.includes(
      `--Send plan limits to boards | checked=true ${SET} param5=limits.publish param6=false terminal=false refresh=true`,
    ),
    on.join("\n"),
  );
  const off = menu({ limits: { ...LIMITS, publish: false }, targets: TWO_TARGETS });
  assert.ok(
    off.includes(
      `--Send plan limits to boards | ${SET} param5=limits.publish param6=true terminal=false refresh=true`,
    ),
  );
  const old = menu({ limits: LIMITS, targets: TWO_TARGETS });
  assert.ok(!old.some((line) => line.startsWith("--Send plan limits to boards")));
});

test("settings: the menu never offers the usage endpoint's switch", () => {
  const lines = menu({ limits: { ...LIMITS, publish: true }, targets: WITH_ITEMS });
  assert.ok(!lines.some((line) => /oauth|Experimental/i.test(line) && line.includes("bash=")));
});

test("settings: the Limits line names the source, the plan and where the plan came from", () => {
  const lines = menu({ limits: LIMITS });
  assert.ok(
    lines.includes(`--Limits: status line · plan Max 5x (from Claude Code)${TEXT3}`),
    lines.join("\n"),
  );
  const typed = menu({
    limits: {
      ...LIMITS,
      windows: [{ window: "seven_day", utilization: 40, resetsAt: null, source: "manual" }],
      plan: "Team",
      planOrigin: "user",
    },
  });
  assert.ok(typed.includes(`--Limits: typed · plan Team (set by you)${TEXT3}`), typed.join("\n"));
  const endpoint = menu({
    limits: {
      ...LIMITS,
      windows: [{ window: "seven_day", utilization: 40, resetsAt: null, source: "oauth" }],
    },
  });
  assert.ok(endpoint.includes(`--Limits: usage endpoint · plan Max 5x (from Claude Code)${TEXT3}`));
  const none = menu({ limits: { fetchedAt: null, windows: [], problem: null } });
  assert.ok(none.includes(`--Limits: no current reading${TEXT3}`), none.join("\n"));
});

test("settings: the Limits line says off when the module is off", () => {
  const lines = menu({});
  assert.ok(lines.includes(`--Limits: off${TEXT3}`), lines.join("\n"));
});

test("settings: Run setup opens a Terminal", () => {
  const lines = menu({});
  assert.ok(
    lines.includes(
      '--Run setup… | bash=/bin/sh param1=-c param2=\'"$0" "$1" setup\' param3="/opt/meter/bin/node" param4="/opt/meter/Application Support/app/cli.js" terminal=true',
    ),
    lines.join("\n"),
  );
});

test("settings: Open config.json only when status.json names a plain config path", () => {
  const path = "/Users/you/.config/corlecti-meter/config.json";
  const lines = menu({ configPath: path });
  assert.ok(
    lines.includes(`--Open config.json | bash=/usr/bin/open param1="${path}" terminal=false`),
    lines.join("\n"),
  );
  assert.ok(!menu({}).some((line) => line.startsWith("--Open config.json")));
  assert.ok(
    !menu({ configPath: '/tmp/a"b/config.json' }).some((line) => line.startsWith("--Open config.json")),
  );
  assert.ok(
    !menu({ configPath: "relative/config.json" }).some((line) => line.startsWith("--Open config.json")),
  );
});

test("settings: a newer last.json reading replaces the 7-day figure of status.json", () => {
  const lines = menu(
    { limits: LIMITS },
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 70, resets_at: WEEK_RESET } },
  );
  assert.ok(lines.includes("Plan limits: 7d 70% · 5h 12%"), lines.join("\n"));
});

test("settings: a newer last.json reading of the 5-hour window replaces it too", () => {
  const lines = menu(
    { limits: LIMITS },
    {
      five_hour: {
        at: "2026-12-01T12:04:00.000Z",
        used_pct: 30,
        resets_at: Date.UTC(2026, 11, 1, 15) / 1000,
      },
    },
  );
  assert.ok(lines.includes("Plan limits: 7d 63% · 5h 30%"), lines.join("\n"));
});

test("settings: a newer 5-hour reading of last.json keeps the 7-day figure's own age", () => {
  const lines = menu(
    { limits: { ...LIMITS, fetchedAt: "2026-12-01T09:00:00.000Z" } },
    {
      five_hour: {
        at: "2026-12-01T12:04:00.000Z",
        used_pct: 30,
        resets_at: Date.UTC(2026, 11, 1, 15) / 1000,
      },
    },
  );
  assert.ok(lines.includes(`Plan limits: 7d 63% (as of 3h ago) · 5h 30%${TEXT3}`), lines.join("\n"));
  assert.ok(lines.includes(`--Fetched 3h ago${TEXT3}`), lines.join("\n"));
});

test("settings: an older last.json reading does not replace status.json", () => {
  const lines = menu(
    { limits: LIMITS },
    { seven_day: { at: "2026-12-01T11:00:00.000Z", used_pct: 70, resets_at: WEEK_RESET } },
  );
  assert.ok(lines.includes("Plan limits: 7d 63% · 5h 12%"), lines.join("\n"));
});

test("settings: resets under a minute apart are one reset and keep the higher figure", () => {
  const lines = menu(
    { limits: LIMITS },
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 60, resets_at: WEEK_RESET + 30 } },
  );
  assert.ok(lines.includes("Plan limits: 7d 63% · 5h 12%"), lines.join("\n"));
});

test("settings: after a grant, a last.json figure 5 or more points above status.json is a stale session's, not taken", () => {
  const grants = [{ window: "seven_day", at: "2026-12-01T10:00:00.000Z", beforePct: 66, afterPct: 19 }];
  const lines = menu(
    { limits: { ...LIMITS, grants } },
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 70, resets_at: WEEK_RESET } },
  );
  assert.ok(lines.includes("Plan limits: 7d 63% · 5h 12%"), lines.join("\n"));
});

test("settings: after a grant, a last.json figure under 5 points above status.json is still taken", () => {
  const grants = [{ window: "seven_day", at: "2026-12-01T10:00:00.000Z", beforePct: 66, afterPct: 19 }];
  const lines = menu(
    { limits: { ...LIMITS, grants } },
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 65, resets_at: WEEK_RESET } },
  );
  assert.ok(lines.includes("Plan limits: 7d 65% · 5h 12%"), lines.join("\n"));
});

test("settings: a newer reading of another reset (it moved) replaces the figure", () => {
  const lines = menu(
    { limits: LIMITS },
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 2, resets_at: WEEK_RESET + 3 * 86400 } },
  );
  assert.ok(lines.includes("Plan limits: 7d 2% · 5h 12%"), lines.join("\n"));
});

test("settings: last.json is ignored while the limits module is off", () => {
  const lines = menu(
    {},
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 70, resets_at: WEEK_RESET } },
  );
  assert.ok(!lines.some((line) => line.startsWith("Plan limits")), lines.join("\n"));
});

test("settings: a week that may not last puts ⚠ beside the 7-day figure, not in the title, and says it in the words of status.json", () => {
  const lines = menu({ limits: { ...LIMITS, forecast: SHORT } });
  assert.equal(lines[0], "≈ $8 API today");
  assert.ok(lines.includes("Plan limits: 7d 63% ⚠ · 5h 12%"), lines.join("\n"));
  const at = lines.indexOf("Plan limits: 7d 63% ⚠ · 5h 12%");
  assert.equal(lines[at + 1], `--The weekly limit may run out on Thu 3 Dec in the evening${TEXT3}`);
});

test("settings: a week that will be close is one line and no ⚠; one that lasts, or a word this menu does not know, is no line", () => {
  const close = { verdict: "close", text: "The weekly limit: it will be close", resetsAt: RESETS };
  const lines = menu({ limits: { ...LIMITS, forecast: close } });
  const at = lines.indexOf("Plan limits: 7d 63% · 5h 12%");
  assert.equal(lines[at + 1], `--The weekly limit: it will be close${TEXT3}`);
  for (const forecast of [
    { verdict: "lasts", text: "The weekly limit should last until the reset", resetsAt: RESETS },
    { verdict: "later", text: "The weekly limit: a new word", resetsAt: RESETS },
    { verdict: "short", resetsAt: RESETS },
  ]) {
    const plain = menu({ limits: { ...LIMITS, forecast } });
    assert.ok(!plain.some((line) => /⚠|--The weekly limit/.test(line)), plain.join("\n"));
  }
  assert.ok(
    !menu({ limits: { ...LIMITS, forecast: close } }, null, ["prompts"]).some((l) => /Plan limits:/.test(l)),
  );
});

test("settings: no ⚠ when the shown 7-day reset is another one than the warning's", () => {
  const lines = menu(
    { limits: { ...LIMITS, forecast: SHORT } },
    { seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 2, resets_at: WEEK_RESET + 3 * 86400 } },
  );
  assert.ok(!lines.some((line) => line.includes("⚠")), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("may run out")));
});

test("settings: the ⚠ is shown even when Display hides the plan limits", () => {
  const lines = menu({ limits: { ...LIMITS, forecast: SHORT } }, null, ["prompts"]);
  assert.equal(lines[0], "≈ $8 API today");
  assert.ok(
    lines.some((line) => line.startsWith("Plan limits: 7d 63% ⚠")),
    lines.join("\n"),
  );
  assert.ok(lines.some((line) => line.startsWith("--The weekly limit may run out on Thu")));
});

test("settings: the group headline says Targets with a file target and Maps without", () => {
  const withFile = menu({
    targets: [
      { name: "work", mapUrl: null, lastPublishAt: null, projects: [], lastRun: null },
      { name: "files", kind: "file", mapUrl: null, lastPublishAt: null, projects: [], lastRun: null },
    ],
  });
  assert.ok(withFile.includes(`Targets · no sync yet${TEXT3}`), withFile.join("\n"));
  const mapsOnly = menu({ targets: TWO_TARGETS });
  assert.ok(mapsOnly.includes(`Maps · no sync yet${TEXT3}`), mapsOnly.join("\n"));
});

test("settings: a target that is off reads <name>: off", () => {
  const lines = menu({ targets: TWO_TARGETS });
  assert.ok(lines.includes(`--public: off${GREY}`), lines.join("\n"));
  assert.ok(!lines[0]?.endsWith(RED));
});

test("settings: Read plan limits and the notices are switches, and Send a test runs notify test", () => {
  const lines = menu({ limits: { ...LIMITS, notify: { fiveHour: true, week: false } } });
  const at = lines.findIndex((line) => line.startsWith("--Read plan limits"));
  const program = 'param3="/opt/meter/bin/node" param4="/opt/meter/Application Support/app/cli.js"';
  assert.deepEqual(lines.slice(at, at + 6), [
    `--Read plan limits | checked=true ${SET} param5=limits.enabled param6=false terminal=false refresh=true`,
    `--Notifications ›${TEXT1}`,
    `----Before the 5-hour limit ends | checked=true ${SET} param5=limits.notify.fiveHour param6=false terminal=false refresh=true`,
    // switching one on shows a test at once: macOS asks for its permission with the first notification
    `----Before the weekly limit ends | bash=/bin/sh param1=-c param2='"$0" "$1" config set "$2" "$3" && "$0" "$1" status && "$0" "$1" notify test' ${program} param5=limits.notify.week param6=true terminal=false refresh=true`,
    `----Send a test | bash=/bin/sh param1=-c param2='"$0" "$1" notify test' ${program} terminal=false`,
    `--Usage by product: in a terminal, meter config set limits.oauthUsage true${GREY}`,
  ]);
  assert.deepEqual(clickOf(lines[at + 4] ?? "")?.args.slice(0, 2), ["-c", '"$0" "$1" notify test']);
});

test("settings: the third notice is the 5-hour limit that burns fast, a switch like its neighbours", () => {
  const lines = menu({ limits: { ...LIMITS, notify: { fiveHour: true, week: true, speed: false } } });
  const at = lines.findIndex((line) => line.startsWith("----Before the weekly limit ends"));
  const program = 'param3="/opt/meter/bin/node" param4="/opt/meter/Application Support/app/cli.js"';
  assert.deepEqual(lines.slice(at + 1, at + 3), [
    `----When the 5-hour limit burns fast | bash=/bin/sh param1=-c param2='"$0" "$1" config set "$2" "$3" && "$0" "$1" status && "$0" "$1" notify test' ${program} param5=limits.notify.speed param6=true terminal=false refresh=true`,
    `----Send a test | bash=/bin/sh param1=-c param2='"$0" "$1" notify test' ${program} terminal=false`,
  ]);
  const on = menu({ limits: { ...LIMITS, notify: { fiveHour: false, week: false, speed: true } } });
  assert.ok(
    on.includes(
      `----When the 5-hour limit burns fast | checked=true ${SET} param5=limits.notify.speed param6=false terminal=false refresh=true`,
    ),
    on.join("\n"),
  );
});

test("settings: with the plan limits off only their own switch is there", () => {
  const lines = menu({});
  assert.ok(
    lines.includes(
      `--Read plan limits | ${SET} param5=limits.enabled param6=true terminal=false refresh=true`,
    ),
    lines.join("\n"),
  );
  assert.ok(!lines.some((line) => /Notifications|Usage by product/.test(line)));
});

test("settings: a status.json without the notices, or with odd ones, gets no switch for them", () => {
  assert.ok(!menu({ limits: LIMITS }).some((line) => line.includes("Notifications")));
  const odd = menu({ limits: { ...LIMITS, notify: { fiveHour: "yes", week: true } } });
  assert.ok(!odd.some((line) => line.includes("Notifications")));
  const oddSpeed = menu({ limits: { ...LIMITS, notify: { fiveHour: true, week: true, speed: "yes" } } });
  assert.ok(oddSpeed.some((line) => line.includes("Notifications")));
  assert.ok(!oddSpeed.some((line) => line.includes("burns fast")));
});

test("settings: the usage endpoint's setting is named by one grey row that cannot be clicked", () => {
  const fixtures = [
    menu({ limits: LIMITS, targets: TWO_TARGETS, configPath: "/Users/you/config.json" }),
    menu({ limits: { ...LIMITS, forecast: SHORT } }),
    menu({}),
  ];
  for (const lines of fixtures) {
    const naming = lines.filter((line) => /oauthUsage/.test(line));
    assert.deepEqual(
      naming.filter((line) => !line.startsWith("--Usage by product: ") || line.includes("bash=")),
      [],
    );
  }
});

const VALUES = {
  node: "/opt/meter/bin/node",
  cli: "/opt/meter/app/cli.js",
  status: "/opt/meter/status.json",
  label: "com.corlecti.meter",
  staleAfterSeconds: 10800,
  logPath: "/opt/meter/sync.err.log",
  lock: "/opt/meter/meter.lock",
};

test("settings: install fills __SPOOL__ with the path of last.json and refuses one the plugin cannot carry", () => {
  assert.equal(
    renderPlugin('SPOOL="__SPOOL__"', { ...VALUES, spool: "/opt/meter/spool/last.json" }),
    'SPOOL="/opt/meter/spool/last.json"',
  );
  assert.throws(
    () => renderPlugin('SPOOL="__SPOOL__"', { ...VALUES, spool: '/opt/a"b/last.json' }),
    (error: unknown) => error instanceof ConfigError && /spool path/.test(error.message),
  );
});

test("settings: the script reads last.json and hands it to the menu", {
  skip: process.platform !== "darwin",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-plugin-spool-"));
  mkdirSync(join(dir, "spool"));
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({
      schema: "corlecti-meter/status@1",
      generatedAt: "2026-12-01T12:00:00.000Z",
      timezone: "UTC",
      today: { cost_usd: 8 },
      last7: { cost_usd: 14 },
      last30: { cost_usd: 14 },
      lastIngestAt: "2026-12-01T12:00:00.000Z",
      rateLimit: null,
      valueMultiple: null,
      mapUrl: null,
      display: {
        title: { metric: "cost", window: "today", second: null },
        windows: ["today"],
        show: ALL_SHOWN,
        tokens: "output",
      },
      limits: LIMITS,
      warnings: [],
    }),
  );
  writeFileSync(
    join(dir, "spool", "last.json"),
    JSON.stringify({ seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 70, resets_at: WEEK_RESET } }),
  );
  const script = join(dir, "plugin.sh");
  writeFileSync(
    script,
    renderPlugin(readFileSync("swiftbar/corlecti-meter.1m.sh", "utf8"), {
      ...VALUES,
      status: join(dir, "status.json"),
      spool: join(dir, "spool", "last.json"),
    }),
  );
  const ran = spawnSync("/bin/bash", [script], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: dir, METER_NOW: "2026-12-01T12:05:00Z" },
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(ran.stdout.split("\n").includes("Plan limits: 7d 70% · 5h 12%"), ran.stdout);
  const overridden = spawnSync("/bin/bash", [script], {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: dir,
      METER_NOW: "2026-12-01T12:05:00Z",
      METER_SPOOL_FILE: join(dir, "none.json"),
    },
  });
  assert.ok(overridden.stdout.split("\n").includes("Plan limits: 7d 63% · 5h 12%"), overridden.stdout);
});

test("settings: the Publish to click parses into config set of that one key, then status", () => {
  const lines = menu({ targets: TWO_TARGETS });
  const row = lines.find((line) => line.startsWith("----Publish to this board |"));
  const click = clickOf(row ?? "");
  assert.ok(click !== null, row);
  assert.equal(click.bash, "/bin/sh");
  assert.deepEqual(click.args, [
    "-c",
    '"$0" "$1" config set "$2" "$3" && "$0" "$1" status',
    "/opt/meter/bin/node",
    "/opt/meter/Application Support/app/cli.js",
    "publish.work.enabled",
    "false",
  ]);
});

test("settings: every config set of the menu names a key of the closed list: the reading rhythm, the plan limits, the notices, a publish or a table switch", () => {
  const items = [
    ...ITEMS,
    { key: "limits.oauthUsage", label: "Usage endpoint", on: false, sent: false },
    { key: "publish.work.projects", label: "Projects", on: false, sent: false },
    { key: "publish.public.byHour", label: "Another target", on: false, sent: false },
  ];
  const lines = menu({
    rhythm: RHYTHM,
    limits: { ...LIMITS, publish: false, notify: { fiveHour: true, week: false, speed: false, back: false } },
    notify: {
      asleepMinutes: null,
      sessionDone: true,
      sessionAsks: false,
      cacheExpires: false,
      hooks: "installed",
    },
    targets: [{ ...TWO_TARGETS[0], items }],
  });
  const keys = lines.flatMap((line) =>
    line.includes(' config set "$2" "$3"') ? [line.match(/ param5=(\S+)/)?.[1]] : [],
  );
  assert.deepEqual(keys, [
    "service.intervalSeconds",
    "service.intervalSeconds",
    "service.intervalSeconds",
    "service.intervalSeconds",
    "limits.enabled",
    "limits.notify.fiveHour",
    "limits.notify.week",
    "limits.notify.speed",
    "limits.notify.back",
    "notify.sessionDone",
    "notify.sessionAsks",
    "notify.cacheExpires",
    "notify.asleepMinutes",
    "publish.work.enabled",
    "publish.work.tables.prompts",
    "publish.work.byHour",
    "publish.work.tables.limits",
    "limits.publish",
  ]);
});

const NO_BOARD = [
  {
    name: "default",
    board: false,
    mapUrl: null,
    lastPublishAt: null,
    projects: [{ name: "my-app", cost30: 12, on: true }],
    projectsMode: "all",
    lastRun: null,
    items: [{ key: "publish.default.tables.prompts", label: "Prompts by day", on: true, sent: false }],
  },
];

test("settings: a target without a board has no Publish to this board row and no table switch, only one grey line", () => {
  const lines = menu({ limits: { ...LIMITS, publish: false }, targets: NO_BOARD });
  const at = lines.findIndex((line) => line.startsWith("--Usage by product: "));
  assert.equal(lines[at + 1], `--No board configured: the figures stay on this Mac${GREY}`, lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("Publish to this board")));
  assert.ok(!lines.some((line) => line.includes("Prompts by day")));
  assert.ok(!lines.some((line) => line.includes("Send plan limits to boards")));
  assert.ok(lines.some((line) => line.startsWith("--Run setup… | ")));
});

test("settings: a target without a board makes no Maps group; the ingest age stands alone", () => {
  const lines = menu({ targets: NO_BOARD });
  assert.ok(!lines.some((line) => line.startsWith("Maps · ")), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("publishes all projects")));
  assert.ok(!lines.some((line) => line.includes("my-app")));
  assert.ok(lines.includes(`Last read: 5m ago${TEXT3}`));
});

test("no logs ever: the title is not red and one grey line says what to do", () => {
  const lines = menu({ lastIngestAt: null, noLogs: true, targets: NO_BOARD });
  assert.ok(!(lines[0] ?? "").includes("color="), lines[0]);
  assert.equal(
    lines[2],
    `No Claude Code logs yet: use Claude Code once, then Sync now${GREY}`,
    lines.join("\n"),
  );
  assert.ok(!lines.some((line) => line.includes("Last read")));
});

test("no logs ever does not hide a dead job: a stale file stays red", () => {
  const lines = menu({
    generatedAt: "2026-12-01T06:00:00.000Z",
    lastIngestAt: null,
    noLogs: true,
    targets: NO_BOARD,
  });
  assert.ok((lines[0] ?? "").endsWith(RED), lines[0]);
});

const RHYTHM = { readSeconds: 900, publishSeconds: 3600, readLateSeconds: 3600, publishLateSeconds: 10800 };

test("settings: how often new logs are read is one click among four, the present one checked", () => {
  const lines = menu({ targets: TWO_TARGETS, rhythm: RHYTHM });
  const at = lines.indexOf(`--Read new logs: every 15 minutes ›${TEXT1}`);
  assert.deepEqual(lines.slice(at + 1, at + 6), [
    `----Every 5 minutes | ${SET} param5=service.intervalSeconds param6=300 terminal=false refresh=true`,
    `----Every 15 minutes | checked=true ${SET} param5=service.intervalSeconds param6=900 terminal=false refresh=true`,
    `----Every 30 minutes | ${SET} param5=service.intervalSeconds param6=1800 terminal=false refresh=true`,
    `----Every hour | ${SET} param5=service.intervalSeconds param6=3600 terminal=false refresh=true`,
    `----Boards get them every hour${GREY}`,
  ]);
});

test("settings: a rhythm typed in config.json is shown as it is, and no board means no line about boards", () => {
  const lines = menu({ targets: NO_BOARD, rhythm: { ...RHYTHM, readSeconds: 420 } });
  assert.ok(lines.includes(`----Every 7 minutes (config.json)${GREY} checked=true`), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("Boards get them")));
});

test("settings: a status.json without a rhythm (an older build) shows no such row", () => {
  assert.ok(!menu({ targets: TWO_TARGETS }).some((line) => line.includes("Read new logs")));
});

test("a last publish two hours old is not late while the boards get the figures every hour", () => {
  const lastRun = { at: "2026-12-01T10:05:00.000Z", outcome: "ok" };
  const fine = menu({ targets: [{ ...TWO_TARGETS[0], lastRun }], rhythm: RHYTHM });
  assert.ok(!fine[0]?.includes("#C0473D"), fine[0]);
  const late = menu({
    targets: [{ ...TWO_TARGETS[0], lastRun }],
    rhythm: { ...RHYTHM, publishLateSeconds: 3600 },
  });
  assert.ok(late[0]?.includes("#C0473D"), late[0]);
});
