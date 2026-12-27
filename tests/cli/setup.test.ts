import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { test } from "node:test";
import { linesAsker } from "../../src/cli/ask.js";
import { main } from "../../src/cli/index.js";
import { type SetupDeps, setupCommand } from "../../src/cli/setup.js";
import { uninstallCommand } from "../../src/cli/uninstall.js";
import type { Exec } from "../../src/secrets/index.js";
import { openStore, setMeta } from "../../src/store/index.js";
import { filesUnder, forbidden, machine, NVM_NODE, type Recorder, recorder } from "../service/helpers.js";
import { MAP_URL } from "../sinks/cli-helpers.js";
import { FakeMap } from "../sinks/fake-map.js";
import { TableServer } from "../sinks/table-server.js";

// `meter setup` on a temp HOME with a stub build, answers given as lines of stdin, and an exec that only records.

const SUPPORT = (home: string) => join(home, "Library", "Application Support", "corlecti-meter");
const PLUGINS = (home: string) => join(home, "Library", "Application Support", "SwiftBar", "Plugins");
const PLIST = (home: string) => join(home, "Library", "LaunchAgents", "com.corlecti.meter.plist");
const SETTINGS = (home: string) => join(home, ".claude", "settings.json");
const CONFIG = (home: string) => join(home, ".config", "corlecti-meter", "config.json");

const ALL_FLAGS = "--where mac --limits yes --notify no --keep-chats leave --job yes --menu-bar yes".split(
  " ",
);

interface Mac {
  home: string;
  dist: string;
  plugin: string;
}

/** A Mac where Claude Code has run once, with the given settings and config. */
function mac(files: { settings?: string; config?: unknown } = {}): Mac {
  const m = machine();
  writeFileSync(join(m.dist, "statusline.js"), "// the entry\n");
  writeFileSync(join(m.dist, "hook.js"), "// the entry of the hooks\n");
  mkdirSync(join(m.home, ".claude", "projects", "-work-alpha"), { recursive: true });
  writeFileSync(join(m.home, ".claude", "projects", "-work-alpha", "s1.jsonl"), "");
  if (files.settings !== undefined) writeFileSync(SETTINGS(m.home), files.settings);
  if (files.config !== undefined) {
    mkdirSync(join(m.home, ".config", "corlecti-meter"), { recursive: true });
    writeFileSync(CONFIG(m.home), `${JSON.stringify(files.config, null, 2)}\n`);
  }
  return m;
}

/** launchctl works, and SwiftBar has no plugin folder yet. */
const noSwiftBar = (): Recorder => recorder(({ file }) => file === "/usr/bin/defaults");

interface Ran {
  code: number;
  out: string;
  err: string;
}

/** Runs setup with `lines` as the whole of stdin. */
async function setup(
  m: Mac,
  argv: string[],
  lines: string[],
  exec: Exec = noSwiftBar().exec,
  deps: Partial<SetupDeps> = {},
): Promise<Ran> {
  let out = "";
  let err = "";
  const say = (text: string) => {
    out += text;
  };
  const code = await main(
    ["setup", ...argv],
    {
      out: say,
      err: (text) => {
        err += text;
      },
      env: { HOME: m.home, USER: "tester" },
    },
    [
      setupCommand({
        ask: linesAsker(Readable.from(lines.map((line) => `${line}\n`)), say),
        exec,
        nodePath: NVM_NODE,
        distDir: m.dist,
        pluginSource: m.plugin,
        uid: 501,
        wait: async () => {},
        applications: [],
        managedSettings: join(m.home, "managed.json"),
        fetch: async () => {
          throw new Error("fetch must not be called");
        },
        readKey: async () => {
          throw new Error("readKey must not be called");
        },
        ...deps,
      }),
    ],
  );
  return { code, out, err };
}

/** Every file of the home with its text. */
const bytes = (home: string): Record<string, string> =>
  Object.fromEntries(filesUnder(home).map((file) => [file, readFileSync(join(home, file), "utf8")]));

test("settings: setup with Enter at every question sends nothing, reads no key and writes only the notices into the config", async () => {
  const m = mac({ settings: '{"model":"opus"}\n' });
  const result = await setup(m, [], ["", "", "", "y"]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    limits: { notify: { fiveHour: true, week: true, speed: true } },
    notify: { asleepMinutes: 45, sessionDone: true, sessionAsks: true },
  });
  assert.equal(existsSync(PLIST(m.home)), true);
  assert.equal(existsSync(join(PLUGINS(m.home), "corlecti-meter.1m.sh")), true);
  const settings = JSON.parse(readFileSync(SETTINGS(m.home), "utf8"));
  assert.match(settings.statusLine.command, /statusline\.js/);
  assert.equal(settings.cleanupPeriodDays, undefined);
});

test("settings: before the yes setup only looks: five read-only questions to other programs, no byte changed", async () => {
  const m = mac({ settings: '{"model":"opus"}\n' });
  const before = bytes(m.home);
  const rec = noSwiftBar();
  const result = await setup(m, [], ["", "", "", "n"], rec.exec);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /Nothing is changed\.\n$/);
  assert.deepEqual(bytes(m.home), before);
  assert.deepEqual(
    rec.calls.map((call) => [call.file, call.args[0]]),
    [
      ["/usr/bin/xcode-select", "-p"],
      ["git", "--version"],
      ["/bin/launchctl", "print"],
      ["/usr/bin/defaults", "read"],
      ["/usr/bin/pgrep", "-a"],
    ],
  );
});

test("settings: the end of the input at any question is no answer: no byte changes, and setup says how to answer", async () => {
  for (const [where, lines] of [
    ["the first question", []],
    ["the folder", ["2"]],
    ["the board's name", ["3"]],
    ["the second question", [""]],
    ["the third question", ["", ""]],
    ["the last yes", ["", "", ""]],
    ["the last yes, a line left out", ["", "", "", "2"]],
  ] as [string, string[]][]) {
    const m = mac({ settings: '{"model":"opus"}\n' });
    const before = bytes(m.home);
    const result = await setup(m, [], lines);
    assert.equal(result.code, 2, where);
    assert.match(result.err, /the input ended before an answer\. Nothing is changed\./);
    assert.match(
      result.err,
      /meter setup --where mac --limits yes --notify yes --keep-chats leave --job yes --menu-bar yes --yes/,
    );
    assert.deepEqual(bytes(m.home), before, where);
  }
});

