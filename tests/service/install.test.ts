import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installCommand } from "../../src/cli/install.js";
import { uninstallCommand } from "../../src/cli/uninstall.js";
import { copyApp } from "../../src/service/app.js";
import {
  filesUnder,
  type Machine,
  machine,
  NVM_NODE,
  planWords,
  recorder,
  runMeter,
  writeConfig,
} from "./helpers.js";

const LAUNCHCTL = "/bin/launchctl";
const NOW = "2026-10-09T12:00:00Z";
const PLIST = (m: Machine) => join(m.home, "Library", "LaunchAgents", "com.corlecti.meter.plist");
const APP = (m: Machine) => join(m.home, "Library", "Application Support", "corlecti-meter", "app");
const PLUGIN = (m: Machine) =>
  join(m.home, "Library", "Application Support", "SwiftBar", "Plugins", "corlecti-meter.1m.sh");

const TWO_TARGETS = {
  publish: [
    { name: "default", boardId: "board-a", url: "https://map.example.test/api/mcp" },
    { name: "public", boardId: "board-b", url: "https://map.example.test/api/mcp" },
  ],
};

test("install --dry-run writes nothing, prints plist, app, plugin paths and one key command per target", async () => {
  const m = machine();
  writeConfig(m, TWO_TARGETS);
  const before = filesUnder(m.home);
  const result = await runMeter(m, ["install", "--dry-run"]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(m.home), before, "a dry run writes no file");
  assert.deepEqual(readdirSync(m.home).sort(), [".config"], "and creates no folder beside the config");
  assert.deepEqual(planWords(result.out, "would create"), [
    `app copy: ${APP(m)} (3 files, package.json included)`,
    `notifier app: ${APP(m)}/Corlecti Meter.app`,
    `launchd plist: ${PLIST(m)}`,
    `menu bar plugin: ${PLUGIN(m)}`,
    `logs: ${m.home}/Library/Logs/corlecti-meter`,
  ]);
  for (const path of planWords(result.out, "would create").map((line) => line.split(": ")[1] as string)) {
    assert.ok(path.startsWith(`${m.home}/Library/`), path);
  }
  assert.match(result.out, /<string>com\.corlecti\.meter<\/string>/);
  assert.match(result.out, new RegExp(`<string>${NVM_NODE}</string>`));
  assert.ok(
    result.out.includes(
      '  default: security add-generic-password -U -s corlecti-meter -a "$USER" -T /usr/bin/security -w\n',
    ),
  );
  assert.ok(
    result.out.includes(
      "  public: security add-generic-password -U -s corlecti-meter -a public -T /usr/bin/security -w\n",
    ),
  );
  assert.ok(result.out.includes(`would run: ${LAUNCHCTL} bootout gui/501/com.corlecti.meter\n`));
  assert.ok(result.out.includes(`would run: ${LAUNCHCTL} bootstrap gui/501 ${PLIST(m)}\n`));
});

test("install copies the build, writes the plist and the plugin, and loads the job", async () => {
  const m = machine();
  const rec = recorder();
  const result = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(m.home), [
    "Library/Application Support/SwiftBar/Plugins/corlecti-meter.1m.sh",
    "Library/Application Support/corlecti-meter/app/.corlecti-meter-install",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/MacOS/CocoaApplet",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/Base.lproj/MainMenu.nib",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/CocoaAppletAppDelegate.scpt",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/Scripts/main.scpt",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/applet.icns",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/open.sh",
    "Library/Application Support/corlecti-meter/app/cli.js",
    "Library/Application Support/corlecti-meter/app/lib/greeting.js",
    "Library/Application Support/corlecti-meter/app/package.json",
    "Library/LaunchAgents/com.corlecti.meter.plist",
  ]);
  assert.ok(
    statSync(join(m.home, "Library", "Logs", "corlecti-meter")).isDirectory(),
    "the logs folder exists",
  );
  assert.deepEqual(rec.calls, [
    { file: LAUNCHCTL, args: ["bootout", "gui/501/com.corlecti.meter"] },
    { file: LAUNCHCTL, args: ["bootstrap", "gui/501", PLIST(m)] },
  ]);
  assert.match(result.out, /created app copy: /);
});

