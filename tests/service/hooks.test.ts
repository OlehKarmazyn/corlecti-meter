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
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hooksCommands } from "../../src/cli/hooks.js";
import { main } from "../../src/cli/index.js";
import { defaultConfig } from "../../src/config/schema.js";
import { hooksState } from "../../src/service/hooks.js";

// `meter hooks install|uninstall` on a machine that is a temp HOME: Claude Code's folder and an installed app copy holding
// `hook.js`. Never the real HOME.

const argv = (line: string): string[] => line.split(" ").slice(1);

const NODE = "/opt/node-22/bin/node";
const SUPPORT = (home: string) => join(home, "Library", "Application Support", "corlecti-meter");
const APP = (home: string) => join(SUPPORT(home), "app");
const SETTINGS = (home: string) => join(home, ".claude", "settings.json");
const BACKUP = (home: string) => `${SETTINGS(home)}.meter-backup`;
const OURS = (home: string, node = NODE) =>
  `if [ -x '${node}' ] && [ -f '${APP(home)}/hook.js' ]; then '${node}' '${APP(home)}/hook.js'; fi`;
const ASKS = "permission_prompt|elicitation_dialog|elicitation_url_dialog";
const hook = (command: string) => ({ type: "command", command, async: true });
/** The three events as JSON on one line. */
const THREE = (command: string) =>
  `"Stop":[${JSON.stringify({ hooks: [hook(command)] })}],` +
  `"StopFailure":[${JSON.stringify({ hooks: [hook(command)] })}],` +
  `"Notification":[${JSON.stringify({ matcher: ASKS, hooks: [hook(command)] })}]`;

function machine(settings: string | null): string {
  const home = mkdtempSync(join(tmpdir(), "meter-hooks-home-"));
  mkdirSync(join(home, ".claude"));
  if (settings !== null) writeFileSync(SETTINGS(home), settings);
  mkdirSync(APP(home), { recursive: true });
  writeFileSync(join(APP(home), "hook.js"), "// the hook\n");
  return home;
}

async function meter(home: string, args: string[], nodePath = NODE, env: Record<string, string> = {}) {
  let out = "";
  let err = "";
  const code = await main(
    args,
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: home, ...env },
    },
    hooksCommands({ nodePath }),
  );
  return { code, out, err };
}

const install = (home: string, node = NODE) => meter(home, argv("meter hooks install"), node);
const uninstall = (home: string) => meter(home, argv("meter hooks uninstall"));
const read = (home: string) => readFileSync(SETTINGS(home), "utf8");

/** Every file below `dir` with its bytes: a dry run must leave this as it was. */
function snapshot(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, name);
    found[name] = statSync(path).isDirectory() ? "" : readFileSync(path, "base64");
  }
  return found;
}

test("install adds our three hooks after what is there, and uninstall gives the same bytes", async () => {
  const before = '{"model":"opus"}';
  const home = machine(before);
  const result = await install(home);
  assert.equal(result.code, 0, result.err);
  assert.equal(read(home), `{"model":"opus","hooks":{${THREE(OURS(home))}}}`);
  assert.equal(readFileSync(BACKUP(home), "utf8"), before);
  assert.equal((await uninstall(home)).code, 0);
  assert.equal(read(home), before);
  assert.equal(existsSync(BACKUP(home)), false);
});

test("no settings.json at all: install writes one, uninstall takes the file away", async () => {
  const home = machine(null);
  assert.equal((await install(home)).code, 0);
  assert.deepEqual(Object.keys(JSON.parse(read(home)).hooks), ["Stop", "StopFailure", "Notification"]);
  assert.equal(statSync(SETTINGS(home)).mode & 0o777, 0o600);
  assert.equal((await uninstall(home)).code, 0);
  assert.equal(existsSync(SETTINGS(home)), false);
});

test("the mode of the file is kept", async () => {
  const home = machine('{"model":"opus"}');
  chmodSync(SETTINGS(home), 0o640);
  await install(home);
  assert.equal(statSync(SETTINGS(home)).mode & 0o777, 0o640);
  assert.equal(statSync(BACKUP(home)).mode & 0o777, 0o640);
});

test("install then uninstall gives the same bytes whatever the layout and whatever hooks are there", async () => {
  const files = [
    "{}",
    "{}\n",
    '{\n  "model": "opus"\n}\n',
    '{"hooks":{}}',
    '{\n  "hooks": {\n    "Stop": [ ]\n  }\n}\n',
    '{\n\t"hooks": {\n\t\t"Stop": [\n\t\t\t{ "hooks": [ { "type": "command", "command": "say done" } ] }\n\t\t]\n\t}\n}\n',
    '{\r\n  "hooks": {\r\n    "PreToolUse": [\r\n      {"matcher": "Bash", "hooks": []}\r\n    ]\r\n  },\r\n  "model": "opus"\r\n}\r\n',
    '{"hooks":{"Notification":[{"matcher":"idle_prompt","hooks":[{"type":"command","command":"a ] b }"}]}]}}',
  ];
  for (const before of files) {
    const home = machine(before);
    assert.equal((await install(home)).code, 0, before);
    assert.notEqual(read(home), before);
    assert.equal((await uninstall(home)).code, 0, before);
    assert.equal(read(home), before);
  }
});