test("a wrong answer is asked again", async () => {
  const m = mac();
  const result = await setup(m, [], ["7", "1", "maybe", "2", "soon", "7", "120", "what", "n"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /"7" is not one of the answers/);
  assert.match(result.out, /"maybe" is not one of the answers/);
  assert.match(result.out, /"soon" is not a number of days/);
  assert.match(result.out, /Chats are kept for 30 days now, and Meter never shortens that/);
  assert.match(result.out, /30 \(the default\) → 120/);
  assert.match(result.out, /Type y, n, or a number from 1 to 6/);
});

test("the list names every path before the yes", async () => {
  const m = mac({ settings: "{}\n" });
  const { out } = await setup(m, [], ["2", "~/figures", "", "2", "n"]);
  for (const path of [
    "~/Library/Application Support/corlecti-meter",
    "~/Library/LaunchAgents/com.corlecti.meter.plist",
    "~/Library/Logs/corlecti-meter",
    "~/Library/Application Support/SwiftBar/Plugins/corlecti-meter.1m.sh",
    "~/.claude/settings.json",
    "~/figures",
    "~/.config/corlecti-meter/config.json",
  ]) {
    assert.ok(out.includes(`${path}\n`), `${path} is not in:\n${out}`);
  }
  assert.match(out, /once the free app SwiftBar is installed/);
});

test("what setup writes is what the list named", async () => {
  const m = mac({ settings: "{}\n" });
  const before = Object.keys(bytes(m.home));
  const result = await setup(m, [], ["2", "~/figures", "", "2", "y"]);
  assert.equal(result.code, 0, result.err);
  const made = Object.keys(bytes(m.home)).filter((file) => !before.includes(file));
  const listed = [
    "Library/Application Support/corlecti-meter/",
    "Library/LaunchAgents/com.corlecti.meter.plist",
    "Library/Application Support/SwiftBar/Plugins/corlecti-meter.1m.sh",
    ".claude/settings.json",
    ".config/corlecti-meter/config.json",
  ];
  assert.deepEqual(
    made.filter((file) => !listed.some((path) => file.startsWith(path))),
    [],
  );
});

test("a line is left out by its number and taken back by the same number; the program's folder stays", async () => {
  const m = mac({ settings: "{}\n" });
  const rec = noSwiftBar();
  // 1 the program, 2 the job, 3 the menu bar file, 4 the status line
  const result = await setup(m, [], ["", "", "", "1", "2", "3", "4", "4", "y"], rec.exec);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /That one stays/);
  assert.match(result.out, /2 {2}\(left out\) ~\/Library\/LaunchAgents/);
  assert.equal(existsSync(join(SUPPORT(m.home), "app", "cli.js")), true);
  assert.equal(existsSync(PLIST(m.home)), false);
  assert.equal(existsSync(PLUGINS(m.home)), false);
  assert.match(readFileSync(SETTINGS(m.home), "utf8"), /statusline\.js/);
  assert.ok(!rec.calls.some((call) => call.args[0] === "bootstrap"));
  assert.match(result.out, /Next: meter sync, then meter dashboard --open/);
});

test("--yes with every answer applies without a question and ends with the checks and the next command", async () => {
  const m = mac({ settings: "{}\n" });
  const rec = noSwiftBar();
  const result = await setup(m, [...ALL_FLAGS, "--yes"], [], rec.exec);
  assert.equal(result.code, 0, result.err);
  assert.doesNotMatch(result.out, /1 of/);
  assert.deepEqual(
    rec.calls.filter((call) => call.file === "/bin/launchctl").map((call) => call.args[0]),
    ["print", "bootout", "bootstrap", "print"],
  );
  assert.match(result.out, /How it stands now:/);
  assert.match(result.out, /the first read has started/);
  assert.match(result.out, /Next: meter dashboard --open/);
  assert.match(result.out, /Undo at any time: meter uninstall/);
});

test("with the notices on, a test notification comes last, so that macOS asks for its permission then", async () => {
  const m = mac({ settings: "{}\n" });
  const rec = noSwiftBar();
  const withNotices = ALL_FLAGS.map((flag, k) => (ALL_FLAGS[k - 1] === "--notify" ? "yes" : flag));
  const result = await setup(m, [...withNotices, "--yes"], [], rec.exec);
  assert.match(
    result.out,
    /A test notification was sent\. If macOS asks whether Corlecti Meter may notify you/,
  );
  const shown = rec.calls.filter((call) => call.file === "/usr/bin/open");
  assert.deepEqual(
    shown.map((call) => call.args.at(-2)),
    ["Corlecti Meter: a test"],
  );
  const without = noSwiftBar();
  await setup(mac({ settings: "{}\n" }), [...ALL_FLAGS, "--yes"], [], without.exec);
  assert.ok(!without.calls.some((call) => call.file === "/usr/bin/open"));
});

test("a setup makes the app of the notices once, however many parts it installs", async () => {
  const rec = noSwiftBar();
  await setup(mac({ settings: "{}\n" }), [...ALL_FLAGS, "--yes"], [], rec.exec);
  assert.equal(rec.built.filter((call) => call.file === "/bin/cp").length, 1);
});

test("--yes without every answer is refused by name and changes nothing", async () => {
  for (const [left, missing] of [
    ["--where", "--where mac|folder|map"],
    ["--limits", "--limits yes|no"],
    ["--notify", "--notify yes|no"],
    ["--keep-chats", "--keep-chats leave|<days>"],
    ["--job", "--job yes|no"],
    ["--menu-bar", "--menu-bar yes|no"],
  ] as const) {
    const m = mac();
    const before = bytes(m.home);
    const at = ALL_FLAGS.indexOf(left);
    const flags = ALL_FLAGS.filter((_, i) => i !== at && i !== at + 1);
    const result = await setup(m, [...flags, "--yes"], ["", "", "", "y"], forbidden);
    assert.equal(result.code, 2);
    assert.ok(result.err.includes(`Missing: ${missing}\n`), result.err);
    assert.deepEqual(bytes(m.home), before);
  }
});

