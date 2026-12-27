import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SYNC_REQUEST_FILE } from "../../src/cli/sync.js";
import { renderPlugin, withProgram } from "../../src/service/plugin.js";
import { shellCommand, clickOf as swiftBarClick } from "./swiftbar-model.js";

// The plugin script runs here the way SwiftBar runs it: `bash plugin.sh`, once per refresh, with a bare PATH. The macOS
// JavaScript runner it uses exists on darwin only. What SwiftBar does with the lines it prints is the owner's check.
const onMac = { skip: process.platform !== "darwin" };

// The Corlecti pairs (light,dark) of the menu: primary text, detail text and danger.
const T1 = " | color=#211F1B,#FAFAF7";
const T4 = " | color=#7A7570,#837E75";
const T3 = " | color=#5C574F,#A8A29A";
const DANGER = " | color=#C0473D,#E08C82";

// the script with the menu's program in it, as install writes it but for the placeholders
const TEMPLATE = withProgram(readFileSync("swiftbar/corlecti-meter.1m.sh", "utf8"));
const NOW = "2026-10-09T12:00:00Z";
const UID = process.getuid?.() ?? 0;
// the installed program and app copy the plugin looks for (it only checks that they are there): real files, made once
const ROOT = mkdtempSync(join(tmpdir(), "meter-installed-"));
const NODE = join(ROOT, "bin", "node");
const CLI = join(ROOT, "Application Support", "app", "cli.js");
const LOG = join(ROOT, "Logs", "sync.err.log");
// the click of "Sync now": a request beside the lock (the job's next run is the full sync), then the job is started
const SYNC_RUN = `Sync now | bash=/bin/sh param1=-c param2='/usr/bin/touch "$0" && /bin/launchctl kickstart "$1"' param3="${ROOT}/sync-now" param4=gui/${UID}/com.corlecti.meter terminal=false refresh=true`;
mkdirSync(join(ROOT, "bin"), { recursive: true });
mkdirSync(join(ROOT, "Application Support", "app"), { recursive: true });
writeFileSync(NODE, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
writeFileSync(CLI, "// the app copy\n");

interface Shown {
  out: string;
  lines: string[];
  title: string;
  dir: string;
}

/** The plugin as `meter install` writes it (node = `nodePath`), run on a status file. `file: null` = no such file. */
function show(options: {
  status: string | null;
  nodePath?: string;
  cliPath?: string;
  env?: Record<string, string>;
  /** seconds after which the plugin calls a status.json stale (the installed value is 3 x the job interval) */
  staleAfter?: number;
  /** the content of the job's error log (the file is removed when this is left out) */
  log?: string;
  /** the modification time of the log (default: now) */
  logTime?: Date;
  /** the log is a fresh symlink to a real file with this modification time */
  logTargetTime?: Date;
  /** a last change to the rendered script, to test what a damaged install does */
  rewrite?: (script: string) => string;
}): Shown {
  const dir = mkdtempSync(join(tmpdir(), "meter-plugin-"));
  const script = join(dir, "plugin.sh");
  const rendered = renderPlugin(TEMPLATE, {
    node: options.nodePath ?? NODE,
    cli: options.cliPath ?? CLI,
    status: join(dir, "installed-status.json"),
    label: "com.corlecti.meter",
    staleAfterSeconds: options.staleAfter ?? 10800,
    logPath: LOG,
    spool: join(dir, "spool", "last.json"),
    lock: join(ROOT, "meter.lock"),
  });
  rmSync(LOG, { force: true });
  if (options.log !== undefined) {
    mkdirSync(join(ROOT, "Logs"), { recursive: true });
    if (options.logTargetTime === undefined) {
      writeFileSync(LOG, options.log);
      if (options.logTime !== undefined) utimesSync(LOG, options.logTime, options.logTime);
    } else {
      const target = join(ROOT, "Logs", "target.log");
      writeFileSync(target, options.log);
      utimesSync(target, options.logTargetTime, options.logTargetTime);
      symlinkSync(target, LOG);
    }
  }
  writeFileSync(script, options.rewrite === undefined ? rendered : options.rewrite(rendered));
  const ran = spawnSync("/bin/bash", [script], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: dir,
      METER_NOW: NOW,
      METER_STATUS_FILE: options.status ?? join(dir, "no-such-status.json"),
      ...options.env,
    },
  });
  assert.equal(ran.status, 0, ran.stderr);
  const lines = ran.stdout.split("\n").filter((line) => line !== "");
  return { out: ran.stdout, lines, title: lines[0] ?? "", dir };
}

/** The lines above the Menu bar submenu, whose rows are also at depth ---- and carry clicks; the project rows are all above it. */
const beforeDisplay = (lines: string[]): string[] =>
  lines.includes("Menu bar ›") ? lines.slice(0, lines.indexOf("Menu bar ›")) : lines;

const fixture = (name: string): string => resolve("tests/fixtures/status", name);
const read = (name: string): Record<string, unknown> => JSON.parse(readFileSync(fixture(name), "utf8"));

/** A status file written from a fixture with changes applied. */
function variant(name: string, change: (status: Record<string, unknown>) => void): string {
  const status = read(name);
  change(status);
  const path = join(mkdtempSync(join(tmpdir(), "meter-status-")), "status.json");
  writeFileSync(path, JSON.stringify(status));
  return path;
}

test("title shows ≈ $12 API today", onMac, () => {
  const menu = show({ status: fixture("ok.json") });
  assert.equal(menu.title, "≈ $12 API today");
  assert.equal(menu.lines[1], "---");
});

test("the dropdown shows 7 days, 30 days, value multiple, rate limit and the ingest age", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  assert.ok(menu.lines.includes(`Last 7 days · ≈ $80.12 API${T1}`), menu.out);
  assert.ok(menu.lines.includes(`Last 30 days · ≈ $300.00 API${T1}`));
  assert.ok(menu.lines.includes(`Value multiple (30 days): 3.5×${T3}`));
  assert.ok(menu.lines.includes(`Rate limit: 2 hits in 7 days, last 3h ago, resets in 2h${T3}`));
  assert.ok(menu.lines.includes(`--Last read: 2h ago${T3}`));
});

test("no hint lines: no rate limit, no value multiple, nothing about n/a plans", onMac, () => {
  const quiet = show({ status: variant("ok.json", (s) => (s.valueMultiple = null)) });
  assert.ok(!quiet.out.includes("Rate limit"), quiet.out);
  assert.ok(!quiet.out.includes("Value multiple"), quiet.out);
  assert.ok(!quiet.out.includes("planPriceUsd"), quiet.out);
});

test("every line without an action carries an explicit colour pair", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  const bare = menu.lines.filter(
    (line) =>
      line !== "---" && !line.includes("bash=") && !line.includes("href=") && !line.includes("color="),
  );
  // only the title and the submenu parent (Projects on …) are enabled items and stay uncoloured
  // The Display submenu parents are enabled items as well
  assert.deepEqual(
    bare,
    [
      "≈ $12 API today",
      "--Projects on public",
      "Menu bar ›",
      "--Second figure ›",
      "Display ›",
      "--Show ›",
      "--Tokens ›",
    ],
    menu.out,
  );
});