test("install writes package.json into the app folder: ES modules, and the version of the program", async () => {
  const m = machine();
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(
    readFileSync(join(APP(m), "package.json"), "utf8"),
    `{"type":"module","version":"${version}"}\n`,
  );
});

test("the installed app starts: node app/cli.js --help from a dir with no package.json above", async () => {
  const m = machine();
  const result = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  const started = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", join(APP(m), "cli.js"), "--help"],
    { cwd: m.home, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
  );
  assert.equal(started.status, 0, started.stderr);
  assert.equal(started.stdout, "usage: meter --help\n");
  assert.equal(existsSync(join(m.home, "package.json")), false);
});

test("the plugin is written executable with the four placeholders replaced", async () => {
  const m = machine();
  await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(statSync(PLUGIN(m)).mode & 0o777, 0o755);
  assert.equal(
    readFileSync(PLUGIN(m), "utf8"),
    `#!/bin/bash\nNODE="${NVM_NODE}"\nCLI="${APP(m)}/cli.js"\nSTATUS="${m.home}/Library/Application Support/corlecti-meter/status.json"\nLABEL="com.corlecti.meter"\necho "$NODE $CLI $STATUS $LABEL"\n`,
  );
});

test("install fills __STALE_AFTER__ with three times the job interval, never under an hour", async () => {
  for (const [config, seconds] of [
    [{}, 3600],
    [{ service: { intervalSeconds: 3600 } }, 10800],
  ] as const) {
    const m = machine();
    writeConfig(m, config);
    writeFileSync(m.plugin, 'STALE_AFTER="__STALE_AFTER__"\n');
    const result = await runMeter(m, ["install"], { exec: recorder().exec });
    assert.equal(result.code, 0, result.err);
    assert.equal(readFileSync(PLUGIN(m), "utf8"), `STALE_AFTER="${seconds}"\n`);
  }
});

test("install fills __LOG__ with the stderr log of the job", async () => {
  const m = machine();
  writeFileSync(m.plugin, 'LOG="__LOG__"\n');
  const result = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(PLUGIN(m), "utf8"), `LOG="${m.home}/Library/Logs/corlecti-meter/sync.err.log"\n`);
});

// A plugin file or a plist that is a symbolic link (the usual way to develop a SwiftBar plugin: link the repository's file into
// the plugin folder) would be written THROUGH: the tracked template of the repository would be overwritten with the rendered copy.
async function linked(
  path: (m: Machine) => string,
  into: string,
): Promise<{ m: Machine; tracked: string; before: string[] }> {
  const m = machine();
  const repo = join(m.home, into, "repo", "swiftbar");
  mkdirSync(repo, { recursive: true });
  const tracked = join(repo, "template.sh");
  writeFileSync(tracked, TRACKED);
  mkdirSync(join(path(m), ".."), { recursive: true });
  symlinkSync(tracked, path(m));
  return { m, tracked, before: filesUnder(m.home) };
}

const TRACKED = "#!/bin/bash\n# the tracked template with __NODE__\n";

// into the repository under the owner's Documents folder (refused for either reason) and into a folder of no special kind (the link itself)
for (const [into, reason] of [
  ["Documents", /lies under ~\/Documents|is a symbolic link/],
  ["dev", /is a symbolic link/],
] as const) {
  test(`a plugin file that is a symbolic link into ${into} is refused: install would write through it`, async () => {
    const { m, tracked, before } = await linked(PLUGIN, into);
    const rec = recorder();
    for (const argv of [["install"], ["install", "--dry-run"]]) {
      const result = await runMeter(m, argv, { exec: rec.exec });
      assert.equal(result.code, 2, `${argv.join(" ")}: ${result.err}`);
      assert.match(result.err, reason);
    }
    assert.equal(readFileSync(tracked, "utf8"), TRACKED);
    assert.deepEqual(filesUnder(m.home), before, "nothing was written");
    assert.deepEqual(rec.calls, []);
  });

  test(`a plist that is a symbolic link into ${into} is refused too`, async () => {
    const { m, tracked, before } = await linked(PLIST, into);
    const rec = recorder();
    const result = await runMeter(m, ["install"], { exec: rec.exec });
    assert.equal(result.code, 2, result.err);
    assert.match(result.err, reason);
    assert.equal(readFileSync(tracked, "utf8"), TRACKED);
    assert.deepEqual(filesUnder(m.home), before);
    assert.deepEqual(rec.calls, []);
  });
}

