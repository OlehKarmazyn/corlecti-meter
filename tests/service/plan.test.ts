import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, type PublishTarget } from "../../src/config/index.js";
import { defaultConfig } from "../../src/config/schema.js";
import { installPlan } from "../../src/service/plan.js";
import { renderPlist } from "../../src/service/plist.js";
import { renderPlugin } from "../../src/service/plugin.js";

// The plan is pure: a fake home, no disk (except the one test that needs a real symlink).

const HOME = "/Users/you";
const NODE = "/Users/you/.nvm/versions/node/v22.20.0/bin/node";
const input = {
  nodePath: NODE,
  uid: 501,
  appFiles: ["cli.js", "cli/index.js"],
  configPath: `${HOME}/.config/corlecti-meter/config.json`,
};
const env = { HOME };
const config = () => defaultConfig(HOME, "UTC");

const refusal = (pattern: RegExp) => (error: unknown) =>
  error instanceof ConfigError && pattern.test(error.message);

test("a relative node path is refused", () => {
  assert.throws(() => installPlan(config(), env, { ...input, nodePath: "node" }), refusal(/not absolute/));
  assert.throws(
    () => installPlan(config(), env, { ...input, nodePath: "./bin/node" }),
    refusal(/not absolute/),
  );
});

test("a build without cli.js is refused", () => {
  assert.throws(
    () => installPlan(config(), env, { ...input, appFiles: ["cli/index.js"] }),
    refusal(/no cli.js/),
  );
});

test("a HOME that is not an absolute path is refused", () => {
  assert.throws(() => installPlan(config(), {}, input), refusal(/HOME is not an absolute path/));
  assert.throws(
    () => installPlan(config(), { HOME: "home" }, input),
    refusal(/HOME is not an absolute path/),
  );
});

test("the plan names the app copy, the plist, the plugin and the logs, and one account per target", () => {
  const cfg = config();
  const base = cfg.targets[0] as PublishTarget;
  cfg.targets = [
    { ...base, name: "default", boardId: "b1" },
    { ...base, name: "public", boardId: "b2" },
  ];
  const plan = installPlan(cfg, env, input);
  assert.deepEqual(plan.entries, [
    {
      label: "app copy",
      path: "/Users/you/Library/Application Support/corlecti-meter/app",
      note: "3 files, package.json included",
    },
    {
      label: "notifier app",
      path: "/Users/you/Library/Application Support/corlecti-meter/app/Corlecti Meter.app",
      note: null,
    },
    {
      label: "launchd plist",
      path: "/Users/you/Library/LaunchAgents/com.corlecti.meter.plist",
      note: null,
    },
    {
      label: "menu bar plugin",
      path: "/Users/you/Library/Application Support/SwiftBar/Plugins/corlecti-meter.1m.sh",
      note: null,
    },
    { label: "logs", path: "/Users/you/Library/Logs/corlecti-meter", note: null },
  ]);
  assert.deepEqual(plan.accounts, ["default", "public"]);
  assert.deepEqual(plan.appFiles, ["cli.js", "cli/index.js", "package.json"]);
});

test("nothing in plist, plugin or plan resolves under HOME/Documents", () => {
  const plan = installPlan(config(), env, input);
  const plist = renderPlist({
    label: plan.label,
    nodePath: plan.nodePath,
    cliPath: plan.cliPath,
    tickSeconds: plan.tickSeconds,
    stdoutPath: plan.stdoutPath,
    stderrPath: plan.stderrPath,
  });
  const plugin = renderPlugin('NODE="__NODE__" CLI="__CLI__" STATUS="__STATUS__" LABEL="__LABEL__"', {
    node: plan.nodePath,
    cli: plan.cliPath,
    status: plan.statusPath,
    label: plan.label,
    staleAfterSeconds: 10800,
    logPath: plan.stderrPath,
    spool: "/x/spool/last.json",
    lock: "/x/meter.lock",
  });
  for (const [what, text] of [
    ["plan", JSON.stringify(plan)],
    ["plist", plist],
    ["plugin", plugin],
  ] as const) {
    assert.ok(!/documents/i.test(text), `${what} names a Documents path: ${text}`);
  }
});