test("install twice changes nothing the second time", async () => {
  const home = machine('{"model":"opus"}');
  await install(home);
  const settings = read(home);
  const result = await install(home);
  assert.equal(result.code, 0);
  assert.match(result.out, /already installed/);
  assert.equal(read(home), settings);
});

test("another node: install repairs our command in place, and uninstall still gives the first bytes", async () => {
  for (const before of ["{}", null, '{\n  "model": "opus"\n}\n']) {
    const home = machine(before);
    await install(home, "/old/node");
    const old = read(home);
    assert.equal((await install(home, "/new/node")).code, 0);
    assert.equal(read(home), old.replaceAll("/old/node", "/new/node"));
    await uninstall(home);
    assert.equal(existsSync(SETTINGS(home)) ? read(home) : null, before);
  }
});

test("our hooks are known in any place of the array, two of ours both go, the others stay", async () => {
  const home = machine(null);
  const own = { hooks: [hook(OURS(home))] };
  const theirs = { hooks: [{ type: "command", command: "say done" }] };
  const mixed = { hooks: [hook(OURS(home, "/old/node")), { type: "command", command: "say more" }] };
  writeFileSync(SETTINGS(home), JSON.stringify({ hooks: { Stop: [own, theirs, mixed, own] } }));
  assert.equal((await uninstall(home)).code, 0);
  assert.equal(
    read(home),
    JSON.stringify({ hooks: { Stop: [theirs, { hooks: [{ type: "command", command: "say more" }] }] } }),
  );
});

test("a command that was edited by hand is not ours: uninstall leaves it and says so", async () => {
  const home = machine(null);
  const edited = JSON.stringify({ hooks: { Stop: [{ hooks: [hook(`${OURS(home)} # mine`)] }] } });
  writeFileSync(SETTINGS(home), edited);
  const result = await uninstall(home);
  assert.equal(result.code, 0);
  assert.match(result.out, /not as meter writes it/);
  assert.equal(read(home), edited);
});

test("uninstall with nothing installed says so and changes nothing", async () => {
  const home = machine('{"model":"opus"}');
  const result = await uninstall(home);
  assert.equal(result.code, 0);
  assert.match(result.out, /not installed/);
  assert.equal(read(home), '{"model":"opus"}');
});

/** What is printed for a file that is not written: the piece to merge in by hand. */
const PIECE = (home: string) => ({
  hooks: {
    Stop: [{ hooks: [hook(OURS(home))] }],
    StopFailure: [{ hooks: [hook(OURS(home))] }],
    Notification: [{ matcher: ASKS, hooks: [hook(OURS(home))] }],
  },
});

test("a settings.json that is a symbolic link is refused: exit 2, the file unchanged, the piece printed", async () => {
  const home = machine(null);
  const real = join(home, "shared-settings.json");
  writeFileSync(real, '{"model":"opus"}');
  symlinkSync(real, SETTINGS(home));
  const result = await install(home);
  assert.equal(result.code, 2);
  assert.match(result.err, /symbolic link/);
  assert.deepEqual(JSON.parse(result.out), PIECE(home));
  assert.equal(readFileSync(real, "utf8"), '{"model":"opus"}');
});

test("a settings.json in a git work tree, with comments or with hooks of another shape is refused", async () => {
  const refused: [string, RegExp][] = [
    ['{"model": "opus" // mine\n}', /not valid JSON/],
    ["[]", /not a JSON object/],
    ['{"hooks":[]}', /"hooks" .* is not an object/],
    ['{"hooks":{"Stop":{}}}', /hooks\.Stop .* is not a list/],
    ['{"hooks":{},"hooks":{}}', /names "hooks" twice/],
    ['{"hooks":{"Stop":[],"Stop":[]}}', /names "Stop" twice/],
  ];
  for (const [before, why] of refused) {
    const home = machine(before);
    const result = await install(home);
    assert.equal(result.code, 2, before);
    assert.match(result.err, why);
    assert.deepEqual(JSON.parse(result.out), PIECE(home));
    assert.equal(read(home), before);
  }
  const home = machine('{"model":"opus"}');
  mkdirSync(join(home, ".git"));
  assert.match((await install(home)).err, /git/);
  assert.equal(read(home), '{"model":"opus"}');
});