test("--where folder --yes without --dir is refused; so is a value that is no answer", async () => {
  const m = mac();
  const flags = "--limits no --notify no --keep-chats leave --job no --menu-bar no --yes".split(" ");
  assert.match((await setup(m, ["--where", "folder", ...flags], [])).err, /Missing: --dir <path>/);
  for (const [argv, said] of [
    [["--where", "cloud"], /--where takes mac or folder or map/],
    [["--limits", "maybe"], /--limits takes yes or no/],
    [["--keep-chats", "0"], /--keep-chats takes leave or a number of days from 1/],
    [["--keep-chats", "9999"], /to 3650/],
    [["--dir", "/x"], /--dir goes with --where folder/],
    [["--where", "folder", "--dir", "figures"], /is not a full path/],
    [["--where", "folder", "--dir", "~/Documents/figures"], /choose another folder/],
    [["--json"], /--json goes with --dry-run/],
  ] as [string[], RegExp][]) {
    const result = await setup(m, argv, [], forbidden);
    assert.equal(result.code, 2, argv.join(" "));
    assert.match(result.err, said);
  }
});

test("an answer given as a flag is not asked, the others are", async () => {
  const m = mac();
  const result = await setup(m, ["--limits", "no", "--job", "no"], ["", "", "n"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /1 of 2 {2}Where should the figures go/);
  assert.match(result.out, /2 of 2 {2}How long should Claude Code keep your chats/);
  assert.doesNotMatch(result.out, /LaunchAgents|statusLine/);
});

test("--dry-run --json never asks, starts no program and prints checks, questions, changes and the missing flags", async () => {
  const m = mac({ settings: "{}\n" });
  const before = bytes(m.home);
  const result = await setup(m, ["--dry-run", "--json", "--keep-chats", "90"], [], forbidden);
  assert.equal(result.code, 0, result.err);
  const plan = JSON.parse(result.out);
  assert.deepEqual(Object.keys(plan), ["checks", "questions", "answers", "missing", "changes", "notes"]);
  assert.deepEqual(
    plan.questions.map((question: { flag: string }) => question.flag),
    ["where", "limits", "keep-chats"],
  );
  assert.deepEqual(plan.missing, [
    "--where mac|folder|map",
    "--limits yes|no",
    "--notify yes|no",
    "--job yes|no",
    "--menu-bar yes|no",
  ]);
  assert.deepEqual(
    plan.changes.map((change: { id: string }) => change.id),
    ["program", "job", "menu-bar", "status-line", "notify", "sessions", "keep-chats"],
  );
  assert.deepEqual(plan.changes[6].paths, [SETTINGS(m.home)]);
  assert.deepEqual(bytes(m.home), before);
});

test("--dry-run for a person asks the questions, shows the list and does not ask for a yes", async () => {
  const m = mac({ settings: "{}\n" });
  const before = bytes(m.home);
  const result = await setup(m, ["--dry-run"], ["", "", ""], forbidden);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /This would change:/);
  assert.match(result.out, /This was a dry run: nothing is changed\.\n$/);
  assert.deepEqual(bytes(m.home), before);
});

/** `meter uninstall` of this Mac, with an exec that only records. */
async function takeDown(m: Mac): Promise<{ code: number; out: string }> {
  let out = "";
  const say = { out: (text: string) => (out += text), err: () => {}, env: { HOME: m.home, USER: "tester" } };
  const command = uninstallCommand({
    exec: recorder(() => 44).exec,
    nodePath: NVM_NODE,
    distDir: m.dist,
    pluginSource: m.plugin,
    uid: 501,
  });
  const code = await main("meter uninstall".split(" ").slice(1), say, [command]);
  return { code, out };
}

test("two settings of one settings.json in one run keep every other byte, with one backup; uninstall undoes as said", async () => {
  const original = '{\n    "model": "opus",\n    "env": { "A": "1" }\n}\n';
  const m = mac({ settings: original });
  const flags = "--where mac --limits yes --notify no --keep-chats 365 --job no --menu-bar no --yes".split(
    " ",
  );
  const result = await setup(m, flags, []);
  assert.equal(result.code, 0, result.err);
  const written = readFileSync(SETTINGS(m.home), "utf8");
  assert.ok(
    written.startsWith('{\n    "model": "opus",\n    "env": { "A": "1" },\n    "statusLine": '),
    written,
  );
  assert.ok(written.endsWith(',\n    "cleanupPeriodDays": 365\n}\n'), written);
  assert.equal(readFileSync(`${SETTINGS(m.home)}.meter-backup`, "utf8"), original);

  const { code, out } = await takeDown(m);
  assert.equal(code, 0, out);
  assert.equal(
    readFileSync(SETTINGS(m.home), "utf8"),
    '{\n    "model": "opus",\n    "env": { "A": "1" },\n    "cleanupPeriodDays": 365\n}\n',
  );
  assert.match(out, /kept how long Claude Code keeps chats: 365 days/);
});

test("the status line is not asked about when it is connected, nor the time when it is 90 days or more", async () => {
  const m = mac({ settings: '{"cleanupPeriodDays":90}\n' });
  const flags = "--where mac --limits yes --notify no --keep-chats leave --job no --menu-bar no --yes".split(
    " ",
  );
  assert.equal((await setup(m, flags, [])).code, 0);
  const again = await setup(m, [], ["", "n"]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /1 of 1 {2}Where should the figures go/);
});

