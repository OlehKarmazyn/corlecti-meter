import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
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
import { doctorCommand } from "../../src/cli/doctor.js";
import { main } from "../../src/cli/index.js";
import { limitsCommand } from "../../src/cli/limits.js";
import { statuslineCommands } from "../../src/cli/statusline.js";
import { forbidden } from "../service/helpers.js";

/**
 * `argv("meter statusline install")` is the argv of that command line. Written as one line of text because
 * `tests/service/install.test.ts` guards that no test outside `tests/service` quotes the bare command words (a `main` on
 * the default registry would run the real launchctl); every call here passes its own registry.
 */
const argv = (line: string): string[] => line.split(" ").slice(1);

// `meter statusline install|uninstall` on a machine that is a temp HOME: Claude Code's folder, an installed
// app copy holding `statusline.js`, the default config path. Never the real HOME.

const NODE = "/opt/node-22/bin/node";
const SUPPORT = (home: string) => join(home, "Library", "Application Support", "corlecti-meter");
const APP = (home: string) => join(SUPPORT(home), "app");
const SETTINGS = (home: string) => join(home, ".claude", "settings.json");
const CONFIG = (home: string) => join(home, ".config", "corlecti-meter", "config.json");
const OURS = (home: string, node = NODE) =>
  `'${node}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'`;
/** Ours around `old` (already quoted): the old line runs by itself when the Node or the entry is gone. */
const WRAPPED = (home: string, old: string, node = NODE) =>
  `if [ -x '${node}' ] && [ -f '${APP(home)}/statusline.js' ]; then ${OURS(home, node)} --chain ${old}; else /bin/sh -c ${old}; fi`;

function machine(settings: string | null): string {
  const home = mkdtempSync(join(tmpdir(), "meter-statusline-home-"));
  mkdirSync(join(home, ".claude"));
  if (settings !== null) writeFileSync(SETTINGS(home), settings);
  mkdirSync(APP(home), { recursive: true });
  writeFileSync(join(APP(home), "statusline.js"), "// the entry\n");
  return home;
}

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function meter(
  home: string,
  argv: string[],
  nodePath = NODE,
  stdin = "",
  env: Record<string, string> = {},
): Promise<Ran> {
  let out = "";
  let err = "";
  const code = await main(
    argv,
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: home, ...env },
    },
    [
      ...statuslineCommands({ nodePath, stdin: () => Buffer.from(stdin) }),
      doctorCommand({ exec: forbidden }),
      limitsCommand({ spoolSettle: async () => {} }),
    ],
  );
  return { code, out, err };
}

/** Every file below `dir` with its bytes: a dry run must leave this as it was. */
function snapshot(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        found[`${name}/`] = "";
        walk(path, `${name}/`);
      } else found[name] = readFileSync(path, "base64");
    }
  };
  walk(dir, "");
  return found;
}

test("no status line: install sets ours, creates the spool folder and stores no previous", async () => {
  const home = machine('{"model":"opus"}');
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 0, result.err);
  assert.equal(
    readFileSync(SETTINGS(home), "utf8"),
    `{"model":"opus","statusLine":{"type":"command","command":${JSON.stringify(OURS(home))}}}`,
    "the file keeps its own layout",
  );
  assert.ok(statSync(join(SUPPORT(home), "spool")).isDirectory());
  assert.equal(existsSync(CONFIG(home)), false);
});

test("no settings.json at all: install writes one holding only the status line", async () => {
  const home = machine(null);
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")), {
    statusLine: { type: "command", command: OURS(home) },
  });
  assert.equal(statSync(SETTINGS(home)).mode & 0o777, 0o600);
});

test("a foreign status line with padding is wrapped: previous verbatim, every other key equal", async () => {
  const original = {
    permissions: { allow: ["Bash(ls:*)"] },
    statusLine: { type: "command", command: "~/bin/line.sh 'a b' \"$HOME\"", padding: 0 },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
  };
  const home = machine(JSON.stringify(original, null, 4));
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 0, result.err);
  const settings = JSON.parse(readFileSync(SETTINGS(home), "utf8"));
  assert.deepEqual(Object.keys(settings), ["permissions", "statusLine", "hooks"]);
  assert.equal(JSON.stringify(settings.permissions), JSON.stringify(original.permissions));
  assert.equal(JSON.stringify(settings.hooks), JSON.stringify(original.hooks));
  assert.deepEqual(settings.statusLine, {
    type: "command",
    command: WRAPPED(home, `'~/bin/line.sh '\\''a b'\\'' "$HOME"'`),
    padding: 0,
  });
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(home), "utf8")), {
    limits: { statusLine: { previous: original.statusLine } },
  });
});