test("a path under Documents is refused for every path the install writes or points at", () => {
  const cases: [string, (cfg: ReturnType<typeof config>) => void, RegExp][] = [
    ["dbPath", (cfg) => (cfg.dbPath = `${HOME}/Documents/meter/meter.db`), /dbPath is .*under ~\/Documents/],
    ["statusPath", (cfg) => (cfg.statusPath = `${HOME}/Documents/status.json`), /statusPath is /],
    ["lockDir", (cfg) => (cfg.lockDir = `${HOME}/Documents/lock`), /lockDir is /],
    ["appDir", (cfg) => (cfg.appDir = `${HOME}/Documents/app`), /appDir is /],
    [
      "plugin folder",
      (cfg) => (cfg.service.swiftbarPluginDir = `${HOME}/Documents/Plugins`),
      /plugin folder is /,
    ],
  ];
  for (const [name, change, pattern] of cases) {
    const cfg = config();
    change(cfg);
    assert.throws(() => installPlan(cfg, env, input), refusal(pattern), name);
  }
  assert.throws(
    () => installPlan(config(), env, { ...input, nodePath: `${HOME}/Documents/bin/node` }),
    refusal(/node binary is /),
  );
});

test("Desktop, Downloads and iCloud Drive are refused like Documents, and the message names the folder", () => {
  const cases: [string, RegExp][] = [
    [`${HOME}/Desktop/meter/meter.db`, /^dbPath is .*, which lies under ~\/Desktop: /],
    [`${HOME}/Downloads/meter.db`, /^dbPath is .*, which lies under ~\/Downloads: /],
    [
      `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/meter.db`,
      /^dbPath is .*, which lies under ~\/Library\/Mobile Documents \(iCloud Drive\): /,
    ],
    [`${HOME}/Documents/meter.db`, /^dbPath is .*, which lies under ~\/Documents: /],
  ];
  for (const [path, pattern] of cases) {
    const cfg = config();
    cfg.dbPath = path;
    assert.throws(() => installPlan(cfg, env, input), refusal(pattern), path);
  }
});

test("the Library folder itself and a folder beside a protected one are accepted", () => {
  for (const path of [`${HOME}/Library/meter/meter.db`, `${HOME}/Desktop-old/meter.db`]) {
    const cfg = config();
    cfg.dbPath = path;
    assert.doesNotThrow(() => installPlan(cfg, env, input), path);
  }
});

test("a Documents path in another letter case is refused", () => {
  for (const folder of ["documents", "DOCUMENTS", "DocuMents"]) {
    const cfg = config();
    cfg.dbPath = `${HOME}/${folder}/meter.db`;
    assert.throws(() => installPlan(cfg, env, input), refusal(/dbPath is /), folder);
  }
  const cfg = config();
  cfg.dbPath = `${HOME}/Documents`;
  assert.throws(() => installPlan(cfg, env, input), refusal(/dbPath is /), "the folder itself");
});

test("a folder that only starts with the same letters is not the blocked folder", () => {
  const cfg = config();
  cfg.dbPath = `${HOME}/Documents-archive/meter.db`;
  assert.doesNotThrow(() => installPlan(cfg, env, input));
});

test("a symlink that leads into Documents is refused", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-plan-"));
  mkdirSync(join(home, "Documents", "meter"), { recursive: true });
  mkdirSync(join(home, "Library"));
  symlinkSync(join(home, "Documents", "meter"), join(home, "Library", "link"));
  const cfg = defaultConfig(home, "UTC");
  cfg.appDir = join(home, "Library", "link", "app");
  assert.throws(
    () => installPlan(cfg, { HOME: home }, { ...input, configPath: join(home, "config.json") }),
    refusal(/appDir is /),
  );
});