test("settings: setup does not write a linked settings.json: it says why and shows the lines to paste", async () => {
  const m = mac();
  const elsewhere = join(m.home, "elsewhere.json");
  writeFileSync(elsewhere, "{}\n");
  symlinkSync(elsewhere, SETTINGS(m.home));
  const result = await setup(m, [], ["", "y"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(elsewhere, "utf8"), "{}\n");
  assert.match(result.out, /symbolic link/);
  assert.match(result.out, /\{"statusLine": \{"type": "command"/);
  assert.match(result.out, /"cleanupPeriodDays": 90/);
  assert.match(result.out, /1 of 1 {2}Where/);
});

test("the folder becomes a target of the config, beside what is there", async () => {
  const m = mac({ config: { timezone: "UTC" } });
  const flags =
    "--where folder --dir ~/figures --limits no --notify no --keep-chats leave --job no --menu-bar no --yes";
  const result = await setup(m, flags.split(" "), []);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    timezone: "UTC",
    publish: [{ name: "folder", kind: "file", dir: join(m.home, "figures") }],
  });
  assert.match(result.out, /nothing; a copy of the figures goes to ~\/figures/);
});

test("the menu bar file goes to the folder SwiftBar reads, and the config remembers it", async () => {
  const m = mac({ config: { timezone: "UTC" } });
  const folder = join(m.home, "MyBar");
  const exec: Exec = async (file) => ({ stdout: file === "/usr/bin/defaults" ? `${folder}\n` : "" });
  const flags = "--where mac --limits no --notify no --keep-chats leave --job no --menu-bar yes --yes".split(
    " ",
  );
  const result = await setup(m, flags, [], exec);
  assert.equal(result.code, 0, result.err);
  assert.equal(existsSync(join(folder, "corlecti-meter.1m.sh")), true);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    timezone: "UTC",
    service: { swiftbarPluginDir: folder },
  });
  assert.match(result.out, /✓ Menu bar {13}SwiftBar shows Meter/);
});

test("the notices are a line of the list: left out by its number, they stay off", async () => {
  const m = mac({ settings: "{}\n" });
  const listed = await setup(m, [], ["", "", "", "5", "6", "y"]);
  assert.equal(listed.code, 0, listed.err);
  assert.match(
    listed.out,
    / {2}5 {2}~\/\.config\/corlecti-meter\/config\.json\n {5}Tell me before a limit runs out: /,
  );
  assert.equal(existsSync(CONFIG(m.home)), false);
});

test("the notices keep every other key of the config, and --notify no writes none", async () => {
  const m = mac({ settings: "{}\n", config: { limits: { plan: "Max 5x" }, hostLabel: "desk" } });
  const flags = (notify: string) =>
    `--where mac --limits yes --notify ${notify} --keep-chats leave --job no --menu-bar no --yes`.split(" ");
  assert.equal((await setup(m, flags("no"), [])).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")).limits, { plan: "Max 5x" });
  assert.equal((await setup(m, flags("yes"), [])).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    limits: { plan: "Max 5x", notify: { fiveHour: true, week: true, speed: true } },
    hostLabel: "desk",
    notify: { asleepMinutes: 45, sessionDone: true, sessionAsks: true },
  });
});

test("the line of the notices: nothing is changed once one before a limit is on, and it is left as the person chose", async () => {
  const changes = async (config: unknown, limits: string) => {
    const argv = `--dry-run --json --limits ${limits}`.split(" ");
    const { out } = await setup(mac({ settings: "{}\n", config }), argv, [], forbidden);
    const plan = JSON.parse(out);
    const has = (list: { id: string }[]) => list.some(({ id }) => id === "notify");
    return { change: has(plan.changes), note: has(plan.notes) };
  };
  assert.deepEqual(await changes({}, "yes"), { change: true, note: false });
  // the notice about a waiting session needs no limits
  assert.deepEqual(await changes({}, "no"), { change: true, note: false });
  assert.deepEqual(await changes({ limits: { enabled: false } }, "yes"), { change: true, note: false });
  assert.deepEqual(await changes({ notify: { asleepMinutes: 20 } }, "no"), { change: false, note: false });
  assert.deepEqual(await changes({ sources: { claudeCode: { enabled: false } } }, "no"), {
    change: false,
    note: false,
  });
  assert.deepEqual(await changes({ limits: { notify: { week: true } } }, "yes"), {
    change: false,
    note: true,
  });
  assert.deepEqual(await changes({ limits: { notify: { fiveHour: true, week: true } } }, "yes"), {
    change: false,
    note: false,
  });
  assert.deepEqual(await changes({ limits: { notify: { speed: true } } }, "yes"), {
    change: false,
    note: true,
  });
});

/** What setup says about the notices in its list, with the config it is given and `--limits yes|no`. */
async function noticeLine(config: unknown, limits: string): Promise<string | undefined> {
  const m = mac({ settings: "{}\n", config });
  const { out } = await setup(m, `--dry-run --json --limits ${limits}`.split(" "), [], forbidden);
  return JSON.parse(out).changes.find(({ id }: { id: string }) => id === "notify")?.what;
}

test("the line of the notices names what is turned on, and nothing that cannot come", async () => {
  assert.equal(
    await noticeLine({}, "yes"),
    "Tell me before a limit runs out: a macOS notification before the 5-hour and before the weekly limit ends, and when the 5-hour limit burns fast. And one when an agent has waited for 45 min, with the name of its project",
  );
  assert.equal(
    await noticeLine({}, "no"),
    "Tell me when an agent has waited for 45 min: a macOS notification with the name of the project",
  );
  // the number that is set already goes on and is no change
  assert.equal(
    await noticeLine({ notify: { asleepMinutes: 20 } }, "yes"),
    "Tell me before a limit runs out: a macOS notification before the 5-hour and before the weekly limit ends, and when the 5-hour limit burns fast",
  );
});

test("without the plan limits the one yes turns on the notice of a waiting session alone, and a sample comes last", async () => {
  const m = mac({ settings: "{}\n", config: { limits: { enabled: false } } });
  const flags = "--where mac --limits no --notify yes --keep-chats leave --job no --menu-bar no --yes";
  const result = await setup(m, flags.split(" "), []);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    limits: { enabled: false },
    notify: { asleepMinutes: 45, sessionDone: true, sessionAsks: true },
  });
  assert.match(result.out, /A test notification was sent\./);
});

test("the one yes keeps the minutes a person typed", async () => {
  const m = mac({ settings: "{}\n", config: { notify: { asleepMinutes: 20 } } });
  const flags = "--where mac --limits yes --notify yes --keep-chats leave --job no --menu-bar no --yes";
  assert.equal((await setup(m, flags.split(" "), [])).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    notify: { asleepMinutes: 20, sessionDone: true, sessionAsks: true },
    limits: { notify: { fiveHour: true, week: true, speed: true } },
  });
});