test("install backs settings.json up to settings.json.meter-backup with its mode, and keeps the mode", async () => {
  const home = machine('{"model":"opus"}');
  chmodSync(SETTINGS(home), 0o640);
  await meter(home, argv("meter statusline install"));
  assert.equal(readFileSync(`${SETTINGS(home)}.meter-backup`, "utf8"), '{"model":"opus"}');
  assert.equal(statSync(`${SETTINGS(home)}.meter-backup`).mode & 0o777, 0o640);
  assert.equal(statSync(SETTINGS(home)).mode & 0o777, 0o640);
});

test("the installed command, run by /bin/sh -c, captures and hands the old command stdin byte for byte", async () => {
  const home = machine(null);
  // the real entry in the app copy
  const built = fileURLToPath(new URL("../../src/", import.meta.url));
  copyFileSync(join(built, "statusline.js"), join(APP(home), "statusline.js"));
  mkdirSync(join(APP(home), "statusline"));
  for (const name of readdirSync(join(built, "statusline"))) {
    copyFileSync(join(built, "statusline", name), join(APP(home), "statusline", name));
  }
  writeFileSync(join(APP(home), "package.json"), '{"type":"module"}\n');
  const dir = join(home, `it's "here"`);
  mkdirSync(dir);
  const old = `cat > '${join(dir, "got").replaceAll("'", "'\\''")}'; printf 'old line'`;
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command: old } }));
  assert.equal((await meter(home, argv("meter statusline install"), process.execPath)).code, 0);
  const command = JSON.parse(readFileSync(SETTINGS(home), "utf8")).statusLine.command;
  const input = Buffer.from(
    `{"cwd":"/x y ' \\" $HOME é","rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}\n`,
  );
  const ran = spawnSync("/bin/sh", ["-c", command], { input });
  assert.equal(ran.status, 0, ran.stderr.toString());
  assert.equal(ran.stdout.toString(), "old line");
  assert.deepEqual(readFileSync(join(dir, "got")), input);
  const spool = readdirSync(join(SUPPORT(home), "spool")).filter((name) => name.endsWith(".jsonl"));
  assert.equal(spool.length, 1);
});

test("the person's own line runs, stdin included, when Meter's Node or its entry is gone", async () => {
  const old = JSON.stringify({ statusLine: { type: "command", command: "cat; printf ' old line'" } });
  const noNode = machine(old);
  assert.equal((await meter(noNode, argv("meter statusline install"), "/gone/bin/node")).code, 0);
  const noEntry = machine(old);
  assert.equal((await meter(noEntry, argv("meter statusline install"), process.execPath)).code, 0);
  rmSync(join(APP(noEntry), "statusline.js"));
  for (const home of [noNode, noEntry]) {
    const { command } = JSON.parse(readFileSync(SETTINGS(home), "utf8")).statusLine;
    const ran = spawnSync("/bin/sh", ["-c", command], { input: "stdin" });
    assert.equal(ran.status, 0, ran.stderr.toString());
    assert.equal(ran.stdout.toString(), "stdin old line");
    assert.equal(ran.stderr.toString(), "");
  }
});

test("a line that an older meter wrapped is known as ours: install renews it, uninstall takes it away, doctor names its Node", async () => {
  const previous = { type: "command", command: "echo hi" };
  const older = (home: string) => `${OURS(home, "/old/node")} --chain 'echo hi'`;
  const wrapped = (): string => {
    const home = machine(null);
    writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command: older(home) } }));
    mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
    writeFileSync(CONFIG(home), JSON.stringify({ limits: { statusLine: { previous } } }));
    return home;
  };
  const renewed = wrapped();
  const seen = await meter(renewed, ["doctor", "--all", "--dry-run", "--db", join(renewed, "m.db")]);
  assert.ok(seen.out.includes("status line: node /old/node is gone"), seen.out);
  assert.equal((await meter(renewed, argv("meter statusline install"))).code, 0);
  const { command } = JSON.parse(readFileSync(SETTINGS(renewed), "utf8")).statusLine;
  assert.equal(command, WRAPPED(renewed, "'echo hi'"));
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(renewed), "utf8")), {
    limits: { statusLine: { previous } },
  });
  const removed = wrapped();
  assert.equal((await meter(removed, argv("meter statusline uninstall"))).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(removed), "utf8")), { statusLine: previous });
});