test("uninstall removes a symbolic link plugin file as the link it is and leaves what it points at", async () => {
  const { m, tracked } = await linked(PLUGIN, "dev");
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.throws(() => lstatSync(PLUGIN(m)), /ENOENT/);
  assert.equal(readFileSync(tracked, "utf8"), TRACKED);
});

test("the plugin folder inside appDir is refused: uninstall would empty it", async () => {
  const m = machine();
  writeConfig(m, { appDir: `${m.home}/app5`, service: { swiftbarPluginDir: `${m.home}/app5/plugins` } });
  const rec = recorder();
  for (const argv of [["install"], ["uninstall"]]) {
    const result = await runMeter(m, argv, { exec: rec.exec });
    assert.equal(result.code, 2, `${argv.join(" ")}: ${result.err}`);
    assert.match(result.err, /appDir .* is or contains the SwiftBar plugin folder/);
  }
  assert.deepEqual(filesUnder(m.home), [".config/corlecti-meter/config.json"]);
});

// An appDir that holds something already and was not made by `meter install` is somebody's folder: install would overwrite
// their package.json and cli.js, and uninstall would delete them. The marker, written last, says "this one is mine".
const MARKER = ".corlecti-meter-install";

test("install refuses an appDir that is not empty and has no install marker, and writes nothing", async () => {
  for (const files of [["package.json"], ["cli.js"], ["notes.txt"]]) {
    const m = machine();
    const app = APP(m);
    mkdirSync(app, { recursive: true });
    for (const file of files) writeFileSync(join(app, file), `mine: ${file}`);
    const before = filesUnder(m.home);
    const rec = recorder();
    for (const argv of [["install"], ["install", "--dry-run"]]) {
      const result = await runMeter(m, argv, { exec: rec.exec });
      assert.equal(result.code, 2, `${files} ${argv.join(" ")}: ${result.err}`);
      assert.match(result.err, /is not empty and was not made by meter install/);
    }
    for (const file of files) assert.equal(readFileSync(join(app, file), "utf8"), `mine: ${file}`);
    assert.deepEqual(filesUnder(m.home), before, `${files}: nothing written`);
    assert.deepEqual(rec.calls, []);
  }
});

test("an appDir that exists and is empty is fine", async () => {
  const m = machine();
  mkdirSync(APP(m), { recursive: true });
  const result = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
});

test("install writes the marker and it lists what install wrote", async () => {
  const m = machine();
  await runMeter(m, ["install"], { exec: recorder().exec });
  assert.deepEqual(JSON.parse(readFileSync(join(APP(m), MARKER), "utf8")), {
    files: ["cli.js", "lib/greeting.js", "package.json"],
  });
});

// The marker goes FIRST and lists what is about to be written, so an install that dies half-way (a full disk) leaves a folder that
// is still install's own: the rerun is not refused and uninstall can clean it up. The failure is injected: the copy is asked for a
// file the build does not have, after cli.js and lib/greeting.js were copied.
test("an install that dies after the marker leaves the marker, listing what it was about to write", () => {
  const m = machine();
  assert.throws(
    () => copyApp(m.dist, APP(m), ["cli.js", "lib/greeting.js", "no-such-file.js", "package.json"]),
    /ENOENT/,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(APP(m), MARKER), "utf8")), {
    files: ["cli.js", "lib/greeting.js", "no-such-file.js", "package.json"],
  });
});