test("the one yes turns on all three notices and keeps the points a person typed", async () => {
  const m = mac({ settings: "{}\n", config: { limits: { notify: { speedPoints: 25 } } } });
  const flags = "--where mac --limits yes --notify yes --keep-chats leave --job no --menu-bar no --yes";
  const result = await setup(m, flags.split(" "), []);
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /before the 5-hour and before the weekly limit ends, and when the 5-hour limit burns fast/,
  );
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    limits: { notify: { speedPoints: 25, fiveHour: true, week: true, speed: true } },
    notify: { asleepMinutes: 45, sessionDone: true, sessionAsks: true },
  });
});

test("a speed notice that is on alone is said so and left as it is", async () => {
  const m = mac({ settings: "{}\n", config: { limits: { notify: { speed: true } } } });
  const argv = "--dry-run --json --limits yes".split(" ");
  const { out } = await setup(m, argv, [], forbidden);
  assert.deepEqual(
    JSON.parse(out).notes.filter(({ id }: { id: string }) => id === "notify"),
    [
      {
        id: "notify",
        line: "The notification for a 5-hour limit that burns fast is on, the other two are off. All stay so.",
        paste: null,
      },
    ],
  );
});

test("from the installed copy setup offers neither the program nor the job, and says so", async () => {
  const m = mac({ settings: "{}\n" });
  const flags =
    "--where mac --limits yes --notify yes --keep-chats leave --job yes --menu-bar yes --yes".split(" ");
  assert.equal((await setup(m, flags, [])).code, 0);
  const copy = { ...m, dist: join(SUPPORT(m.home), "app") };
  const result = await setup(copy, [], ["", ""]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /Nothing to change\.\n {2}· This is the installed copy/);
});

test("settings: setup's map branch makes the board, writes its id and turns limits publishing on with a yes", async () => {
  const m = mac({ config: { publish: { url: MAP_URL } } });
  const fake = new FakeMap();
  fake.datasetHandler = new TableServer().handler;
  const lines = ["map", "My Usage", "y", "no", "", "y"];
  const result = await setup(m, "--notify no --job no --menu-bar no".split(" "), lines, noSwiftBar().exec, {
    fetch: fake.fetch,
    readKey: async () => fake.key,
  });
  assert.equal(result.code, 0, result.err);
  const boardId = [...fake.boards.values()].find((board) => board.name === "My Usage")?.id;
  assert.ok(boardId);
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    publish: { url: MAP_URL, boardId },
    limits: { publish: true },
  });
  assert.match(
    result.out,
    /Leaves this Mac {6}daily figures and plan limits to a Corlecti Map board \(default\)$/m,
  );
});

test("settings: a board that cannot be made without a key prints the steps by hand, and the other lines are done", async () => {
  const m = mac({ config: { publish: { url: MAP_URL } } });
  const fake = new FakeMap();
  const flags = "--where map --limits yes --notify no --keep-chats leave --job yes --menu-bar no --yes".split(
    " ",
  );
  const result = await setup(m, flags, [], noSwiftBar().exec, {
    fetch: fake.fetch,
    readKey: async () => null,
  });
  assert.equal(result.code, 2);
  assert.match(result.err, /no Map key/);
  assert.match(
    result.out,
    /^ {2}! Map board {7}not done: ~\/\.config\/corlecti-meter\/config\.json \(only limits\.publish: false was written, so plan limits stay on this Mac\)$/m,
  );
  assert.match(result.out, /^ {2}✓ Status line {5}~\/\.claude\/settings\.json$/m);
  assert.match(result.out, /read -rs CORLECTI_MAP_KEY && export CORLECTI_MAP_KEY/);
  assert.match(result.out, /meter map init --board-name "AI Usage" --write/);
  assert.equal(fake.wire.length, 0);
  // the no to plan limits is kept, so a board made by hand later does not get them either
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(m.home), "utf8")), {
    publish: { url: MAP_URL },
    limits: { publish: false },
  });
  assert.match(readFileSync(SETTINGS(m.home), "utf8"), /statusline\.js/);
  assert.equal(existsSync(PLIST(m.home)), true);
});

test("settings: a board that is not made after a yes to plan limits leaves the config as it was, and says no more", async () => {
  const m = mac({ config: { publish: { url: MAP_URL } } });
  const before = readFileSync(CONFIG(m.home), "utf8");
  const lines = ["map", "", "y", "no", "", "y"];
  const result = await setup(m, "--notify no --job no --menu-bar no".split(" "), lines, noSwiftBar().exec, {
    fetch: new FakeMap().fetch,
    readKey: async () => null,
  });
  assert.equal(result.code, 2);
  assert.match(result.out, /not done: ~\/\.config\/corlecti-meter\/config\.json$/m);
  assert.equal(readFileSync(CONFIG(m.home), "utf8"), before);
});

test("settings: a config that names a board already is left alone", async () => {
  const m = mac({ config: { publish: { url: MAP_URL, boardId: "11111111-1111-4111-8111-111111111111" } } });
  const before = readFileSync(CONFIG(m.home), "utf8");
  const flags = "--where map --limits no --notify no --keep-chats leave --job no --menu-bar no --yes".split(
    " ",
  );
  const result = await setup(m, flags, []);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /The figures go to a Corlecti Map board already; plan limits stay on this Mac\./);
  assert.equal(readFileSync(CONFIG(m.home), "utf8"), before);
});