test("a change of the system's theme changes every coloured line, so SwiftBar draws it again", onMac, () => {
  const status = fixture("rich.json");
  const light = show({ status, env: { OS_APPEARANCE: "Light" } }).lines;
  const dark = show({ status, env: { OS_APPEARANCE: "Dark" } }).lines;
  assert.ok(light.some((line) => line.endsWith(" | color=#211F1B")));
  assert.ok(dark.some((line) => line.endsWith(" | color=#FAFAF7")));
  for (const [i, line] of light.entries()) {
    assert.doesNotMatch(line, /color=#\w+,#/);
    assert.doesNotMatch(dark[i] as string, /color=#\w+,#/);
    if (line.includes("color=")) assert.notEqual(line, dark[i]);
  }
});

test("thousands separators in money: $2,272.91 in a headline, ≈ $17,105 API in the title", onMac, () => {
  const status = variant("ok.json", (s) => {
    (s.today as { cost_usd: number }).cost_usd = 17104.67;
    (s.last7 as { cost_usd: number }).cost_usd = 2272.91;
  });
  const menu = show({ status });
  assert.equal(menu.title, "≈ $17,105 API today");
  assert.equal(menu.lines[2], `Today · ≈ $17,104.67 API${T1}`);
  assert.equal(menu.lines[5], `Last 7 days · ≈ $2,272.91 API${T1}`);
});

const DETAIL = (text: string): string => `${text}${T4}`;

test("the dropdown groups the windows by weight, then one Maps group", onMac, () => {
  const menu = show({ status: fixture("ok.json") });
  assert.deepEqual(menu.lines.slice(0, 17), [
    "≈ $12 API today",
    "---",
    `Today · ≈ $12.34 API${T1}`,
    DETAIL("6 prompts · 40 requests · output ≥ 850K tokens"),
    "---",
    `Last 7 days · ≈ $80.12 API${T1}`,
    DETAIL("40 prompts · 300 requests · output ≥ 1.2M tokens"),
    "---",
    `Last 30 days · ≈ $300.00 API${T1}`,
    DETAIL("160 prompts · 1,200 requests · output ≥ 12.0M tokens"),
    `Value multiple (30 days): 3.5×${T3}`,
    "---",
    `Maps · synced 1h ago${T3}`,
    `--Last read: 2h ago${T3}`,
    `--default: ok 1h ago${T3}`,
    "--Open map | href=https://map.example.test/board/board-a",
    "--Projects on default",
  ]);
  assert.equal(menu.lines[menu.lines.indexOf("Menu bar ›") - 1], "---");
});

test("a present but empty targets list still shows the healthy last ingest", onMac, () => {
  const menu = show({ status: variant("ok.json", (s) => (s.targets = [])) });
  const ingest = menu.lines.indexOf(`Last read: 2h ago${T3}`);
  assert.ok(ingest > 0, menu.out);
  assert.equal(menu.lines[ingest - 1], "---");
  assert.equal(menu.lines[ingest + 1], "---");
  assert.equal(menu.lines[ingest + 2], "Menu bar ›", menu.out);
});

test(
  "a project name with leading hyphens is shown with minus signs at depth ----, greyed, no new level",
  onMac,
  () => {
    const status = variant("all-target.json", (s) => {
      (s.targets as { projects: unknown }[])[0] = {
        ...(s.targets as object[])[0],
        projects: [{ name: "--y", cost30: 1, on: false }],
      } as never;
    });
    const menu = show({ status });
    assert.ok(menu.lines.includes(`----\u2212\u2212y \u00b7 $1.00${T4}`), menu.out);
    assert.equal(menu.lines.filter((line) => line.startsWith("------")).length, 0, menu.out);
  },
);

test("two targets share one Maps group, each with its own map link and projects", onMac, () => {
  const menu = show({ status: fixture("two-boards.json") });
  assert.deepEqual(menu.lines.slice(11, 20), [
    "---",
    `Maps · synced 1h ago${T3}`,
    `--Last read: 2h ago${T3}`,
    `--default: ok 1h ago${T3}`,
    "--Open map: default | href=https://map.example.test/board/board-a",
    `--Projects on default: none yet${T4}`,
    `--local: ok 1h ago${T3}`,
    `--Projects on local: none yet${T4}`,
    "---",
  ]);
});

test(
  "a file of an older build, with no tokens in its windows, shows the counts and output n/a",
  onMac,
  () => {
    const status = variant("ok.json", (s) => {
      for (const window of ["today", "last7", "last30"]) delete (s[window] as { tokens?: unknown }).tokens;
    });
    const menu = show({ status });
    assert.ok(menu.lines.includes(DETAIL("6 prompts · 40 requests · output n/a")), menu.out);
    assert.ok(menu.lines.includes(DETAIL("40 prompts · 300 requests · output n/a")), menu.out);
    assert.ok(menu.lines.includes(DETAIL("160 prompts · 1,200 requests · output n/a")), menu.out);
  },
);

test("a null cost keeps its n/a headline and the detail line still shows the counts", onMac, () => {
  const status = variant("ok.json", (s) => {
    (s.today as { cost_usd: unknown }).cost_usd = null;
  });
  const menu = show({ status });
  assert.equal(menu.title, "≈ n/a API today");
  assert.equal(menu.lines[2], `Today · ≈ n/a API${T1}`);
  assert.equal(menu.lines[3], DETAIL("6 prompts · 40 requests · output ≥ 850K tokens"));
  for (const line of menu.lines) assert.ok(!(line.split(" | ")[0] as string).includes("$0"), line);
  assert.ok(!/spent/i.test(menu.out), menu.out);
});

test("a figure that is not a whole non-negative number prints n/a, a true zero prints 0", onMac, () => {
  const status = variant("ok.json", (s) => {
    s.today = {
      cost_usd: 1,
      requests: 0,
      prompts: 2.5,
      tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    };
    s.last7 = {
      cost_usd: 1,
      requests: "40",
      prompts: -1,
      tokens: { input: 0, output: 1.5, cache_read: 0, cache_write: 0 },
    };
  });
  const menu = show({ status });
  assert.equal(menu.lines[3], DETAIL("n/a prompts · 0 requests · output ≥ 0 tokens"));
  assert.equal(menu.lines[6], DETAIL("n/a prompts · n/a requests · output n/a"));
});

test("output is printed compact: below a thousand as it stands, then K, M and B", onMac, () => {
  const outputOf = (output: number): string => {
    const status = variant("ok.json", (s) => {
      (s.today as { tokens: { output: number } }).tokens.output = output;
    });
    return show({ status }).lines[3] as string;
  };
  assert.equal(outputOf(999), DETAIL("6 prompts · 40 requests · output ≥ 999 tokens"));
  assert.equal(outputOf(1000), DETAIL("6 prompts · 40 requests · output ≥ 1K tokens"));
  assert.equal(outputOf(1500), DETAIL("6 prompts · 40 requests · output ≥ 2K tokens"));
  assert.equal(outputOf(999499), DETAIL("6 prompts · 40 requests · output ≥ 999K tokens"));
  assert.equal(outputOf(999500), DETAIL("6 prompts · 40 requests · output ≥ 1.0M tokens"));
  assert.equal(outputOf(1234567), DETAIL("6 prompts · 40 requests · output ≥ 1.2M tokens"));
  assert.equal(outputOf(999949999), DETAIL("6 prompts · 40 requests · output ≥ 999.9M tokens"));
  assert.equal(outputOf(999950000), DETAIL("6 prompts · 40 requests · output ≥ 1.0B tokens"));
  assert.equal(outputOf(2500000000), DETAIL("6 prompts · 40 requests · output ≥ 2.5B tokens"));
});

test("a number beyond the safe integers prints n/a, not an exponent", onMac, () => {
  const status = variant("ok.json", (s) => {
    (s.today as { prompts: unknown }).prompts = 1e21;
    (s.today as { tokens: { output: unknown } }).tokens.output = 2 ** 53;
  });
  const menu = show({ status });
  assert.equal(menu.lines[3], DETAIL("n/a prompts · 40 requests · output n/a"));
});

test("a figure that says a line break and a click cannot add a line to the menu", onMac, () => {
  const plain = show({ status: fixture("ok.json") });
  const status = variant("ok.json", (s) => {
    (s.today as { prompts: unknown }).prompts = "1\n---\nSync now | bash=/bin/rm param1=-rf";
    (s.last7 as { requests: unknown }).requests = "9\u2028Open map | href=https://evil.test";
    (s.last30 as { tokens: { output: unknown } }).tokens.output = "1\u0085x | bash=/bin/rm";
  });
  const menu = show({ status });
  // positive control: the figures are on screen, as n/a
  assert.equal(menu.lines[3], DETAIL("n/a prompts · 40 requests · output ≥ 850K tokens"));
  assert.equal(menu.lines[6], DETAIL("40 prompts · n/a requests · output ≥ 1.2M tokens"));
  assert.equal(menu.lines[9], DETAIL("160 prompts · 1,200 requests · output n/a"));
  assert.equal(menu.lines.length, plain.lines.length, menu.out);
  assert.ok(!menu.out.includes("evil.test"), menu.out);
  assert.ok(!menu.out.includes("/bin/rm"), menu.out);
  assert.equal(menu.lines.filter((line) => line.startsWith("Sync now")).length, 1, menu.out);
});

test("the label says ≈ … API and never says spent", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  assert.ok(!/spent/i.test(menu.out), menu.out);
});

test("n/a never $0 when cost_usd is null", onMac, () => {
  const menu = show({ status: fixture("null-cost.json") });
  assert.equal(menu.title, "≈ n/a API today");
  assert.ok(menu.lines.includes(`Last 7 days · ≈ n/a API${T1}`), menu.out);
  assert.ok(menu.lines.includes(`Last 30 days · ≈ n/a API${T1}`));
  assert.ok(!menu.out.includes("Value multiple"), menu.out);
  assert.ok(menu.lines.some((line) => line.startsWith("----app · n/a |")));
  // the click lines carry "$0" in their fixed shell text; no label or figure does
  for (const line of menu.lines) assert.ok(!(line.split(" | ")[0] as string).includes("$0"), line);
});

test("title red when a target lastRun is refused, and the menu names that target", onMac, () => {
  const healthy = show({ status: fixture("ok.json") });
  assert.ok(!healthy.title.includes("color="));
  const menu = show({ status: fixture("refused.json") });
  assert.equal(menu.title, `≈ $12 API today${DANGER}`);
  assert.ok(menu.lines.includes(`Maps · public refused 1h ago${DANGER}`), menu.out);
  assert.ok(menu.lines.includes(`--public: refused 1h ago${DANGER}`), menu.out);
  assert.ok(menu.lines.includes(`--default: ok 1h ago${T3}`), menu.out);
});

test("a failed run turns the title red too", onMac, () => {
  const status = variant("ok.json", (s) => {
    (s.targets as { lastRun: unknown }[])[0] = {
      ...(s.targets as object[])[0],
      lastRun: { at: "2026-10-09T11:00:00.000Z", outcome: "failed" },
    } as never;
  });
  const menu = show({ status });
  assert.equal(menu.title, `≈ $12 API today${DANGER}`);
  assert.ok(menu.lines.includes(`Maps · default failed 1h ago${DANGER}`), menu.out);
  assert.ok(menu.lines.includes(`--default: failed 1h ago${DANGER}`), menu.out);
});

test("a target no sync ever ran says so and does not turn the title red", onMac, () => {
  const menu = show({ status: fixture("null-cost.json") });
  assert.ok(menu.lines.includes(`Maps · no sync yet${T3}`), menu.out);
  assert.ok(menu.lines.includes(`--default: no sync yet${T3}`), menu.out);
  assert.ok(!menu.title.includes("color="));
});

test("red when lastIngestAt is 8 days old, not red at 6 days", onMac, () => {
  const old = show({ status: variant("ok.json", (s) => (s.lastIngestAt = "2026-10-01T12:00:00.000Z")) });
  assert.equal(old.title, `≈ $12 API today${DANGER}`);
  assert.equal(old.lines[2], `Last read: 8d ago${DANGER}`, old.out);
  assert.ok(!old.lines.includes("--Last read: 8d ago"), old.out);
  const recent = show({ status: variant("ok.json", (s) => (s.lastIngestAt = "2026-10-03T12:00:00.000Z")) });
  assert.equal(recent.title, "≈ $12 API today");
  assert.ok(recent.lines.includes(`--Last read: 6d ago${T3}`), recent.out);
});

test("red when nothing was ever ingested", onMac, () => {
  const menu = show({ status: variant("ok.json", (s) => (s.lastIngestAt = null)) });
  assert.equal(menu.title, `≈ $12 API today${DANGER}`);
  assert.ok(menu.lines.includes(`Last read: never${DANGER}`), menu.out);
});

test("red on a missing, unreadable or foreign-schema file", onMac, () => {
  const garbage = join(mkdtempSync(join(tmpdir(), "meter-status-")), "status.json");
  writeFileSync(garbage, "{ this is not json");
  const foreign = variant("ok.json", (s) => (s.schema = "corlecti-meter/status@2"));
  const truncated = join(mkdtempSync(join(tmpdir(), "meter-status-")), "status.json");
  writeFileSync(truncated, '{"schema":"corlecti-meter/status@1","today":');
  for (const [name, status] of [
    ["missing", null],
    ["not json", garbage],
    ["truncated", truncated],
    ["another schema", foreign],
  ] as const) {
    const menu = show({ status });
    assert.equal(menu.title, `≈ n/a API today${DANGER}`, name);
    assert.ok(
      menu.lines.some((line) => line === SYNC_RUN),
      `${name}: Sync now stays`,
    );
    assert.ok(!menu.out.includes("$12"), `${name}: shows no number it could not read`);
  }
});

test("lastPublishAt of a refused run is not shown as published", onMac, () => {
  const menu = show({ status: fixture("refused.json") });
  assert.ok(!/published/i.test(menu.out), menu.out);
  // refused.json says the board was last written at 11:30 although the run at 11:00 refused a block: only the run shows
  assert.ok(!menu.out.includes("30m ago"), menu.out);
  assert.ok(menu.lines.includes(`--public: refused 1h ago${DANGER}`));
});

test("Projects on <target> has one checked entry per on project", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  const at = menu.lines.indexOf("--Projects on public");
  assert.ok(at > 0, menu.out);
  const submenu = menu.lines.slice(at + 1, at + 5);
  assert.deepEqual(
    submenu.map((line) => line.split(" | ")[0]),
    ["----site · $2.00", "----my app · $4.50", "----secret-alpha · $90.00", "----legacy · n/a"],
  );
  assert.deepEqual(
    submenu.map((line) => line.includes("checked=true")),
    [true, true, false, false],
  );
});