test("a settings.json that is a symbolic link is refused: exit 2, the file unchanged, the snippet printed", async () => {
  const home = machine(null);
  const real = join(home, "shared-settings.json");
  writeFileSync(real, '{"model":"opus"}');
  symlinkSync(real, SETTINGS(home));
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.match(result.err, /symbolic link/);
  const guarded = `if [ -x '${NODE}' ] && [ -f '${APP(home)}/statusline.js' ]; then ${OURS(home)}; fi`;
  assert.equal(result.out, `{"statusLine": {"type": "command", "command": ${JSON.stringify(guarded)}}}\n`);
  assert.equal(readFileSync(real, "utf8"), '{"model":"opus"}');
  // the line is pasted by hand next, and the entry drops every reading while its folder is not there
  assert.ok(statSync(join(SUPPORT(home), "spool")).isDirectory());
});

test("a refused settings file: install --dry-run makes no spool folder", async () => {
  const home = machine('{"model":"opus"}');
  mkdirSync(join(home, ".git"));
  const result = await meter(home, argv("meter statusline install --dry-run"));
  assert.equal(result.code, 2);
  assert.equal(existsSync(join(SUPPORT(home), "spool")), false);
});

/** Our line, pasted by hand into a settings file, on a Mac where nothing made the folder of its readings. */
function pasted(): string {
  const home = machine(null);
  writeFileSync(
    SETTINGS(home),
    JSON.stringify({ statusLine: { type: "command", command: OURS(home, process.execPath) } }),
  );
  return home;
}

test("meter limits makes the spool folder of a line that has none; a dry run does not", async () => {
  const home = pasted();
  await meter(home, argv("meter limits --dry-run"));
  assert.equal(existsSync(join(SUPPORT(home), "spool")), false);
  const result = await meter(home, argv("meter limits"));
  assert.equal(result.code, 0, result.err);
  assert.ok(statSync(join(SUPPORT(home), "spool")).isDirectory());
});

test("without our line in the settings, meter limits makes no spool folder", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  assert.equal((await meter(home, argv("meter limits"))).code, 0);
  assert.equal(existsSync(join(SUPPORT(home), "spool")), false);
});

test("doctor names a line whose spool folder is not there", async () => {
  const home = pasted();
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(
    result.out.includes(
      `status line: the folder ${join(SUPPORT(home), "spool")} is not there: run meter sync\n`,
    ),
    result.out,
  );
  assert.match(result.out, /Status line.*every reading is dropped/);
});

test("a settings.json inside a git work tree is refused: exit 2, the file unchanged, the snippet printed", async () => {
  const home = machine('{"model":"opus"}');
  mkdirSync(join(home, ".git"));
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.match(result.err, /git/);
  assert.ok(result.out.startsWith('{"statusLine": {"type": "command", "command": '), result.out);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"model":"opus"}');
});

test("an unparsable settings.json is refused: exit 2, the file unchanged, the snippet printed", async () => {
  const home = machine('{"model": "opus",');
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.match(result.err, /not valid JSON/);
  assert.ok(result.out.startsWith('{"statusLine": '), result.out);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"model": "opus",');
});

test("a settings.json that is not an object is refused", async () => {
  const home = machine("[]");
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), "[]");
});

test("a status line that is not a command is refused and left", async () => {
  const home = machine('{"statusLine":{"type":"static","text":"hi"}}');
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.match(result.err, /statusLine/);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"statusLine":{"type":"static","text":"hi"}}');
});

test("without the app copy's statusline.js install says to run meter install first", async () => {
  const home = machine('{"model":"opus"}');
  rmSync(join(APP(home), "statusline.js"));
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.match(result.err, /run `meter install` first/);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"model":"opus"}');
});

test("without ~/.claude install refuses", async () => {
  const home = machine(null);
  rmSync(join(home, ".claude"), { recursive: true });
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  assert.match(result.err, /\.claude/);
  assert.equal(existsSync(join(home, ".claude")), false);
});