test("settings: no question of setup names the usage endpoint", async () => {
  const m = mac();
  const result = await setup(m, [], ["map", "", "y", "", "", "n"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /Send plan limits to that board too/);
  assert.doesNotMatch(result.out, /oauth|endpoint|Keychain|sign-in/i);
});

test("setup takes no --db and no --config when it applies: the job would not have them", async () => {
  const m = mac();
  const result = await setup(m, [...ALL_FLAGS, "--yes", "--db", "/tmp/x.db"], [], forbidden);
  assert.equal(result.code, 2);
  assert.match(result.err, /--db is not accepted/);
});

test("setup on a file at dbPath that is no history says so and stops before any question", async () => {
  const m = mac();
  mkdirSync(SUPPORT(m.home), { recursive: true });
  const foreign = new DatabaseSync(join(SUPPORT(m.home), "meter.db"));
  foreign.exec("CREATE TABLE notes (x)");
  foreign.close();
  const before = bytes(m.home);
  for (const argv of [[], [...ALL_FLAGS, "--yes"]]) {
    const result = await setup(m, argv, ["", "", "", "y"]);
    assert.equal(result.code, 2);
    assert.match(result.out, /! Reading them {6}the file at .*meter\.db is not a history of Meter/);
    assert.match(result.err, /^setup: the file at .* is not a history of Meter.*Nothing is changed\.\n$/);
    assert.doesNotMatch(result.out, /1 of|This will change/);
    assert.deepEqual(bytes(m.home), before);
  }
  const plan = await setup(m, ["--dry-run", "--json"], [], forbidden);
  assert.equal(plan.code, 2);
  assert.deepEqual(JSON.parse(plan.out).changes, []);
  assert.match(JSON.parse(plan.out).notes[0].line, /is not a history of Meter/);
});

test("setup on a history that is gone stops before any question, names the way back, and changes nothing", async () => {
  const m = mac();
  mkdirSync(join(SUPPORT(m.home), "backups"), { recursive: true });
  openStore(join(SUPPORT(m.home), "backups", "meter.db.weekly-2026-12-01T10-00-00Z")).close();
  const before = bytes(m.home);
  const result = await setup(m, [], ["", "", "", "y"]);
  assert.equal(result.code, 2);
  assert.match(result.out, /! Reading them {6}the history is gone: .*\n +Fix: meter restore\n/);
  assert.match(result.err, /^setup: the history is gone: .*Nothing is changed\.\n$/);
  assert.deepEqual(bytes(m.home), before);
});

test("setup answered n leaves the store's folder as it was, closed or with a run writing", async () => {
  const m = mac({ settings: "{}\n" });
  const db = join(SUPPORT(m.home), "meter.db");
  const folder = (): Record<string, string> =>
    Object.fromEntries(
      readdirSync(SUPPORT(m.home)).map((name) => [
        name,
        // SQLite keeps its reader marks in the -shm file of a store that is open
        name.endsWith("-shm") ? "" : readFileSync(join(SUPPORT(m.home), name)).toString("base64"),
      ]),
    );
  openStore(db).close();
  const closed = folder();
  assert.deepEqual(Object.keys(closed), ["meter.db"]);
  assert.equal((await setup(m, [], ["", "", "", "n"])).code, 0);
  assert.deepEqual(folder(), closed);

  const live = openStore(db);
  try {
    setMeta(live, "last_ingest_at", "2026-12-22T14:02:00.000Z");
    const open = folder();
    assert.equal(Object.keys(open).length, 3);
    assert.equal((await setup(m, [], ["", "", "", "n"])).code, 0);
    assert.deepEqual(folder(), open);
  } finally {
    live.close();
  }
});

// A no is written into the file whatever it said before: where it named no `publish`, and over its own `publish: true`.
for (const [name, limits] of [
  ["limits.enabled true and no limits.publish", { enabled: true }],
  ["limits.publish true", { publish: true }],
] as const) {
  for (const how of ["the question", "--yes"] as const) {
    test(`settings: a no to plan limits by ${how} keeps them on this Mac, with ${name}`, async () => {
      const m = mac({ config: { publish: { url: MAP_URL }, limits } });
      const fake = new FakeMap();
      fake.datasetHandler = new TableServer().handler;
      const deps = { fetch: fake.fetch, readKey: async () => fake.key };
      const flags =
        "--where map --limits no --notify no --keep-chats leave --job no --menu-bar no --yes".split(" ");
      const result =
        how === "--yes"
          ? await setup(m, flags, [], noSwiftBar().exec, deps)
          : await setup(
              m,
              "--job no --menu-bar no".split(" "),
              ["map", "", "n", "no", "", "y"],
              noSwiftBar().exec,
              deps,
            );
      assert.equal(result.code, 0, result.err);
      const config = JSON.parse(readFileSync(CONFIG(m.home), "utf8"));
      assert.equal(typeof config.publish.boardId, "string");
      assert.deepEqual(config.limits, { ...limits, publish: false });
      assert.match(
        result.out,
        /"AI Usage": the daily figures are sent there\. Plan limits stay on this Mac \(limits\.publish: false\)\. Needs/,
      );
      assert.match(result.out, /Leaves this Mac {6}daily figures to a Corlecti Map board \(default\)$/m);
    });
  }
}

test("settings: a board that gets plan limits already keeps them after a no, and the list says so and how to stop it", async () => {
  const board = { name: "team", url: MAP_URL, boardId: "11111111-1111-4111-8111-111111111111" };
  const m = mac({ config: { publish: [board], limits: { publish: true } } });
  const before = readFileSync(CONFIG(m.home), "utf8");
  const result = await setup(m, "--notify no --job no --menu-bar no".split(" "), [
    "map",
    "",
    "n",
    "no",
    "",
    "y",
  ]);
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /The figures go to a Corlecti Map board already; plan limits go there too \(meter config set limits\.publish false stops that\)\./,
  );
  assert.equal(readFileSync(CONFIG(m.home), "utf8"), before);
});

test("settings: a yes to plan limits is said in the list before the yes to the list", async () => {
  const m = mac({ config: { publish: { url: MAP_URL } } });
  const result = await setup(m, [], ["map", "", "y", "no", "", "n"]);
  assert.match(result.out, /Plan limits are sent there too \(limits\.publish: true\)\. Needs/);
});

test("settings: a yes to plan limits says so when the config keeps them from being sent", async () => {
  const m = mac({ config: { publish: { url: MAP_URL }, limits: { enabled: false } } });
  const result = await setup(m, [], ["map", "", "y", "no", "", "n"]);
  assert.match(
    result.out,
    /Plan limits are not sent: Plan limits are not read \(limits\.enabled is off\)\. Needs/,
  );
});