test("an install that died half-way can be run again", async () => {
  const m = machine();
  assert.throws(() => copyApp(m.dist, APP(m), ["cli.js", "no-such-file.js", "package.json"]), /ENOENT/);
  const again = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(filesUnder(APP(m)), [
    MARKER,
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

test("uninstall after an install that died half-way removes what was copied and the folder", async () => {
  const m = machine();
  assert.throws(
    () => copyApp(m.dist, APP(m), ["cli.js", "lib/greeting.js", "no-such-file.js", "package.json"]),
    /ENOENT/,
  );
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.equal(existsSync(APP(m)), false);
});

// Finder drops a `.DS_Store` into any folder the owner looks at: it is not "something in the folder".
test("an appDir that holds only Finder's .DS_Store counts as empty: install and its dry run go ahead", async () => {
  const m = machine();
  mkdirSync(APP(m), { recursive: true });
  writeFileSync(join(APP(m), ".DS_Store"), "finder");
  const rec = recorder();
  const dry = await runMeter(m, ["install", "--dry-run"], { exec: rec.exec });
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual(filesUnder(APP(m)), [".DS_Store"], "the dry run wrote nothing");
  const result = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(APP(m)), [
    ".DS_Store",
    MARKER,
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

test("a file of the owner's beside Finder's .DS_Store still makes the appDir foreign", async () => {
  const m = machine();
  mkdirSync(APP(m), { recursive: true });
  writeFileSync(join(APP(m), ".DS_Store"), "finder");
  writeFileSync(join(APP(m), "notes.txt"), "mine");
  const rec = recorder();
  for (const argv of [["install"], ["install", "--dry-run"]]) {
    const result = await runMeter(m, argv, { exec: rec.exec });
    assert.equal(result.code, 2, `${argv.join(" ")}: ${result.err}`);
    assert.match(result.err, /is not empty and was not made by meter install/);
  }
  assert.deepEqual(filesUnder(APP(m)), [".DS_Store", "notes.txt"]);
  assert.deepEqual(rec.calls, []);
});

test("install over its own marker works, and a marker that is not JSON counts as no marker", async () => {
  const m = machine();
  const rec = recorder();
  assert.equal((await runMeter(m, ["install"], { exec: rec.exec })).code, 0);
  writeFileSync(join(APP(m), "extra-of-mine.txt"), "mine");
  const again = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(again.code, 0, again.err);
  assert.equal(readFileSync(join(APP(m), "extra-of-mine.txt"), "utf8"), "mine");
  writeFileSync(join(APP(m), MARKER), "not json");
  const broken = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(broken.code, 2);
  assert.match(broken.err, /is not empty and was not made by meter install/);
});

test("an update removes the files of the version before that the new one does not have, and nothing else", async () => {
  const m = machine();
  mkdirSync(join(m.dist, "old"));
  writeFileSync(join(m.dist, "old", "gone.js"), "export {};\n");
  assert.equal((await runMeter(m, ["install"], { exec: recorder().exec })).code, 0);
  writeFileSync(join(APP(m), "mine.txt"), "a note\n");
  rmSync(join(m.dist, "old"), { recursive: true });
  assert.equal((await runMeter(m, ["install"], { exec: recorder().exec })).code, 0);
  assert.equal(existsSync(join(APP(m), "old")), false);
  assert.equal(readFileSync(join(APP(m), "mine.txt"), "utf8"), "a note\n");
  assert.equal(existsSync(join(APP(m), "cli.js")), true);
  const marker = JSON.parse(readFileSync(join(APP(m), ".corlecti-meter-install"), "utf8"));
  assert.equal(marker.files.includes("old/gone.js"), false);
});

test("a marker that names a file outside the app folder removes nothing there", async () => {
  const m = machine();
  assert.equal((await runMeter(m, ["install"], { exec: recorder().exec })).code, 0);
  const outside = join(APP(m), "..", "outside.txt");
  writeFileSync(outside, "stays\n");
  writeFileSync(
    join(APP(m), ".corlecti-meter-install"),
    JSON.stringify({ files: ["cli.js", "../outside.txt", outside] }),
  );
  assert.equal((await runMeter(m, ["install"], { exec: recorder().exec })).code, 0);
  assert.equal(readFileSync(outside, "utf8"), "stays\n");
});

test("install creates the plugin folder when SwiftBar is not installed yet", async () => {
  const m = machine();
  const pluginDir = join(m.home, "Library", "Application Support", "SwiftBar");
  assert.equal(existsSync(pluginDir), false);
  const result = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(existsSync(PLUGIN(m)));
});

test("install twice is idempotent: bootout then bootstrap", async () => {
  const m = machine();
  // the first bootout finds nothing loaded (launchctl refuses), the second finds the job
  let boots = 0;
  const rec = recorder((call) => call.args[0] === "bootout" && ++boots === 1);
  const first = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(first.code, 0, first.err);
  const files = filesUnder(m.home);
  const plist = readFileSync(PLIST(m), "utf8");
  const second = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(
    rec.calls.map((call) => call.args[0]),
    ["bootout", "bootstrap", "bootout", "bootstrap"],
  );
  assert.deepEqual(filesUnder(m.home), files);
  assert.equal(readFileSync(PLIST(m), "utf8"), plist);
});

test("a bootstrap that launchctl refuses exits 1 and says the job did not load", async () => {
  const m = machine();
  const rec = recorder((call) => call.args[0] === "bootstrap");
  const result = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(result.code, 1);
  assert.match(
    result.err,
    /the files are in place but the job did not load after 3 attempts: .*bootstrap failed/,
  );
  assert.ok(existsSync(PLIST(m)));
});

test("a bootstrap that fails once (the old job is not gone yet) is tried again after one second and loads", async () => {
  const m = machine();
  let boots = 0;
  const rec = recorder((call) => call.args[0] === "bootstrap" && ++boots === 1);
  const waits: number[] = [];
  const result = await runMeter(m, ["install"], {
    exec: rec.exec,
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(
    rec.calls.map((call) => call.args[0]),
    ["bootout", "bootstrap", "bootstrap"],
  );
  assert.deepEqual(waits, [1000]);
  assert.equal(result.err, "");
  assert.ok(result.out.includes("loaded gui/501/com.corlecti.meter\n"));
});

test("a bootstrap that keeps failing is tried three times, then exits 1 naming the attempts", async () => {
  const m = machine();
  const rec = recorder((call) => call.args[0] === "bootstrap");
  const waits: number[] = [];
  const result = await runMeter(m, ["install"], {
    exec: rec.exec,
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  assert.equal(result.code, 1);
  assert.deepEqual(
    rec.calls.map((call) => call.args[0]),
    ["bootout", "bootstrap", "bootstrap", "bootstrap"],
  );
  assert.deepEqual(waits, [1000, 1000]);
  assert.equal(
    result.err,
    `install: the files are in place but the job did not load after 3 attempts: ${LAUNCHCTL} bootstrap failed\n`,
  );
});

test("dry runs call exec zero times", async () => {
  const m = machine();
  const rec = recorder();
  const installed = await runMeter(m, ["install", "--dry-run"], { exec: rec.exec });
  const removed = await runMeter(m, ["uninstall", "--dry-run"], { exec: rec.exec });
  const withData = await runMeter(m, ["uninstall", "--dry-run", "--delete-data"], { exec: rec.exec });
  assert.deepEqual([installed.code, removed.code, withData.code], [0, 0, 0]);
  assert.deepEqual(rec.calls, []);
});

test("a config path under Documents is refused with exit 2 and nothing written", async () => {
  const cases: [string, (home: string) => Record<string, unknown>][] = [
    ["dbPath", (home) => ({ dbPath: `${home}/Documents/meter/meter.db` })],
    ["statusPath", (home) => ({ statusPath: `${home}/Documents/status.json` })],
    ["lockDir", (home) => ({ lockDir: `${home}/Documents/lock` })],
    ["appDir", (home) => ({ appDir: `${home}/Documents/app` })],
    [
      "service.swiftbarPluginDir",
      (home) => ({ service: { swiftbarPluginDir: `${home}/Documents/Plugins` } }),
    ],
  ];
  for (const [name, config] of cases) {
    const m = machine();
    writeConfig(m, config(m.home));
    const rec = recorder();
    for (const argv of [["install"], ["uninstall"], ["uninstall", "--delete-data"]]) {
      const result = await runMeter(m, argv, { exec: rec.exec });
      assert.equal(result.code, 2, `${name} ${argv.join(" ")}: ${result.err}`);
      assert.match(result.err, /lies under ~\/Documents/, name);
    }
    assert.deepEqual(filesUnder(m.home), [".config/corlecti-meter/config.json"], `${name}: nothing written`);
    assert.deepEqual(readdirSync(m.home), [".config"], `${name}: no folder created`);
    assert.deepEqual(rec.calls, [], `${name}: nothing run`);
  }
});

test("a Documents path in another letter case is refused", async () => {
  for (const folder of ["documents", "DOCUMENTS"]) {
    const m = machine();
    writeConfig(m, { appDir: `${m.home}/${folder}/app` });
    const result = await runMeter(m, ["install"], { exec: recorder().exec });
    assert.equal(result.code, 2, `${folder}: ${result.err}`);
    assert.deepEqual(filesUnder(m.home), [".config/corlecti-meter/config.json"]);
  }
});

test("appDir equal to / above dbPath, lockDir or HOME is refused by install and uninstall, meter.db survives", async () => {
  const cases: [string, (home: string) => Record<string, unknown>][] = [
    ["equal to dbPath", (home) => ({ dbPath: `${home}/data/meter.db`, appDir: `${home}/data/meter.db` })],
    ["above dbPath", (home) => ({ dbPath: `${home}/data/meter.db`, appDir: `${home}/data` })],
    [
      "equal to lockDir",
      (home) => ({ dbPath: `${home}/data/meter.db`, lockDir: `${home}/x`, appDir: `${home}/x` }),
    ],
    ["HOME", (home) => ({ dbPath: `${home}/data/meter.db`, appDir: home })],
  ];
  for (const [name, config] of cases) {
    const m = machine();
    writeConfig(m, config(m.home));
    mkdirSync(join(m.home, "data"), { recursive: true });
    writeFileSync(join(m.home, "data", "meter.db"), "history");
    const rec = recorder();
    for (const argv of [["install"], ["uninstall"], ["uninstall", "--delete-data"]]) {
      const result = await runMeter(m, argv, { exec: rec.exec });
      assert.equal(result.code, 2, `${name} ${argv.join(" ")}: ${result.err}`);
      assert.match(result.err, /appDir .* is or contains/, name);
    }
    assert.equal(
      readFileSync(join(m.home, "data", "meter.db"), "utf8"),
      "history",
      `${name}: meter.db survives`,
    );
    assert.deepEqual(rec.calls, [], `${name}: nothing run`);
  }
});

test("a child folder named ..data inside appDir is refused like any other: install, uninstall and --delete-data, nothing written, meter.db survives", async () => {
  const cases: [string, (home: string) => Record<string, unknown>][] = [
    ["dbPath", (home) => ({ appDir: `${home}/app3`, dbPath: `${home}/app3/..data/meter.db` })],
    ["statusPath", (home) => ({ appDir: `${home}/app3`, statusPath: `${home}/app3/..data/status.json` })],
    ["lockDir", (home) => ({ appDir: `${home}/app3`, lockDir: `${home}/app3/..data` })],
  ];
  for (const [name, config] of cases) {
    const m = machine();
    writeConfig(m, config(m.home));
    mkdirSync(join(m.home, "app3", "..data"), { recursive: true });
    writeFileSync(join(m.home, "app3", "..data", "meter.db"), "history");
    const rec = recorder();
    for (const argv of [["install"], ["uninstall"], ["uninstall", "--delete-data"]]) {
      const result = await runMeter(m, argv, { exec: rec.exec });
      assert.equal(result.code, 2, `${name} ${argv.join(" ")}: ${result.err}`);
      assert.match(result.err, /appDir .* is or contains/, name);
    }
    assert.equal(readFileSync(join(m.home, "app3", "..data", "meter.db"), "utf8"), "history", name);
    assert.deepEqual(
      filesUnder(m.home),
      [".config/corlecti-meter/config.json", "app3/..data/meter.db"],
      name,
    );
    assert.deepEqual(rec.calls, [], `${name}: nothing run`);
  }
});

test("--db, --config and --json are refused: the job reads the default config and takes no flags", async () => {
  const m = machine();
  const rec = recorder();
  writeFileSync(join(m.home, "c.json"), "{}");
  for (const flag of [["--db", join(m.home, "x.db")], ["--config", join(m.home, "c.json")], ["--json"]]) {
    for (const command of ["install", "uninstall"]) {
      const result = await runMeter(m, [command, ...flag], { exec: rec.exec });
      assert.equal(result.code, 2, `${command} ${flag.join(" ")}`);
      assert.match(result.err, /not accepted/);
    }
  }
  assert.deepEqual(readdirSync(m.home), ["c.json"]);
  assert.deepEqual(rec.calls, []);
});

test("METER_STATUS, METER_DB, METER_LOCK_DIR and METER_APP_DIR in the shell are refused: the job does not get them", async () => {
  for (const name of ["METER_STATUS", "METER_DB", "METER_LOCK_DIR", "METER_APP_DIR"]) {
    const m = machine();
    const rec = recorder();
    for (const argv of [
      ["install"],
      ["install", "--dry-run"],
      ["uninstall"],
      ["uninstall", "--delete-data"],
    ]) {
      const result = await runMeter(m, argv, {
        exec: rec.exec,
        env: { [name]: join(m.home, "elsewhere", "x") },
      });
      assert.equal(result.code, 2, `${name} ${argv.join(" ")}: ${result.out}${result.err}`);
      assert.match(result.err, new RegExp(`${name} is set in this shell`));
    }
    assert.deepEqual(readdirSync(m.home), [], `${name}: nothing written`);
    assert.deepEqual(rec.calls, [], `${name}: nothing run`);
  }
});

test("an empty METER_STATUS is no setting and does not stop an install", async () => {
  const m = machine();
  const result = await runMeter(m, ["install", "--dry-run"], { env: { METER_STATUS: "", METER_NOW: NOW } });
  assert.equal(result.code, 0, result.err);
});

test("a node path the plugin cannot carry is refused before anything is written", async () => {
  const m = machine();
  const rec = recorder();
  const result = await runMeter(m, ["install"], { exec: rec.exec, nodePath: '/Users/you"s/bin/node' });
  assert.equal(result.code, 2, result.err);
  assert.match(result.err, /the node path .* has a character the menu bar plugin cannot carry/);
  assert.deepEqual(readdirSync(m.home), []);
  assert.deepEqual(rec.calls, []);
});

test("every call of a real run goes through the injected recorder, none is a bootout of the real label outside a test that injects it", async () => {
  // without an exec the commands cannot be built, so a test that forgets one never reaches launchctl or security
  // @ts-expect-error exec is required: a missing one is a type error
  assert.throws(() => installCommand({}), /need an exec runner/);
  // @ts-expect-error exec is required: a missing one is a type error
  assert.throws(() => uninstallCommand({}), /need an exec runner/);
  assert.throws(() => installCommand({ exec: "launchctl" as never }), /need an exec runner/);

  // a real install and uninstall on a temp HOME: every call is recorded, and only the two programs the plan names
  const m = machine();
  const rec = recorder();
  await runMeter(m, ["install"], { exec: rec.exec });
  await runMeter(m, ["uninstall"], { exec: rec.exec });
  assert.ok(rec.calls.length >= 4);
  for (const call of rec.calls) assert.ok([LAUNCHCTL, "/usr/bin/security"].includes(call.file), call.file);

  // the real runner is reachable from the registration of the commands and from the hook's run, and from nowhere else
  const sources = (dir: string): string[] =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => join(entry.parentPath, entry.name));
  const users = (needle: string) =>
    sources("src")
      .filter((file) => readFileSync(file, "utf8").includes(needle))
      .sort();
  assert.deepEqual(users("realExec"), ["src/cli/index.ts", "src/hook/run.ts", "src/service/exec.ts"]);
  assert.deepEqual(
    users("node:child_process").filter((file) => file.startsWith("src/service") || /install/.test(file)),
    ["src/service/exec.ts"],
  );
});

test("no output of install, uninstall or the plugin contains the key", async () => {
  const m = machine();
  writeConfig(m, TWO_TARGETS);
  const rec = recorder();
  const env = { CORLECTI_MAP_KEY: "mmap_test_fake" };
  const outputs = [
    await runMeter(m, ["install", "--dry-run"], { exec: rec.exec, env }),
    await runMeter(m, ["install"], { exec: rec.exec, env }),
    await runMeter(m, ["uninstall", "--dry-run"], { exec: rec.exec, env }),
    await runMeter(m, ["uninstall"], { exec: rec.exec, env }),
  ];
  const seen = [
    ...outputs.flatMap((ran) => [ran.out, ran.err]),
    ...rec.calls.flatMap((call) => [call.file, ...call.args]),
  ];
  assert.deepEqual(
    outputs.map((ran) => ran.code),
    [0, 0, 0, 0],
  );
  assert.ok(rec.calls.length > 0);
  for (const text of seen) assert.ok(!text.includes("mmap_test_fake"), text);

  // positive control: the same scan over the files of a machine does find a planted key
  await runMeter(m, ["install"], { exec: rec.exec, env });
  const everyFile = () => filesUnder(m.home).map((file) => readFileSync(join(m.home, file), "utf8"));
  assert.ok(
    everyFile().every((text) => !text.includes("mmap_test_fake")),
    "no installed file holds the key",
  );
  writeFileSync(join(m.home, "planted.txt"), "mmap_test_fake");
  assert.ok(
    everyFile().some((text) => text.includes("mmap_test_fake")),
    "the scan can see a key",
  );
});

test("no test outside tests/service names install or uninstall: the default command list holds the real runner", () => {
  // `commands` of src/cli/index.ts carries `installCommand({ exec: realExec })`; a test that runs `main(["uninstall"], io)`
  // on it would boot out the real job and delete the real Keychain item, whatever its HOME says
  const offenders = readdirSync("tests", { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.startsWith(join("tests", "service")))
    .filter((file) => /["'`](install|uninstall)["'`]/.test(readFileSync(file, "utf8")));
  assert.deepEqual(offenders, []);
});

test("a test that runs doctor or setup on the default command list gives --dry-run: the list holds the real runner", () => {
  const offenders = readdirSync("tests", { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => file !== join("tests", "service", "install.test.ts"))
    .filter((file) => !/doctorCommand\(|setupCommand\(/.test(readFileSync(file, "utf8")))
    .flatMap((file) => readFileSync(file, "utf8").split("\n"))
    .filter((line) => /\["(doctor|setup)"/.test(line) && !line.includes("--dry-run"));
  assert.deepEqual(
    offenders.filter((line) => !line.includes("--nope")),
    [],
  );
});

test("install prints no Keychain key line while no target has a board", async () => {
  const m = machine();
  writeConfig(m, {});
  const dry = await runMeter(m, ["install", "--dry-run"]);
  const real = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(dry.code, 0, dry.err);
  assert.equal(real.code, 0, real.err);
  for (const text of [dry.out, real.out]) {
    assert.ok(!text.includes("Map key"), text);
    assert.ok(!text.includes("add-generic-password"), text);
  }
});