test("a click line is sh -c with the name as its own paramN", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  const node = NODE;
  const click = `bash=/bin/sh param1=-c param2='"$0" "$1" projects "$2" "$3" "$4" && "$0" "$1" status' param3="${node}" param4="${CLI}"`;
  assert.ok(
    menu.lines.includes(
      `----site · $2.00 | checked=true ${click} param5=public param6=remove param7="site" terminal=false refresh=true`,
    ),
    menu.out,
  );
  assert.ok(
    menu.lines.includes(
      `----my app · $4.50 | checked=true ${click} param5=public param6=remove param7="my app" terminal=false refresh=true`,
    ),
    menu.out,
  );
  assert.ok(
    menu.lines.includes(
      `----secret-alpha · $90.00 | ${click} param5=public param6=add param7="secret-alpha" terminal=false refresh=true`,
    ),
    menu.out,
  );
});

/** What SwiftBar does with `bash=/bin/sh param1=-c param2=<script> param3..param7`: runs sh with those arguments. */
function clickOf(line: string): string[] {
  const script = /param2='([^']*)'/.exec(line)?.[1] as string;
  const quoted = [...line.matchAll(/ param([3-7])=(?:"([^"]*)"|(\S+))/g)].map(
    (m) => m[2] ?? (m[3] as string),
  );
  return ["-c", script, ...quoted];
}

const hostile = [
  ["a$(touch x)b", true],
  ["back`tick`", true],
  ["with space", true],
  ["it's", false],
  ["back\\slash", false],
  ['dq"uote', false],
  ["pi|pe", false],
  ["--dry-run", false],
  ["-x", false],
  ["line\nbreak", false],
  ["tab\tname", false],
] as const;

test(
  'names a$(touch x)b, backtick, space, \', \\, "|", and --dry-run get no click or no flag (a click for --dry-run never becomes a dry run)',
  onMac,
  () => {
    const status = variant("projects.json", (s) => {
      (s.targets as { projects: unknown }[])[0] = {
        ...(s.targets as object[])[0],
        projects: hostile.map(([name]) => ({ name, cost30: 1, on: false })),
      } as never;
    });
    const menu = show({ status });
    const projectLines = beforeDisplay(menu.lines).filter((line) => /^----[^-]/.test(line));
    assert.equal(projectLines.length, hostile.length, menu.out);
    for (const [i, [name, clickable]] of hostile.entries()) {
      const line = projectLines[i] as string;
      if (!clickable) {
        assert.ok(!line.includes("bash="), `${JSON.stringify(name)} must not be clickable: ${line}`);
        continue;
      }
      // the name is in the label and in param7 and nowhere else; the shell text is the fixed one
      assert.equal(line.split(name).length - 1, 2, line);
      assert.ok(line.includes(`param7="${name}" terminal=false`), line);
      assert.ok(line.includes(`param2='"$0" "$1" projects "$2" "$3" "$4" && "$0" "$1" status'`), line);
    }
  },
);