test("the list names the store, the lock and the status file when the config puts them elsewhere", async () => {
  const m = mac({
    config: {
      dbPath: "~/meter-data/meter.db",
      lockDir: "~/meter-lock",
      statusPath: "~/meter-status/status.json",
    },
  });
  const result = await setup(m, [...ALL_FLAGS, "--dry-run", "--json"], [], forbidden);
  const [program] = JSON.parse(result.out).changes;
  assert.equal(program.id, "program");
  assert.deepEqual(
    program.paths,
    [
      "Library/Application Support/corlecti-meter",
      "meter-data/meter.db",
      "meter-data/spool",
      "meter-status/status.json",
      "meter-lock",
    ].map((path) => join(m.home, path)),
  );
});

test("a folder macOS keeps from background jobs is refused by its name", async () => {
  for (const [folder, shown] of [
    ["~/Documents/figures", "~/Documents"],
    ["~/Desktop/figures", "~/Desktop"],
    ["~/Downloads", "~/Downloads"],
  ]) {
    const result = await setup(mac(), [], ["folder", folder as string]);
    assert.ok(
      result.out.includes(`macOS keeps background jobs out of ${shown}: choose another folder\n`),
      result.out,
    );
  }
});

// Two files meter could only write by changing or guessing at something it was not asked about.
for (const [name, settings, why] of [
  [
    "is not UTF-8",
    Buffer.from('{"model":"opus","note":"caf\xe9"}\n', "latin1"),
    "holds bytes that are not UTF-8 text, and meter would change them",
  ],
  [
    "names both keys twice",
    Buffer.from(
      '{"statusLine":{"type":"command","command":"a"},"statusLine":{"type":"command","command":"b"},"cleanupPeriodDays":7,"cleanupPeriodDays":8}\n',
    ),
    'names "statusLine" twice',
  ],
] as const) {
  test(`settings: a settings.json that ${name} is refused in the list, before the yes, and keeps its bytes`, async () => {
    const m = mac();
    writeFileSync(SETTINGS(m.home), settings);
    const flags = "--where mac --limits yes --notify no --keep-chats 90 --job no --menu-bar no".split(" ");
    const plan = await setup(m, [...flags, "--dry-run", "--json"], [], forbidden);
    const { changes, notes } = JSON.parse(plan.out);
    assert.deepEqual(
      changes.map((change: { id: string }) => change.id),
      ["program"],
    );
    assert.deepEqual(
      notes.map((note: { id: string }) => note.id),
      ["status-line", "keep-chats"],
    );
    assert.ok(notes[0].line.includes(why), notes[0].line);
    const result = await setup(m, [...flags, "--yes"], []);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(readFileSync(SETTINGS(m.home)), settings);
  });
}

test("Enter at the last question is not a yes: it is asked again and nothing is changed", async () => {
  const m = mac({ settings: "{}\n" });
  const before = bytes(m.home);
  const result = await setup(m, [], ["", "", "", "", "", "n"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out.split("Type y, n, or a number from 1 to").length - 1, 2);
  assert.match(result.out, /Nothing is changed\.\n$/);
  assert.deepEqual(bytes(m.home), before);
});

test("--yes --dry-run shows the list, starts no program and changes nothing", async () => {
  const m = mac({ settings: "{}\n" });
  const before = bytes(m.home);
  const result = await setup(m, [...ALL_FLAGS, "--yes", "--dry-run"], [], forbidden);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /~\/Library\/Application Support\/corlecti-meter/);
  assert.deepEqual(bytes(m.home), before);
});

test("a time for chats that the organization set is not asked about, and a flag for it only gives the reason", async () => {
  const m = mac({ settings: "{}\n" });
  writeFileSync(join(m.home, "managed.json"), '{"cleanupPeriodDays":7}');
  const asked = await setup(m, ["--dry-run", "--json"], [], forbidden);
  assert.deepEqual(
    JSON.parse(asked.out).questions.map((question: { flag: string }) => question.flag),
    ["where", "limits"],
  );
  const flags = "--where mac --limits no --notify no --keep-chats 365 --job no --menu-bar no --yes".split(
    " ",
  );
  const result = await setup(m, flags, []);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /How long chats are kept is set by your organization, so it stays\./);
  assert.equal(readFileSync(SETTINGS(m.home), "utf8"), "{}\n");
});

for (const [part, flags, file] of [
  ["the background job", ["--job", "no"], PLIST],
  ["the menu bar file", ["--menu-bar", "no"], (home: string) => join(PLUGINS(home), "corlecti-meter.1m.sh")],
] as const) {
  test(`the command that mends an old copy leaves out ${part} again when it was left out`, async () => {
    const m = mac({ settings: "{}\n" });
    assert.equal((await setup(m, [...flags], ["", "", "", "y"])).code, 0);
    assert.equal(existsSync(file(m.home)), false);
    const copy = join(SUPPORT(m.home), "app", "package.json");
    writeFileSync(copy, '{"version":"0.0.1"}');

    const look = await setup(m, ["--dry-run", "--json"], [], forbidden);
    const found = JSON.parse(look.out).checks.find((check: { id: string }) => check.id === "program");
    assert.equal(found.fix, `meter setup ${flags.join(" ")}`);

    const rec = noSwiftBar();
    const mended = await setup(m, found.fix.split(" ").slice(2), ["", "", "", "y"], rec.exec);
    assert.equal(mended.code, 0, mended.err);
    assert.notEqual(JSON.parse(readFileSync(copy, "utf8")).version, "0.0.1");
    assert.equal(existsSync(file(m.home)), false);
    assert.equal(
      rec.calls.some((call) => call.args[0] === "bootstrap"),
      part !== "the background job",
    );
  });
}

test("a window that does not know the word meter is told so in the last lines, before the next command", async () => {
  const m = mac({ settings: "{}\n" });
  const { out } = await setup(m, [], ["", "", "", "y"], noSwiftBar().exec, {
    startedAs: "/Users/you/.local/bin/corlecti-meter",
  });
  assert.match(
    out,
    /Next: run the line under Command, open a new terminal window, then meter dashboard --open/,
  );
});

// the session notices: the two switches and the hooks of Claude Code

const YES = "--where mac --limits yes --notify yes --keep-chats leave --job no --menu-bar no --yes".split(
  " ",
);

const SESSIONS =
  "Tell me when a session is done or waits for me: a notification, through a hook in ~/.claude/settings.json";