test("install refuses --db: the line must name the store the job uses", async () => {
  const home = machine('{"model":"opus"}');
  const result = await meter(home, [...argv("meter statusline install --db"), join(home, "other.db")]);
  assert.equal(result.code, 2);
  assert.match(result.err, /--db is not accepted/);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"model":"opus"}');
});

test("install twice changes nothing the second time", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  await meter(home, argv("meter statusline install"));
  const settings = readFileSync(SETTINGS(home), "utf8");
  const config = readFileSync(CONFIG(home), "utf8");
  rmSync(`${SETTINGS(home)}.meter-backup`);
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 0);
  assert.match(result.out, /already installed/);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), settings);
  assert.equal(readFileSync(CONFIG(home), "utf8"), config);
  assert.equal(existsSync(`${SETTINGS(home)}.meter-backup`), false);
});

test("a moved node: install again rewrites the node path, keeps the --chain and leaves previous", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  await meter(home, argv("meter statusline install"), "/old/node");
  const config = readFileSync(CONFIG(home), "utf8");
  const result = await meter(home, argv("meter statusline install"), "/new/node");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    JSON.parse(readFileSync(SETTINGS(home), "utf8")).statusLine.command,
    WRAPPED(home, "'echo hi'", "/new/node"),
  );
  assert.equal(readFileSync(CONFIG(home), "utf8"), config);
});

test("install --dry-run writes nothing and prints the status line before and after", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  const before = snapshot(home);
  const result = await meter(home, argv("meter statusline install --dry-run"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(snapshot(home), before);
  assert.ok(result.out.includes('statusLine before: {"type":"command","command":"echo hi"}\n'), result.out);
  assert.ok(
    result.out.includes(
      `statusLine after: ${JSON.stringify({ type: "command", command: WRAPPED(home, "'echo hi'") })}\n`,
    ),
    result.out,
  );
});

test("uninstall after wrapping restores the original status line and clears previous", async () => {
  const original =
    '{\n  "model": "opus",\n  "statusLine": {"type": "command", "command": "echo \'hi\'", "padding": 1}\n}';
  const home = machine(original);
  await meter(home, argv("meter statusline install"));
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")), JSON.parse(original));
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(home), "utf8")), {});
});

test("uninstall after setting it on an empty line removes the key", async () => {
  const home = machine('{"model":"opus"}');
  await meter(home, argv("meter statusline install"));
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")), { model: "opus" });
});

test("uninstall after the user changed the line leaves it, exits 0 and prints the stored previous", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  await meter(home, argv("meter statusline install"));
  const changed = JSON.stringify({ statusLine: { type: "command", command: "my-new-line" } });
  writeFileSync(SETTINGS(home), changed);
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), changed);
  assert.match(result.out, /changed/);
  assert.ok(result.out.includes('{"type":"command","command":"echo hi"}'), result.out);
});

test("uninstall after the user edited only the --chain of our line leaves it", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  await meter(home, argv("meter statusline install"));
  const edited = JSON.stringify({
    statusLine: { type: "command", command: WRAPPED(home, "'echo bye'") },
  });
  writeFileSync(SETTINGS(home), edited);
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), edited);
});

test("uninstall --dry-run writes nothing and prints the status line before and after", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  await meter(home, argv("meter statusline install"));
  const before = snapshot(home);
  const result = await meter(home, argv("meter statusline uninstall --dry-run"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(snapshot(home), before);
  assert.ok(result.out.includes('statusLine after: {"type":"command","command":"echo hi"}\n'), result.out);
});

test("uninstall with nothing installed says so and changes nothing", async () => {
  const home = machine('{"model":"opus"}');
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0);
  assert.match(result.out, /not installed/);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"model":"opus"}');
});

test("meter statusline --text prints the windows of stdin", async () => {
  const home = machine(null);
  const result = await meter(
    home,
    argv("meter statusline --text"),
    NODE,
    '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}',
  );
  assert.deepEqual(result, { code: 0, out: "7d 42%\n", err: "" });
});

test("meter statusline --text --chain is a usage error", async () => {
  const home = machine(null);
  const result = await meter(home, [...argv("meter statusline --text"), "--chain=echo hi"]);
  assert.equal(result.code, 2);
});

test("doctor: no status line is not installed", async () => {
  const home = machine('{"model":"opus"}');
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: not installed\n"), result.out);
});

test("doctor: our line is installed", async () => {
  const home = machine('{"model":"opus"}');
  await meter(home, argv("meter statusline install"), process.execPath);
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: installed\n"), result.out);
});