test("without the app copy's hook.js install says to run meter install first; without ~/.claude it refuses", async () => {
  const home = machine('{"model":"opus"}');
  rmSync(join(APP(home), "hook.js"));
  const result = await install(home);
  assert.equal(result.code, 2);
  assert.match(result.err, /run `meter install` first/);
  assert.equal(read(home), '{"model":"opus"}');
  rmSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(APP(home), "hook.js"), "");
  assert.equal((await install(home)).code, 2);
  assert.equal(existsSync(join(home, ".claude")), false);
});

test("--db is refused; a --config that is not the default one goes into the command", async () => {
  const home = machine('{"model":"opus"}');
  const refused = await meter(home, [...argv("meter hooks install --db"), join(home, "other.db")]);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /--db is not accepted/);
  const config = join(home, "my config.json");
  writeFileSync(config, "{}");
  assert.equal((await meter(home, [...argv("meter hooks install --config"), config])).code, 0);
  assert.equal(
    JSON.parse(read(home)).hooks.Stop[0].hooks[0].command,
    OURS(home).replace("hook.js'; fi", `hook.js' --config '${config}'; fi`),
  );
  assert.equal((await uninstall(home)).code, 0);
  assert.equal(read(home), '{"model":"opus"}');
});

test("--config that names the default file is not written into the command", async () => {
  const home = machine('{"model":"opus"}');
  const dir = join(home, ".config", "corlecti-meter");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), "{}");
  await meter(home, [...argv("meter hooks install --config"), join(dir, "config.json")]);
  assert.equal(JSON.parse(read(home)).hooks.Stop[0].hooks[0].command, OURS(home));
});

test("install --dry-run and uninstall --dry-run write nothing and say what they would do", async () => {
  const home = machine('{"model":"opus"}');
  const before = snapshot(home);
  const dry = await meter(home, argv("meter hooks install --dry-run"));
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /would add Stop/);
  assert.ok(dry.out.includes(JSON.stringify(OURS(home))), dry.out);
  assert.deepEqual(snapshot(home), before);
  await install(home);
  const installed = snapshot(home);
  const away = await meter(home, argv("meter hooks uninstall --dry-run"));
  assert.equal(away.code, 0, away.err);
  assert.match(away.out, /would take out .*Stop, StopFailure, Notification/);
  assert.deepEqual(snapshot(home), installed);
});

test("install --dry-run shows what it would add before the app is there", async () => {
  const home = machine('{"model":"opus"}');
  rmSync(join(APP(home), "hook.js"), { force: true });
  const dry = await meter(home, argv("meter hooks install --dry-run"));
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /would add Stop/);
  assert.equal(read(home), '{"model":"opus"}');
});

test("the installed command, run by /bin/sh -c, reads stdin and ends 0; without Node or the entry too", async () => {
  const home = machine(null);
  const built = fileURLToPath(new URL("../../src/hook.js", import.meta.url));
  writeFileSync(join(APP(home), "hook.js"), readFileSync(built));
  mkdirSync(join(APP(home), "hook"));
  writeFileSync(join(APP(home), "hook", "gate.js"), readFileSync(join(built, "..", "hook", "gate.js")));
  writeFileSync(join(APP(home), "package.json"), '{"type":"module"}\n');
  await install(home, process.execPath);
  const { command } = JSON.parse(read(home)).hooks.Stop[0].hooks[0];
  const before = snapshot(home);
  for (const line of [command, command.replaceAll(process.execPath, "/gone/bin/node")]) {
    const ran = spawnSync("/bin/sh", ["-c", line], { input: '{"hook_event_name":"Stop"}' });
    assert.equal(ran.status, 0, ran.stderr.toString());
    assert.equal(ran.stdout.toString() + ran.stderr.toString(), "");
  }
  assert.deepEqual(snapshot(home), before);
});

test("hooksState says what is there", async () => {
  const home = machine(null);
  const state = () => hooksState(defaultConfig(home, "UTC"), { HOME: home });
  const write = (value: unknown) => writeFileSync(SETTINGS(home), JSON.stringify(value));
  assert.equal(state(), "not installed");
  await install(home, process.execPath);
  assert.equal(state(), "installed");
  const installed = JSON.parse(read(home));
  write({ ...installed, disableAllHooks: true });
  assert.equal(state(), "switched off");
  write({ hooks: { ...installed.hooks, Notification: [] } });
  assert.equal(state(), "the hook of Notification is gone: run meter hooks install");
  write({ hooks: { Stop: [{ hooks: [hook(`node ${APP(home)}/hook.js`)] }] } });
  assert.equal(state(), "by hand");
  rmSync(SETTINGS(home));
  await install(home, "/gone/bin/node");
  assert.equal(state(), "node /gone/bin/node is gone: run meter hooks install");
  rmSync(SETTINGS(home));
  await install(home, process.execPath);
  rmSync(join(APP(home), "hook.js"));
  assert.equal(state(), `${APP(home)}/hook.js is gone`);
});