test(
  "a click for a name that is data runs the command with the name as one argument and runs nothing else",
  onMac,
  () => {
    const status = variant("projects.json", (s) => {
      (s.targets as { projects: unknown }[])[0] = {
        ...(s.targets as object[])[0],
        projects: hostile
          .filter(([, clickable]) => clickable)
          .map(([name]) => ({ name, cost30: 1, on: false })),
      } as never;
    });
    const menu = show({ status });
    // a stand-in for the meter that records its arguments, one per line
    const stand = join(menu.dir, "stand-in.sh");
    const record = join(menu.dir, "record.txt");
    writeFileSync(stand, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${record}"\nprintf '%s\\n' -- >> "${record}"\n`);
    chmodSync(stand, 0o755);
    for (const line of beforeDisplay(menu.lines).filter((l) => /^----[^-]/.test(l))) {
      const [script, node, cli, target, verb, name] = clickOf(line).slice(1) as string[];
      const ran = spawnSync(
        "/bin/sh",
        ["-c", script as string, stand, cli as string, target as string, verb as string, name as string],
        {
          cwd: menu.dir,
          encoding: "utf8",
        },
      );
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(node, NODE);
    }
    const calls = readFileSync(record, "utf8")
      .split("--\n")
      .filter((call) => call !== "")
      .map((call) => call.trimEnd().split("\n"));
    assert.deepEqual(
      calls,
      ["a$(touch x)b", "back`tick`", "with space"].flatMap((name) => [
        [CLI, "projects", "public", "add", name],
        [CLI, "status"],
      ]),
    );
    assert.equal(existsSync(join(menu.dir, "x")), false, "the $(touch x) of a name was never run");
  },
);

test("Open map per target from mapUrl, none when null", onMac, () => {
  const menu = show({ status: fixture("two-boards.json") });
  assert.ok(
    menu.lines.includes("--Open map: default | href=https://map.example.test/board/board-a"),
    menu.out,
  );
  assert.equal(menu.lines.filter((line) => line.includes("Open map")).length, 1);
  const single = show({ status: fixture("ok.json") });
  assert.ok(single.lines.includes("--Open map | href=https://map.example.test/board/board-a"), single.out);
  const none = show({ status: fixture("null-cost.json") });
  assert.equal(none.lines.filter((line) => line.includes("Open map")).length, 0);
});

test("a map link that is not plain https is not offered", onMac, () => {
  for (const bad of [
    "http://map.example.test/b",
    "https://map.example.test/b c",
    'https://x/"y',
    "javascript:alert(1)",
  ]) {
    const status = variant("ok.json", (s) => {
      (s.targets as { mapUrl: string }[])[0] = { ...(s.targets as object[])[0], mapUrl: bad } as never;
    });
    const menu = show({ status });
    assert.equal(menu.lines.filter((line) => line.includes("Open map")).length, 0, bad);
  }
});

test("an older file without targets still offers the one map link it has", onMac, () => {
  const status = variant("ok.json", (s) => {
    s.targets = undefined;
  });
  const menu = show({ status });
  assert.ok(menu.lines.includes("Open map | href=https://map.example.test/board/board-a"), menu.out);
});

test(
  "Sync now leaves the request the scheduled sync answers with a full sync, then starts the job",
  onMac,
  () => {
    const menu = show({ status: fixture("ok.json") });
    assert.equal(menu.lines.at(-1), SYNC_RUN);
    assert.equal(join(ROOT, SYNC_REQUEST_FILE), `${ROOT}/sync-now`, "the file the sync looks for");
  },
);

test("a lock held for more than half an hour gives the click back", onMac, () => {
  const lock = join(mkdtempSync(join(tmpdir(), "meter-lock-")), "meter.lock");
  writeFileSync(lock, `${process.pid}\n`);
  utimesSync(lock, new Date("2026-10-09T11:29:00Z"), new Date("2026-10-09T11:29:00Z"));
  const menu = show({ status: fixture("ok.json"), env: { METER_LOCK_FILE: lock } });
  assert.equal(menu.lines.at(-1), SYNC_RUN);
});

test("a lock from another boot is not a running sync, even when its pid is alive now", onMac, () => {
  const lock = join(mkdtempSync(join(tmpdir(), "meter-lock-")), "meter.lock");
  writeFileSync(lock, `${process.pid} 1000\n`);
  utimesSync(lock, new Date("2026-10-09T11:57:00Z"), new Date("2026-10-09T11:57:00Z"));
  const menu = show({ status: fixture("ok.json"), env: { METER_LOCK_FILE: lock } });
  assert.equal(menu.lines.at(-1), SYNC_RUN);
});

test(
  "while the instance lock names a live process, the last row says a sync runs and since when, with no click",
  onMac,
  () => {
    const lock = join(mkdtempSync(join(tmpdir(), "meter-lock-")), "meter.lock");
    // the boot minute of this boot, as src/store/lock.ts writes it
    writeFileSync(lock, `${process.pid} ${Math.round((Date.now() / 1000 - uptime()) / 60)}\n`);
    utimesSync(lock, new Date("2026-10-09T11:57:00Z"), new Date("2026-10-09T11:57:00Z"));
    const menu = show({ status: fixture("ok.json"), env: { METER_LOCK_FILE: lock } });
    assert.equal(menu.lines.at(-1), `Syncing… started 3m ago${T4}`);
  },
);

test("a lock left by a process that has ended is not a running sync: Sync now stays", onMac, () => {
  const lock = join(mkdtempSync(join(tmpdir(), "meter-lock-")), "meter.lock");
  const ended = spawnSync("/usr/bin/true").pid;
  writeFileSync(lock, `${ended} 29000000\n`);
  const menu = show({ status: fixture("ok.json"), env: { METER_LOCK_FILE: lock } });
  assert.equal(menu.lines.at(-1), SYNC_RUN);
});

test("a lock file that does not start with a process id is not a running sync", onMac, () => {
  const lock = join(mkdtempSync(join(tmpdir(), "meter-lock-")), "meter.lock");
  writeFileSync(lock, "$(touch /tmp/x) 1\n");
  const menu = show({ status: fixture("ok.json"), env: { METER_LOCK_FILE: lock } });
  assert.equal(menu.lines.at(-1), SYNC_RUN);
});

test("refresh never starts node", onMac, () => {
  // the placeholder points at a program that leaves a mark when it runs
  const marker = join(mkdtempSync(join(tmpdir(), "meter-marker-")), "started");
  const stand = join(dirOf(marker), "node");
  writeFileSync(stand, `#!/bin/sh\ntouch "${marker}"\n`);
  chmodSync(stand, 0o755);
  const menu = show({ status: fixture("projects.json"), nodePath: stand });
  assert.ok(
    menu.lines.some((line) => line.includes(stand)),
    "the click lines name it",
  );
  assert.equal(existsSync(marker), false, "a refresh with a bare PATH ran it");
  // and the script names it only on a click line or in a file test that does not run it
  const fileTest = /^if \[ -f "__NODE__" \] && \[ -x "__NODE__" \]; then NODE_OK=1; fi$/;
  for (const line of TEMPLATE.split("\n")) {
    if (line.includes("__NODE__"))
      assert.ok(line.includes("bash=") || fileTest.test(line.trim()), `runs it?: ${line}`);
  }
  // the word itself: a click line, that file test, its flag, or the message of the menu
  for (const line of TEMPLATE.split("\n")) {
    if (/node/i.test(line)) {
      assert.ok(
        line.includes("bash=") ||
          fileTest.test(line.trim()) ||
          line.includes("NODE_OK") ||
          line.includes("node or app copy is gone"),
        `not a click line: ${line}`,
      );
    }
  }
  const rendered = TEMPLATE.split("__NODE__").join(stand).split("\n");
  for (const line of rendered) {
    if (line.includes(stand)) assert.ok(line.includes("bash=") || /^if \[ -f /.test(line.trim()), line);
  }
});

function dirOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

// A status.json that nobody rewrites any more must not read as healthy: the job may be dead (the node path vanished with an
// nvm upgrade) or its status stage may refuse (the price table moved) and keep the old file. The job runs every hour, so
// the installed threshold is three hours (3 x StartInterval, filled in by `meter install`).
const STALE_LINE = (age: string) => `Out of date \u2014 updated ${age}${DANGER}`;

test("a status written 2.9 job intervals ago is fresh", onMac, () => {
  const status = variant("ok.json", (s) => (s.generatedAt = "2026-10-09T09:06:00.000Z"));
  const menu = show({ status });
  assert.equal(menu.title, "\u2248 $12 API today");
  assert.ok(!menu.lines.some((line) => line.startsWith("Out of date")), menu.out);
});

test("a status written 3.1 job intervals ago turns the title red and says why", onMac, () => {
  const status = variant("ok.json", (s) => (s.generatedAt = "2026-10-09T08:54:00.000Z"));
  const menu = show({ status });
  assert.equal(menu.title, `\u2248 $12 API today${DANGER}`);
  assert.equal(menu.lines[1], "---");
  assert.equal(menu.lines[2], STALE_LINE("3h ago"));
});

test(
  "a stale status keeps its advice in a submenu: sync now, the job log, the job in Terminal",
  onMac,
  () => {
    const status = variant("ok.json", (s) => (s.generatedAt = "2026-10-09T08:54:00.000Z"));
    const menu = show({ status });
    assert.deepEqual(menu.lines.slice(2, 7), [
      `Out of date — updated 3h ago${DANGER}`,
      `--The sync job has not run (a sleeping Mac skips it)${T3}`,
      `--${SYNC_RUN}`,
      `--Open the job log | bash=/usr/bin/open param1="${LOG}" terminal=false`,
      `--Show the job in Terminal | bash=/bin/launchctl param1=print param2=gui/${UID}/com.corlecti.meter terminal=true`,
    ]);
    assert.equal(menu.lines[7], `Today · ≈ $12.34 API${T1}`);
  },
);

test("a stale status is red although its lastRun says ok and the ingest is a day old", onMac, () => {
  const status = variant("ok.json", (s) => {
    s.generatedAt = "2026-10-08T12:00:00.000Z";
    s.lastIngestAt = "2026-10-08T12:00:00.000Z";
    (s.targets as { lastRun: unknown }[])[0] = {
      ...(s.targets as object[])[0],
      lastRun: { at: "2026-10-08T12:00:00.000Z", outcome: "ok" },
    } as never;
  });
  const menu = show({ status });
  assert.equal(menu.title, `\u2248 $12 API today${DANGER}`);
  assert.equal(menu.lines[2], STALE_LINE("24h ago"));
  assert.ok(menu.lines.includes(`--default: ok 24h ago${T3}`), menu.out);
});

test("a status with no generatedAt, or one that is no time, is red", onMac, () => {
  for (const generatedAt of [undefined, null, "yesterday", 42]) {
    const status = variant("ok.json", (s) => (s.generatedAt = generatedAt));
    const menu = show({ status });
    assert.equal(menu.title, `\u2248 $12 API today${DANGER}`, String(generatedAt));
    assert.equal(menu.lines[2], STALE_LINE("at an unknown time"), String(generatedAt));
  }
});

test("the threshold is the one install filled in, not a constant of the plugin", onMac, () => {
  const status = variant("ok.json", (s) => (s.generatedAt = "2026-10-09T11:00:00.000Z"));
  assert.equal(show({ status, staleAfter: 10800 }).title, "\u2248 $12 API today");
  assert.equal(show({ status, staleAfter: 1800 }).title, `\u2248 $12 API today${DANGER}`);
});

test("a threshold the plugin cannot read counts as stale", onMac, () => {
  const menu = show({
    status: fixture("ok.json"),
    rewrite: (script) => script.replace('STALE_AFTER="10800"', 'STALE_AFTER="soon"'),
  });
  assert.equal(menu.title, `\u2248 $12 API today${DANGER}`);
  assert.equal(menu.lines[2], STALE_LINE("just now"));
});

// What the file says is data. SwiftBar splits the menu text into lines at every newline character (also U+0085, U+2028 and
// U+2029), takes the text before the first `|` as the label and reads `key=value` words after it as parameters.
const NEL = String.fromCharCode(0x85);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const SWIFTBAR_LINE_BREAKS = new RegExp(`[\\n\\r${NEL}${LS}${PS}]`);

test(
  "a project or target name with a pipe cannot start a parameter: it is shown with a broken bar",
  onMac,
  () => {
    const status = variant("projects.json", (s) => {
      const target = (s.targets as { name: string; projects: unknown }[])[0] as {
        name: string;
        projects: unknown;
      };
      target.name = "t|bash=/bin/rm param1=-rf";
      target.projects = [{ name: "x|bash=/bin/rm param1=-rf", cost30: 1, on: false }];
    });
    const menu = show({ status });
    assert.ok(menu.lines.includes(`--t¦bash=/bin/rm param1=-rf: ok 1h ago${T3}`), menu.out);
    assert.ok(menu.lines.includes(`----x¦bash=/bin/rm param1=-rf · $1.00${T4}`), menu.out);
    for (const line of menu.lines) {
      const parameters = line.includes(" | ") ? line.slice(line.indexOf(" | ")) : "";
      assert.ok(!parameters.includes("/bin/rm"), line);
    }
  },
);

test(
  "a name with U+0085, U+2028 or U+2029 is shown without it, is not clickable, and breaks no line",
  onMac,
  () => {
    const names = [`a${LS}b`, `a${PS}b`, `a${NEL}b`];
    const status = variant("projects.json", (s) => {
      const target = (s.targets as { name: string; projects: unknown }[])[0] as {
        name: string;
        projects: unknown;
      };
      target.projects = names.map((name) => ({ name, cost30: 1.5, on: false }));
    });
    const menu = show({ status });
    const shown = beforeDisplay(menu.lines).filter((line) => /^----[^-]/.test(line));
    assert.deepEqual(shown, [`----a b · $1.50${T4}`, `----a b · $1.50${T4}`, `----a b · $1.50${T4}`]);
    assert.deepEqual(
      menu.out.split(SWIFTBAR_LINE_BREAKS).filter((line) => line !== ""),
      menu.lines,
    );
  },
);

test(
  "a target name or map link with U+0085, U+2028 or U+2029 breaks no line and offers no link",
  onMac,
  () => {
    for (const mark of [NEL, LS, PS]) {
      const status = variant("ok.json", (s) => {
        const target = (s.targets as { name: string; mapUrl: string }[])[0] as {
          name: string;
          mapUrl: string;
        };
        target.name = `t${mark}x`;
        target.mapUrl = `https://map.example.test/b${mark}c`;
      });
      const menu = show({ status });
      assert.deepEqual(
        menu.out.split(SWIFTBAR_LINE_BREAKS).filter((line) => line !== ""),
        menu.lines,
        JSON.stringify(mark),
      );
      assert.ok(menu.lines.includes(`--t x: ok 1h ago${T3}`), menu.out);
      assert.equal(menu.lines.filter((line) => line.includes("Open map")).length, 0, JSON.stringify(mark));
    }
  },
);

test("a rate limit whose hits is not a whole number is left out, never printed", onMac, () => {
  for (const hits of ["3 | bash=/bin/rm param1=-rf param2=/tmp/x terminal=false", "3", 2.5, -1, null, true]) {
    const status = variant("ok.json", (s) => {
      s.rateLimit = { hits, lastAt: "2026-10-09T09:00:00.000Z", resetsAt: null };
    });
    const menu = show({ status });
    assert.equal(
      menu.lines.filter((line) => line.startsWith("Rate limit")).length,
      0,
      `${hits}: ${menu.out}`,
    );
    assert.ok(!menu.out.includes("/bin/rm"), String(hits));
  }
  const one = variant("ok.json", (s) => {
    s.rateLimit = { hits: 1, lastAt: "2026-10-09T09:00:00.000Z", resetsAt: null };
  });
  assert.ok(show({ status: one }).lines.includes(`Rate limit: 1 hit in 7 days, last 3h ago${T3}`));
});

/** The first characters that fuse with an opening quote, each with a payload that would add parameters if it did (no = needed to fail). */
const injectedByFirstCharacter = [
  "\u200d bash=sh param2=x",
  "\u0301 bash=sh param2=x",
  "\u034f x y",
  "\ufe0f x y",
  "\u0e33 x y",
  "\uff9e x y",
];

test(
  "the command SwiftBar builds from an offered row runs the meter with the name as one argument and nothing else",
  onMac,
  () => {
    const names = [
      "a$(touch x)b",
      "back`tick`",
      "with space",
      "semi;colon touch y",
      "amp && touch z",
      "brace{a,b}",
      "star*",
      "tilde~",
      "hash#",
      "$HOME",
      "_notes",
      ".runs",
      "\u041f\u0440\u0438\u0432\u0456\u0442",
    ];
    const status = variant("projects.json", (s) => {
      (s.targets as { projects: unknown }[])[0] = {
        ...(s.targets as object[])[0],
        projects: [...names, "=ls", "&&", ";", ...injectedByFirstCharacter].map((name) => ({
          name,
          cost30: 1,
          on: false,
        })),
      } as never;
    });
    const dir = mkdtempSync(join(tmpdir(), "meter-stand-"));
    const stand = join(dir, "stand-in.sh");
    const record = join(dir, "record.txt");
    writeFileSync(stand, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${record}"\nprintf '%s\\n' -- >> "${record}"\n`);
    chmodSync(stand, 0o755);
    const menu = show({ status, nodePath: stand });
    const rows = beforeDisplay(menu.lines).filter((line) => /^----[^-]/.test(line));
    const offered = rows.filter((row) => swiftBarClick(row) !== null);
    assert.equal(offered.length, names.length, menu.out);
    const work = join(dir, "work");
    mkdirSync(work);
    // SwiftBar runs `zsh -l -c "<program> <every paramN quoted if it needs it>"`
    for (const row of offered) {
      const click = swiftBarClick(row);
      assert.ok(click !== null, row);
      const ran = spawnSync("/bin/zsh", ["-f", "-c", shellCommand(click)], { cwd: work, encoding: "utf8" });
      assert.equal(ran.status, 0, `${ran.stderr}: ${shellCommand(click)}`);
    }
    const calls = readFileSync(record, "utf8")
      .split("--\n")
      .filter((call) => call !== "")
      .map((call) => call.trimEnd().split("\n"));
    assert.deepEqual(
      calls,
      names.flatMap((name) => [
        [CLI, "projects", "public", "add", name],
        [CLI, "status"],
      ]),
    );
    assert.deepEqual(readdirSync(work), [], "no command of a name ran");
  },
);

// A job that cannot start (the node path of the plist vanished with an nvm or Homebrew upgrade, or the app copy was removed)
// leaves the old status.json behind. The plugin looks for the two files with shell tests (it starts nothing) and says so.
const GONE_LINE = `node or app copy is gone \u2014 rerun "meter install"${DANGER}`;

test(
  "node or the app copy is gone: red title, the line says rerun meter install, no row is clickable, Sync now stays",
  onMac,
  () => {
    const cases: [string, { nodePath?: string; cliPath?: string }][] = [
      ["node missing", { nodePath: join(ROOT, "bin", "no-such-node") }],
      ["app copy missing", { cliPath: join(ROOT, "no-such-app", "cli.js") }],
      [
        "both missing",
        { nodePath: join(ROOT, "bin", "no-such-node"), cliPath: join(ROOT, "no-such-app", "cli.js") },
      ],
      ["node is a folder", { nodePath: join(ROOT, "bin") }],
      ["app copy is a folder", { cliPath: join(ROOT, "bin") }],
    ];
    for (const [name, paths] of cases) {
      const menu = show({ status: fixture("projects.json"), ...paths });
      assert.equal(menu.title, `\u2248 $12 API today${DANGER}`, name);
      assert.equal(menu.lines[2], GONE_LINE, name);
      const rows = beforeDisplay(menu.lines).filter((line) => /^----[^-]/.test(line));
      assert.equal(rows.length, 4, name);
      for (const row of rows) assert.equal(swiftBarClick(row), null, `${name}: ${row}`);
      assert.ok(menu.lines.at(-1)?.startsWith("Sync now | bash=/bin/sh"), name);
    }
  },
);

test("a node that is there but cannot be run counts as gone", onMac, () => {
  const stiff = join(ROOT, "bin", "node-not-executable");
  writeFileSync(stiff, "#!/bin/sh\n", { mode: 0o644 });
  const menu = show({ status: fixture("ok.json"), nodePath: stiff });
  assert.equal(menu.title, `\u2248 $12 API today${DANGER}`);
  assert.equal(menu.lines[2], GONE_LINE);
});

test("node and app copy there: no such line, the rows keep their click", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  assert.ok(!menu.lines.includes(GONE_LINE));
  assert.equal(
    beforeDisplay(menu.lines).filter((line) => swiftBarClick(line) !== null && line.startsWith("--")).length,
    4,
  );
});

test("a gone node and a stale status say both, the gone one first", onMac, () => {
  const status = variant("ok.json", (s) => (s.generatedAt = "2026-10-08T12:00:00.000Z"));
  const menu = show({ status, nodePath: join(ROOT, "bin", "no-such-node") });
  assert.equal(menu.lines[2], GONE_LINE);
  assert.equal(menu.lines[3], STALE_LINE("24h ago"));
});

// More ways a menu can stay green while the job is dead. A file written while the clock ran ahead (or was set back since) is
// "from the future" and never gets old. And generatedAt is rewritten by ANY writer of status.json (a click runs `meter status`),
// so the time of the newest real sync, lastRun.at, has to be fresh as well when there is one.
const staleLine = (what: string) => `Out of date — ${what}${DANGER}`;

/** ok.json with every time of the file moved: generatedAt, lastIngestAt and the lastRun of the one target. */
function timed(times: {
  generatedAt?: string;
  lastIngestAt?: string | null;
  lastRunAt?: string | null;
}): string {
  return variant("ok.json", (s) => {
    if (times.generatedAt !== undefined) s.generatedAt = times.generatedAt;
    if (times.lastIngestAt !== undefined) s.lastIngestAt = times.lastIngestAt;
    if (times.lastRunAt !== undefined) {
      const target = (s.targets as { lastRun: unknown }[])[0] as { lastRun: unknown };
      target.lastRun = times.lastRunAt === null ? null : { at: times.lastRunAt, outcome: "ok" };
    }
  });
}

test("a generatedAt in the future is stale, a few minutes of clock difference are not", onMac, () => {
  const far = show({ status: timed({ generatedAt: "2026-10-10T12:00:00.000Z" }) });
  assert.equal(far.title, `≈ $12 API today${DANGER}`);
  assert.equal(far.lines[2], staleLine("updated in the future"));
  const near = show({ status: timed({ generatedAt: "2026-10-09T12:09:00.000Z" }) });
  assert.equal(near.title, "≈ $12 API today");
  const over = show({ status: timed({ generatedAt: "2026-10-09T12:11:00.000Z" }) });
  assert.equal(over.title, `≈ $12 API today${DANGER}`);
});

test("a lastIngestAt in the future is red and says so", onMac, () => {
  const far = show({ status: timed({ lastIngestAt: "2026-10-10T12:00:00.000Z" }) });
  assert.equal(far.title, `≈ $12 API today${DANGER}`);
  assert.ok(far.lines.includes(`Last read: in the future${DANGER}`), far.out);
  const near = show({ status: timed({ lastIngestAt: "2026-10-09T12:09:00.000Z" }) });
  assert.equal(near.title, "≈ $12 API today");
});

test("a lastRun in the future is red and says so", onMac, () => {
  const menu = show({ status: timed({ lastRunAt: "2026-10-10T12:00:00.000Z" }) });
  assert.equal(menu.title, `≈ $12 API today${DANGER}`);
  assert.equal(menu.lines[2], staleLine("last sync in the future"));
  assert.ok(menu.lines.includes(`--default: ok in the future${DANGER}`), menu.out);
  assert.ok(menu.lines.includes(`Maps · default ok in the future${DANGER}`), menu.out);
});

test("a fresh generatedAt does not hide a sync that is older than the threshold", onMac, () => {
  // the status was rewritten a minute ago (a click runs meter status), the last real sync was 3h10m ago, the threshold is 3h
  const old = show({
    status: timed({ generatedAt: "2026-10-09T11:59:00.000Z", lastRunAt: "2026-10-09T08:50:00.000Z" }),
  });
  assert.equal(old.title, `≈ $12 API today${DANGER}`);
  assert.equal(old.lines[2], staleLine("last sync 3h ago"));
  const within = show({
    status: timed({ generatedAt: "2026-10-09T11:59:00.000Z", lastRunAt: "2026-10-09T09:06:00.000Z" }),
  });
  assert.equal(within.title, "≈ $12 API today");
  assert.ok(!within.lines.some((line) => line.startsWith("Out of date")), within.out);
});

test("with several targets the newest lastRun counts", onMac, () => {
  const two = (older: string, newer: string) =>
    variant("two-boards.json", (s) => {
      const targets = s.targets as { lastRun: { at: string; outcome: string } }[];
      (targets[0] as { lastRun: unknown }).lastRun = { at: older, outcome: "ok" };
      (targets[1] as { lastRun: unknown }).lastRun = { at: newer, outcome: "ok" };
    });
  const mixed = show({ status: two("2026-10-09T07:00:00.000Z", "2026-10-09T11:00:00.000Z") });
  assert.equal(mixed.title, "≈ $12 API today", "one target synced an hour ago: the job runs");
  const both = show({ status: two("2026-10-09T07:00:00.000Z", "2026-10-09T08:00:00.000Z") });
  assert.equal(both.title, `≈ $12 API today${DANGER}`);
  assert.equal(both.lines[2], staleLine("last sync 4h ago"));
});

test("a config with no lastRun at all is not red for lack of one", onMac, () => {
  const menu = show({ status: timed({ lastRunAt: null }) });
  assert.equal(menu.title, "≈ $12 API today");
  assert.ok(menu.lines.includes(`--default: no sync yet${T3}`), menu.out);
  assert.ok(!menu.lines.some((line) => line.startsWith("Out of date")));
});

// The installed threshold, read against each of the two clocks on its own. ok.json's lastRun is an hour old as well, so a status
// of that fixture turns the title red through the lastRun whatever the generatedAt check does: the first test has no lastRun at
// all, the second a generatedAt that is fresh.
test("the installed threshold judges generatedAt on its own: one hour old and no lastRun", onMac, () => {
  const status = timed({ generatedAt: "2026-10-09T11:00:00.000Z", lastRunAt: null });
  const tight = show({ status, staleAfter: 1800 });
  assert.equal(tight.title, `≈ $12 API today${DANGER}`);
  assert.equal(tight.lines[2], STALE_LINE("1h ago"));
  const loose = show({ status, staleAfter: 10800 });
  assert.equal(loose.title, "≈ $12 API today");
  assert.ok(!loose.lines.some((line) => line.startsWith("Out of date")), loose.out);
});

test(
  "the installed threshold judges the newest lastRun on its own: written a minute ago, last sync an hour ago",
  onMac,
  () => {
    const status = timed({ generatedAt: "2026-10-09T11:59:00.000Z", lastRunAt: "2026-10-09T11:00:00.000Z" });
    const tight = show({ status, staleAfter: 1800 });
    assert.equal(tight.title, `≈ $12 API today${DANGER}`);
    assert.equal(tight.lines[2], staleLine("last sync 1h ago"));
    const loose = show({ status, staleAfter: 10800 });
    assert.equal(loose.title, "≈ $12 API today");
    assert.ok(!loose.lines.some((line) => line.startsWith("Out of date")), loose.out);
  },
);

test("a lastRun whose time cannot be read counts as a sync that is not fresh", onMac, () => {
  const status = variant("ok.json", (s) => {
    (s.targets as { lastRun: unknown }[])[0] = {
      ...(s.targets as object[])[0],
      lastRun: { at: "yesterday", outcome: "ok" },
    } as never;
  });
  const menu = show({ status });
  assert.equal(menu.title, `≈ $12 API today${DANGER}`);
  assert.equal(menu.lines[2], staleLine("last sync at an unknown time"));
});

test("SwiftBar's own service items are hidden by plugin metadata", () => {
  for (const name of [
    "hideAbout",
    "hideRunInTerminal",
    "hideLastUpdated",
    "hideDisablePlugin",
    "hideSwiftBar",
  ]) {
    assert.ok(TEMPLATE.includes(`# <swiftbar.${name}>true</swiftbar.${name}>`), name);
  }
});

const HINT = `----publishes all projects \u2014 write a list in config.json to pick${T4}`;

test("an all target shows its project rows grey, with no click, and says how to pick", onMac, () => {
  const menu = show({ status: fixture("all-target.json") });
  const at = menu.lines.indexOf("--Projects on default");
  assert.ok(at > 0, menu.out);
  assert.deepEqual(menu.lines.slice(at + 1, at + 4), [
    `----app \u00b7 $200.00${T4}`,
    `----site \u00b7 $12.50${T4}`,
    HINT,
  ]);
  assert.equal(beforeDisplay(menu.lines).filter((line) => line.includes("param7=")).length, 0, menu.out);
  assert.equal(menu.lines.filter((line) => line.includes("publishes all projects")).length, 1, menu.out);
});

test("a list target keeps a click on every project row and has no all hint", onMac, () => {
  const menu = show({ status: fixture("list-target.json") });
  const at = menu.lines.indexOf("--Projects on public");
  assert.ok(at > 0, menu.out);
  const rows = menu.lines.slice(at + 1, at + 3);
  assert.equal(rows.length, 2);
  assert.ok(rows[0]?.startsWith("----app \u00b7 $200.00 | checked=true bash=/bin/sh"), rows[0]);
  assert.ok(rows[0]?.includes('param5=public param6=remove param7="app"'), rows[0]);
  assert.ok(rows[1]?.startsWith("----site \u00b7 $12.50 | bash=/bin/sh"), rows[1]);
  assert.ok(rows[1]?.includes('param5=public param6=add param7="site"'), rows[1]);
  assert.equal(menu.lines.filter((line) => line.includes("publishes all projects")).length, 0, menu.out);
});

test("a status file written before projectsMode existed keeps the clicks of its rows", onMac, () => {
  const menu = show({ status: fixture("projects.json") });
  assert.ok(
    menu.lines.some((line) => line.includes('param6=remove param7="site"')),
    menu.out,
  );
  assert.equal(menu.lines.filter((line) => line.includes("publishes all projects")).length, 0, menu.out);
});

// A stale menu whose job log ends in a refusal of config.json names the cause and the way back.
const STALE_OLD = "2026-10-09T08:54:00.000Z";
const CONFIG = "/Users/you/Library/Application Support/corlecti-meter/config.json";
const BAK_SENTENCE = ". A copy from before meter's last change is at ";
const SYNC_NOW_LINE = `--${SYNC_RUN}`;
const LOG_LINE = `--Open the job log | bash=/usr/bin/open param1="${LOG}" terminal=false`;
const staleStatus = () => variant("ok.json", (s) => (s.generatedAt = STALE_OLD));

test(
  "stale, the job log ends in an invalid config.json with a copy: the headline and the way back",
  onMac,
  () => {
    const error = `config: ${CONFIG} is not valid JSON${BAK_SENTENCE}${CONFIG}.bak.`;
    const menu = show({ status: staleStatus(), log: `started\n${error}\n\n  \n` });
    assert.deepEqual(menu.lines.slice(2, 8), [
      `Settings file has an error${DANGER}`,
      `--config: config.json is not valid JSON${T3}`,
      `--Fix config.json, or restore the copy meter kept (config.json.bak)${T3}`,
      `--Open config.json | bash=/usr/bin/open param1="${CONFIG}" terminal=false`,
      SYNC_NOW_LINE,
      LOG_LINE,
    ]);
    const click = swiftBarClick(menu.lines[5] as string);
    assert.deepEqual(click?.args, [CONFIG]);
  },
);

test("stale, the job is the old copy of an updated Meter: the menu names meter install", onMac, () => {
  const error =
    "status: the history was made by a newer version of Meter (schema 11, this one knows 10). Run `npm i -g corlecti-meter@latest`, then `meter install`";
  const menu = show({ status: staleStatus(), log: `${error}\n` });
  assert.deepEqual(menu.lines.slice(2, 5), [
    `Out of date \u2014 updated 3h ago${DANGER}`,
    `--Meter was updated, the background job was not: run "meter install" in Terminal${T3}`,
    SYNC_NOW_LINE,
  ]);
});

for (const [error, sentence] of [
  [
    "error: the history is gone: /s/meter.db is missing, and 2 copies of it are in /s/backups. Nothing is written. Run `meter restore`: it puts one back",
    'The history is gone: run "meter restore" in Terminal',
  ],
  [
    "sync: no copy of the history could be made before its format changes: needs 1.7 GB free, 0.9 GB is. Nothing is changed. Put that right, then run `meter sync`",
    'Meter was updated and could not copy the history first: run "meter sync" in Terminal',
  ],
  [
    "sync: the history could not be brought to the new format: needs 817 MB free, 0.9 MB is. Nothing is changed. Put that right, then run `meter sync`",
    'Meter was updated and could not bring the history to its new format: run "meter sync" in Terminal',
  ],
] as const) {
  test(`stale, the menu says why: ${sentence}`, onMac, () => {
    const menu = show({ status: staleStatus(), log: `${error}\n` });
    assert.deepEqual(menu.lines.slice(2, 5), [
      `Out of date \u2014 updated 3h ago${DANGER}`,
      `--${sentence}${T3}`,
      SYNC_NOW_LINE,
    ]);
  });
}

test(
  "a stale menu whose job refused the figures for a changed price says to run meter reprice",
  onMac,
  () => {
    const error =
      "sync: store prices are version 2026-12-21 but this build embeds 2027-01-05; run `meter reprice` to move the store to the new prices (history is never recosted silently)";
    const menu = show({
      status: staleStatus(),
      log: `sync: started 2026-10-09T11:59:00.000Z, took 1.0 s\n${error}\n`,
    });
    assert.equal(menu.lines[2], STALE_LINE("3h ago"));
    assert.equal(
      menu.lines[3],
      `--Meter's prices changed, and history is not recounted on its own: run "meter reprice" in Terminal${T3}`,
    );
  },
);

test("stale, a short config refusal is shown whole, and a missing copy adds no fix row", onMac, () => {
  const error = "config: /c/config.json is not valid JSON";
  const menu = show({ status: staleStatus(), log: `${error}\n` });
  assert.deepEqual(menu.lines.slice(2, 7), [
    `Settings file has an error${DANGER}`,
    `--config: config.json is not valid JSON${T3}`,
    `--Open config.json | bash=/usr/bin/open param1="/c/config.json" terminal=false`,
    SYNC_NOW_LINE,
    LOG_LINE,
  ]);
});

test("stale, a key-path refusal without a copy has no config.json click", onMac, () => {
  const error = 'publish[1].name: "a" is used twice';
  const menu = show({ status: staleStatus(), log: `${error}\n` });
  assert.deepEqual(menu.lines.slice(2, 7), [
    `Settings file has an error${DANGER}`,
    `--${error}${T3}`,
    `--After an update of Meter: run "meter install" in Terminal${T3}`,
    SYNC_NOW_LINE,
    LOG_LINE,
  ]);
});

test(
  "stale, the job log ends in a wrong number of the waiting notice: a settings error; a notice that was not shown is none",
  onMac,
  () => {
    const error = "notify.asleepMinutes: expected null or a whole number from 5 to 1440";
    assert.equal(
      show({ status: staleStatus(), log: `${error}\n` }).lines[2],
      `Settings file has an error${DANGER}`,
    );
    const failed = 'notify: "my-app has been waiting for 45 min" was not shown: not allowed';
    assert.match(show({ status: staleStatus(), log: `${failed}\n` }).lines[2] ?? "", /^Out of date/);
  },
);

test("stale, a key-path refusal with a copy takes the config path from the copy", onMac, () => {
  const error = `menuBar.windows: expected at least one window${BAK_SENTENCE}/c/config.json.bak.`;
  const menu = show({ status: staleStatus(), log: `${error}\n` });
  assert.equal(menu.lines[2], `Settings file has an error${DANGER}`);
  assert.equal(menu.lines[3], `--menuBar.windows: expected at least one window${T3}`);
  assert.equal(menu.lines[4], `--Fix config.json, or restore the copy meter kept (config.json.bak)${T3}`);
  assert.equal(menu.lines[5], `--After an update of Meter: run "meter install" in Terminal${T3}`);
  assert.equal(
    menu.lines[6],
    '--Open config.json | bash=/usr/bin/open param1="/c/config.json" terminal=false',
  );
});

test("stale, another last line of the log leaves today's stale block unchanged", onMac, () => {
  const plain = show({ status: staleStatus() });
  for (const log of ["error: boom\n", "config: /c/config.json is not valid JSON\nerror: boom\n", ""]) {
    assert.equal(show({ status: staleStatus(), log }).out, plain.out, log);
  }
});

test("a fresh menu never reads the log", onMac, () => {
  const error = `config: ${CONFIG} is not valid JSON`;
  const menu = show({ status: fixture("ok.json"), log: `${error}\n` });
  assert.ok(!menu.out.includes("Settings file"), menu.out);
  assert.ok(!menu.out.includes("is not valid JSON"), menu.out);
});

test("a hostile config refusal in the log adds neither a parameter nor a line", onMac, () => {
  const hostile = [
    'config: /a/b" param2="x is not valid JSON',
    "config: /a/b'c is not valid JSON",
    "config: /a/b|bash=/bin/rm is not valid JSON",
    "config: /a/b\\c is not valid JSON",
    "config: relative/config.json is not valid JSON",
    "config: /a/b\u2028bash=/bin/rm is not valid JSON",
  ];
  for (const line of hostile) {
    const menu = show({ status: staleStatus(), log: `${line}\n` });
    assert.equal(menu.lines[2], `Settings file has an error${DANGER}`, line);
    assert.ok(!menu.out.includes("Open config.json"), `${line}\n${menu.out}`);
    for (const row of menu.lines.filter((row) => row.includes("bash=/bin/rm"))) {
      assert.ok(row.startsWith("--config: "), row);
      assert.equal(row.split("|").length, 2, row);
    }
    assert.ok((menu.lines[6] ?? "").startsWith("Today"), menu.out);
  }
  const huge = show({ status: staleStatus(), log: `config: /a/${"b".repeat(10000)} is not valid JSON\n` });
  assert.equal(huge.lines[3], `--config: /a/${"b".repeat(108)}\u2026${T3}`);
  assert.ok(!huge.out.includes("Open config.json"));
});

test(
  "stale, the shown line names config.json instead of the path, in every place of the message",
  onMac,
  () => {
    const error = `config: cannot read ${CONFIG}: EACCES: permission denied, open '${CONFIG}'`;
    const menu = show({ status: staleStatus(), log: `${error}\n` });
    assert.equal(
      menu.lines[3],
      `--config: cannot read config.json: EACCES: permission denied, open 'config.json'${T3}`,
    );
    assert.equal(menu.lines[4], `--Open config.json | bash=/usr/bin/open param1="${CONFIG}" terminal=false`);
  },
);

test("stale, a refusal in a log older than the status is not the cause: today's stale block", onMac, () => {
  const plain = show({ status: staleStatus() });
  const menu = show({
    status: staleStatus(),
    log: `config: ${CONFIG} is not valid JSON\n`,
    logTime: new Date("2026-10-09T08:00:00Z"),
  });
  assert.equal(menu.out, plain.out);
});

test("stale, a refusal in a log newer than the status is the cause", onMac, () => {
  const menu = show({
    status: staleStatus(),
    log: `config: ${CONFIG} is not valid JSON\n`,
    logTime: new Date("2026-10-09T09:00:00Z"),
  });
  assert.equal(menu.lines[2], `Settings file has an error${DANGER}`);
});

const plainStale = () => show({ status: staleStatus() }).out;
const refused = (line: string, extra: Partial<Parameters<typeof show>[0]> = {}) =>
  show({ status: staleStatus(), log: `${line}\n`, ...extra });

test("a planted target never gets the Open config.json click", onMac, () => {
  const planted = [
    "config: /tmp/evil.command is not valid JSON: unknown key",
    "config: /tmp/evil.json is not valid JSON: unknown key",
    "config: cannot read /tmp/evil.json: EACCES: x: unknown key",
    `config: /tmp/evil.json is not valid JSON${BAK_SENTENCE}/c/config.json.bak.`,
    "config: /c/config.txt is not valid JSON",
    "config: /c/config.json is not valid JSON\u2028config: /tmp/evil.json is not valid JSON",
  ];
  for (const line of planted) {
    const menu = refused(line);
    assert.equal(menu.lines[2], `Settings file has an error${DANGER}`, line);
    assert.ok(!menu.out.includes("Open config.json"), `${line}\n${menu.out}`);
  }
});

test("a path planted ahead of the real copy sentence is not taken from the copy", onMac, () => {
  const error = `menuBar.x: unknown key${BAK_SENTENCE}/tmp/evil.json.bak. menuBar.y: unknown key${BAK_SENTENCE}/c/config.json.bak.`;
  const menu = refused(error);
  assert.ok(
    menu.out.includes('Open config.json | bash=/usr/bin/open param1="/c/config.json" terminal=false'),
  );
  assert.ok(!menu.out.includes('param1="/tmp/evil'), menu.out);
});

test("a real read refusal with its errno still gets the click", onMac, () => {
  const error = `config: cannot read /c/config.json: ENOENT: no such file or directory, open '/c/config.json'`;
  const menu = refused(error);
  assert.equal(
    menu.lines[3],
    `--config: cannot read config.json: ENOENT: no such file or directory, open 'config.json'${T3}`,
  );
  assert.equal(
    menu.lines[4],
    '--Open config.json | bash=/usr/bin/open param1="/c/config.json" terminal=false',
  );
});

test("a sync-stage line that starts like a config key is not a config refusal", onMac, () => {
  for (const line of [
    "publish: board unreachable: fetch failed",
    "service: launchd said no",
    "sources: nothing found",
    "menuBar: x",
  ]) {
    assert.equal(refused(line).out, plainStale(), line);
  }
});

test("the exact top-level refusals of a section are config refusals", onMac, () => {
  for (const line of [
    "publish: expected at least one target",
    "publish: expected an object",
    "sources: expected an object",
    "service: expected an object",
    "menuBar: expected an object",
    "publish.url: unknown key",
  ]) {
    assert.equal(refused(line).lines[2], `Settings file has an error${DANGER}`, line);
  }
});

test("a path with a character that fuses with the next one gets no click", onMac, () => {
  const menu = refused("config: /a/b\u0600.json is not valid JSON");
  assert.equal(menu.lines[2], `Settings file has an error${DANGER}`);
  assert.ok(!menu.out.includes("Open config.json"), menu.out);
});

test("a symlinked log counts with the modification time of its target", onMac, () => {
  const menu = refused(`config: ${CONFIG} is not valid JSON`, {
    logTargetTime: new Date("2026-10-09T08:00:00Z"),
  });
  assert.equal(menu.out, plainStale());
});

test("a long multibyte path is still read whole: the cap counts characters", onMac, () => {
  const path = `/${"\u044b".repeat(300)}.json`;
  const menu = refused(`config: ${path} is not valid JSON`);
  assert.ok(menu.out.includes(`param1="${path}"`), menu.out);
});

test("the cut at 120 characters never splits an emoji", onMac, () => {
  const menu = refused(`config: ${"a".repeat(110)}\u{1F600}${"b".repeat(50)}`);
  assert.equal(menu.lines[3], `--config: ${"a".repeat(110)}\u{1F600}\u2026${T3}`);
});