/** The events of `settings.json` that run Meter's hook. */
const hooked = (home: string): string[] =>
  Object.entries(JSON.parse(readFileSync(SETTINGS(home), "utf8")).hooks ?? {})
    .filter(([, groups]) => JSON.stringify(groups).includes("hook.js"))
    .map(([event]) => event);

const switches = (home: string): unknown => {
  const { sessionDone, sessionAsks } = JSON.parse(readFileSync(CONFIG(home), "utf8")).notify ?? {};
  return [sessionDone, sessionAsks];
};

async function sessionsOf(files: Parameters<typeof mac>[0], m: Mac = mac(files)) {
  const argv = "--dry-run --json --limits yes".split(" ");
  const plan = JSON.parse((await setup(m, argv, [], forbidden)).out);
  const of = (list: { id: string }[]) => list.find(({ id }) => id === "sessions");
  return {
    m,
    change: of(plan.changes) as { what: string; paths: string[] } | undefined,
    note: of(plan.notes) as { line: string; paste: string | null } | undefined,
  };
}

test("the session notices are a change of their own: the hooks, then the two switches", async () => {
  const { m, change } = await sessionsOf({ settings: "{}\n" });
  assert.equal(change?.what, SESSIONS);
  assert.deepEqual(change?.paths, [SETTINGS(m.home), CONFIG(m.home)]);
  const result = await setup(m, YES, []);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /✓ Session hooks {3}~\/\.claude\/settings\.json/);
  assert.deepEqual(hooked(m.home), ["Stop", "StopFailure", "Notification"]);
  assert.deepEqual(switches(m.home), [true, true]);
  // the check after it finds the hooks there
  assert.doesNotMatch(result.out, /the hook is not installed/);
});

test("left out by its number, no hook is written and no switch of a session is turned on", async () => {
  const m = mac({ settings: "{}\n" });
  const result = await setup(m, [], ["", "", "", "6", "y"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /6 {2}\(left out\) ~\/\.claude\/settings\.json/);
  assert.deepEqual(hooked(m.home), []);
  assert.deepEqual(switches(m.home), [undefined, undefined]);
});

test("--notify no offers no hook", async () => {
  const m = mac({ settings: "{}\n" });
  const argv = "--dry-run --json --notify no".split(" ");
  const { out } = await setup(m, argv, [], forbidden);
  assert.doesNotMatch(out, /"sessions"/);
});

test("a settings file Meter does not write gets the piece to paste, and the switches are still turned on", async () => {
  const m = mac();
  writeFileSync(join(m.home, "elsewhere.json"), "{}\n");
  symlinkSync(join(m.home, "elsewhere.json"), SETTINGS(m.home));
  const { change, note } = await sessionsOf(undefined, m);
  assert.deepEqual(change?.paths, [CONFIG(m.home)]);
  assert.match(note?.line ?? "", /symbolic link.*add this to ~\/\.claude\/settings\.json yourself/);
  assert.match(note?.paste ?? "", /"Stop"[\s\S]*hook\.js/);
  const result = await setup(m, YES, []);
  assert.equal(result.code, 0, result.err);
  // every line of the piece stands under the note
  assert.match(result.out, /\n {4}\{\n {6}"hooks": \{\n/);
  assert.equal(readFileSync(join(m.home, "elsewhere.json"), "utf8"), "{}\n");
  assert.deepEqual(switches(m.home), [true, true]);
});

test("hooks that are switched off are said so, and nothing is changed for them", async () => {
  const m = mac({ settings: "{}\n" });
  assert.equal((await setup(m, YES, [])).code, 0);
  const settings = JSON.parse(readFileSync(SETTINGS(m.home), "utf8"));
  writeFileSync(SETTINGS(m.home), JSON.stringify({ ...settings, disableAllHooks: true }));
  const { change, note } = await sessionsOf(undefined, m);
  assert.equal(change, undefined);
  assert.match(note?.line ?? "", /disableAllHooks/);
});

test("a switch of a session that is on already is left as the person chose; only a missing hook is added", async () => {
  const one = { notify: { sessionDone: true } };
  const { m, change } = await sessionsOf({ settings: "{}\n", config: one });
  assert.deepEqual(change?.paths, [SETTINGS(m.home)]);
  assert.equal((await setup(m, YES, [])).code, 0);
  assert.deepEqual(switches(m.home), [true, undefined]);
  assert.equal(hooked(m.home).length, 3);
  const again = await sessionsOf(undefined, m);
  assert.equal(again.change, undefined);
  assert.match(again.note?.line ?? "", /when a session is done is on, the one when it waits is off/);
});

test("the status line, the hooks and the time chats are kept leave one backup, from before the run", async () => {
  const original = '{\n  "model": "opus"\n}\n';
  const m = mac({ settings: original });
  const flags = YES.map((flag, k) => (YES[k - 1] === "--keep-chats" ? "365" : flag));
  assert.equal((await setup(m, flags, [])).code, 0);
  assert.equal(readFileSync(`${SETTINGS(m.home)}.meter-backup`, "utf8"), original);
  const { code } = await takeDown(m);
  assert.equal(code, 0);
  assert.equal(
    readFileSync(SETTINGS(m.home), "utf8"),
    '{\n  "model": "opus",\n  "cleanupPeriodDays": 365\n}\n',
  );
});

test("uninstall keeps an empty settings file that was there before the status line and the hooks", async () => {
  const m = mac({ settings: "{}\n" });
  assert.equal((await setup(m, YES, [])).code, 0);
  const { code } = await takeDown(m);
  assert.equal(code, 0);
  assert.equal(existsSync(SETTINGS(m.home)), true);
  assert.equal(existsSync(`${SETTINGS(m.home)}.meter-backup`), false);
});

test("a new app of the notices shows its sample when a notice about a session is on already", async () => {
  for (const notify of [{ sessionDone: true }, { sessionAsks: true }]) {
    const m = mac({ settings: "{}\n", config: { limits: { enabled: false }, notify } });
    const flags = "--where mac --limits no --notify no --keep-chats leave --job no --menu-bar no --yes";
    const rec = noSwiftBar();
    const result = await setup(m, flags.split(" "), [], rec.exec);
    assert.match(result.out, /A test notification was sent\./, JSON.stringify(notify));
  }
});