test("appDir equal to or above the database, the lock, the status file, the config or HOME is refused", () => {
  const support = `${HOME}/Library/Application Support/corlecti-meter`;
  const cases: [string, string][] = [
    ["equal to dbPath", `${support}/meter.db`],
    ["above dbPath", support],
    ["above everything", `${HOME}/Library`],
    ["HOME itself", HOME],
    ["above HOME", "/Users"],
    ["the root", "/"],
    ["above the config file", `${HOME}/.config`],
  ];
  for (const [name, appDir] of cases) {
    const cfg = config();
    cfg.appDir = appDir;
    assert.throws(() => installPlan(cfg, env, input), refusal(/appDir .* is or contains /), name);
  }
});

test("appDir beside the database, inside the lock folder, is the default and is accepted", () => {
  const plan = installPlan(config(), env, input);
  assert.equal(plan.appDir, "/Users/you/Library/Application Support/corlecti-meter/app");
  assert.equal(plan.lockDir, "/Users/you/Library/Application Support/corlecti-meter");
});

test("a child folder whose name starts with two dots is inside appDir: dbPath, statusPath and lockDir", () => {
  const cases: [string, (cfg: ReturnType<typeof config>) => void, string][] = [
    ["dbPath", (cfg) => (cfg.dbPath = `${HOME}/app3/..data/meter.db`), "dbPath"],
    ["statusPath", (cfg) => (cfg.statusPath = `${HOME}/app3/..x/status.json`), "statusPath"],
    ["lockDir", (cfg) => (cfg.lockDir = `${HOME}/app3/..lock`), "lockDir"],
  ];
  for (const [name, change, label] of cases) {
    const cfg = config();
    cfg.appDir = `${HOME}/app3`;
    change(cfg);
    assert.throws(
      () => installPlan(cfg, env, input),
      refusal(new RegExp(`appDir ${HOME}/app3 is or contains ${label}`)),
      name,
    );
  }
});

test("a sibling whose name only starts with appDir's name is not inside it", () => {
  const cfg = config();
  cfg.appDir = `${HOME}/app3`;
  cfg.dbPath = `${HOME}/app3-data/meter.db`;
  cfg.statusPath = `${HOME}/app3.status.json`;
  cfg.lockDir = `${HOME}/app3lock`;
  assert.doesNotThrow(() => installPlan(cfg, env, input));
});

test("each of dbPath, statusPath and lockDir inside appDir refuses on its own", () => {
  const cases: [string, (cfg: ReturnType<typeof config>) => void][] = [
    ["dbPath", (cfg) => (cfg.dbPath = `${HOME}/app3/data/meter.db`)],
    ["statusPath", (cfg) => (cfg.statusPath = `${HOME}/app3/status.json`)],
    ["lockDir", (cfg) => (cfg.lockDir = `${HOME}/app3/lock`)],
  ];
  for (const [label, change] of cases) {
    const cfg = config();
    cfg.appDir = `${HOME}/app3`;
    change(cfg);
    assert.throws(
      () => installPlan(cfg, env, input),
      refusal(new RegExp(`appDir ${HOME}/app3 is or contains ${label} `)),
      label,
    );
  }
});

test("the stale-after time must be a positive whole number of seconds", () => {
  const values = {
    node: NODE,
    cli: "/x/cli.js",
    status: "/x/status.json",
    label: "com.corlecti.meter",
    logPath: "/x/sync.err.log",
    spool: "/x/spool/last.json",
    lock: "/x/meter.lock",
  };
  for (const staleAfterSeconds of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => renderPlugin('STALE_AFTER="__STALE_AFTER__"', { ...values, staleAfterSeconds }),
      refusal(/not a positive whole number of seconds/),
      String(staleAfterSeconds),
    );
  }
  assert.equal(
    renderPlugin('STALE_AFTER="__STALE_AFTER__"', { ...values, staleAfterSeconds: 10800 }),
    'STALE_AFTER="10800"',
  );
});