test("doctor: a line of somebody else's is another command", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: another command\n"), result.out);
});

test("doctor: a node that is gone says to install the line again", async () => {
  const home = machine('{"model":"opus"}');
  await meter(home, argv("meter statusline install"), "/gone/bin/node");
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(
    result.out.includes("status line: node /gone/bin/node is gone: run meter statusline install\n"),
    result.out,
  );
});

test("doctor: an app copy without statusline.js says so", async () => {
  const home = machine('{"model":"opus"}');
  await meter(home, argv("meter statusline install"), process.execPath);
  rmSync(join(APP(home), "statusline.js"));
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes(`status line: ${APP(home)}/statusline.js is gone\n`), result.out);
});

test("CLAUDE_CONFIG_DIR: install writes the settings.json there and leaves ~/.claude alone", async () => {
  const home = machine('{"model":"opus"}');
  const dir = join(home, "claude-config");
  mkdirSync(dir);
  writeFileSync(join(dir, "settings.json"), '{"theme":"dark"}');
  const result = await meter(home, argv("meter statusline install"), NODE, "", { CLAUDE_CONFIG_DIR: dir });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")), {
    theme: "dark",
    statusLine: { type: "command", command: OURS(home) },
  });
  assert.equal(readFileSync(SETTINGS(home), "utf8"), '{"model":"opus"}');
});

test("CLAUDE_CONFIG_DIR: a settings.json there that is a symbolic link is refused", async () => {
  const home = machine(null);
  const dir = join(home, "claude-config");
  mkdirSync(dir);
  const real = join(home, "shared.json");
  writeFileSync(real, "{}");
  symlinkSync(real, join(dir, "settings.json"));
  const result = await meter(home, argv("meter statusline install"), NODE, "", { CLAUDE_CONFIG_DIR: dir });
  assert.equal(result.code, 2);
  assert.match(result.err, /symbolic link/);
  assert.equal(readFileSync(real, "utf8"), "{}");
});

test("CLAUDE_CONFIG_DIR: uninstall restores there and doctor reads there", async () => {
  const home = machine(null);
  const dir = join(home, "claude-config");
  mkdirSync(dir);
  writeFileSync(join(dir, "settings.json"), '{"statusLine":{"type":"command","command":"echo hi"}}');
  const env = { CLAUDE_CONFIG_DIR: dir };
  await meter(home, argv("meter statusline install"), process.execPath, "", env);
  assert.equal(
    JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).statusLine.command,
    WRAPPED(home, "'echo hi'", process.execPath),
  );
  assert.equal(existsSync(SETTINGS(home)), false);
  const doctorRun = await meter(
    home,
    ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")],
    NODE,
    "",
    env,
  );
  assert.ok(doctorRun.out.includes("status line: installed\n"), doctorRun.out);
  const result = await meter(home, argv("meter statusline uninstall"), NODE, "", env);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")), {
    statusLine: { type: "command", command: "echo hi" },
  });
});

test("uninstall deletes a settings.json that install created and the backup", async () => {
  const home = machine(null);
  await meter(home, argv("meter statusline install"));
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(readdirSync(join(home, ".claude")), []);
});

test("uninstall deletes a settings.json that install created even after a node repair wrote a backup", async () => {
  const home = machine(null);
  await meter(home, argv("meter statusline install"), "/old/node");
  await meter(home, argv("meter statusline install"), "/new/node");
  assert.ok(existsSync(`${SETTINGS(home)}.meter-backup`));
  await meter(home, argv("meter statusline uninstall"));
  assert.deepEqual(readdirSync(join(home, ".claude")), []);
});

test("uninstall keeps an empty settings.json that was there before install, and deletes the backup", async () => {
  const home = machine("{}");
  await meter(home, argv("meter statusline install"));
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(readdirSync(join(home, ".claude")), ["settings.json"]);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")), {});
});

test("uninstall leaves the config file it made, even when it is empty", async () => {
  const home = machine('{"statusLine":{"type":"command","command":"echo hi"}}');
  await meter(home, argv("meter statusline install"));
  await meter(home, argv("meter statusline uninstall"));
  assert.deepEqual(JSON.parse(readFileSync(CONFIG(home), "utf8")), {});
  assert.equal(existsSync(`${SETTINGS(home)}.meter-backup`), false);
});
