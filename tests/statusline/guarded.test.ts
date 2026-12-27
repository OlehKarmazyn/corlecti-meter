import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { doctorCommand } from "../../src/cli/doctor.js";
import { main } from "../../src/cli/index.js";
import { statuslineCommands } from "../../src/cli/statusline.js";
import { forbidden } from "../service/helpers.js";

/**
 * `argv("meter statusline install")` is the argv of that command line. Written as one line of text because
 * `tests/service/install.test.ts` guards that no test outside `tests/service` quotes the bare command words (a `main` on
 * the default registry would run the real launchctl); every call here passes its own registry.
 */
const argv = (line: string): string[] => line.split(" ").slice(1);

// The guarded form of the status line: the snippet printed for a settings file meter does not write (a link into a repository
// shared with another machine). Pasted there, it must not break a machine where meter is not installed: without the entry it
// prints nothing and exits 0, or runs the line it wraps. doctor and uninstall know it as ours, like the plain form.

const NODE = "/opt/node-22/bin/node";
const SUPPORT = (home: string) => join(home, "Library", "Application Support", "corlecti-meter");
const APP = (home: string) => join(SUPPORT(home), "app");
const SETTINGS = (home: string) => join(home, ".claude", "settings.json");
const CONFIG = (home: string) => join(home, ".config", "corlecti-meter", "config.json");

function machine(settings: string | null): string {
  const home = mkdtempSync(join(tmpdir(), "meter-statusline-guarded-"));
  mkdirSync(join(home, ".claude"));
  if (settings !== null) writeFileSync(SETTINGS(home), settings);
  mkdirSync(APP(home), { recursive: true });
  writeFileSync(join(APP(home), "statusline.js"), "// the entry\n");
  return home;
}

async function meter(
  home: string,
  argv: string[],
  nodePath = NODE,
): Promise<{ code: number; out: string; err: string }> {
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
      env: { HOME: home },
    },
    [...statuslineCommands({ nodePath, stdin: () => Buffer.from("") }), doctorCommand({ exec: forbidden })],
  );
  return { code, out, err };
}

test("statusline guard: the refusal on a linked settings.json prints the guarded snippet", async () => {
  const home = machine(null);
  const real = join(home, "shared-settings.json");
  writeFileSync(real, '{"model":"opus"}');
  symlinkSync(real, SETTINGS(home));
  const result = await meter(home, argv("meter statusline install --dry-run"));
  assert.equal(result.code, 2);
  const command = `if [ -x '${NODE}' ] && [ -f '${APP(home)}/statusline.js' ]; then '${NODE}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`;
  assert.equal(result.out, `{"statusLine": {"type": "command", "command": ${JSON.stringify(command)}}}\n`);
  assert.equal(readFileSync(real, "utf8"), '{"model":"opus"}');
});

test("statusline guard: the snippet for a linked settings.json with a line of its own runs that line in the else branch", async () => {
  const home = machine(null);
  const real = join(home, "shared-settings.json");
  writeFileSync(real, '{"statusLine":{"type":"command","command":"echo hi"}}');
  symlinkSync(real, SETTINGS(home));
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 2);
  const command = `if [ -x '${NODE}' ] && [ -f '${APP(home)}/statusline.js' ]; then '${NODE}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db' --chain 'echo hi'; else /bin/sh -c 'echo hi'; fi`;
  assert.equal(result.out, `{"statusLine": {"type": "command", "command": ${JSON.stringify(command)}}}\n`);
});

test("statusline guard: on a machine without the entry the guarded line exits 0 and prints nothing", () => {
  const gone = join(mkdtempSync(join(tmpdir(), "meter-no-app-")), "app");
  const command = `if [ -f '${gone}/statusline.js' ]; then '${NODE}' '${gone}/statusline.js' --db '${gone}/meter.db'; fi`;
  const ran = spawnSync("/bin/sh", ["-c", command], { input: '{"rate_limits":{}}' });
  assert.equal(ran.status, 0);
  assert.equal(ran.stdout.toString(), "");
  assert.equal(ran.stderr.toString(), "");
});

test("statusline guard: on a machine without the entry the guarded line runs the line it wraps, stdin included", () => {
  const gone = join(mkdtempSync(join(tmpdir(), "meter-no-app-")), "app");
  const command = `if [ -f '${gone}/statusline.js' ]; then '${NODE}' '${gone}/statusline.js' --db '${gone}/meter.db' --chain 'cat; printf '\\'' old line'\\'''; else /bin/sh -c 'cat; printf '\\'' old line'\\'''; fi`;
  const ran = spawnSync("/bin/sh", ["-c", command], { input: "stdin" });
  assert.equal(ran.status, 0, ran.stderr.toString());
  assert.equal(ran.stdout.toString(), "stdin old line");
});

test("statusline guard: with the entry there the guarded line captures and runs the line it wraps", async () => {
  const home = machine(null);
  const built = fileURLToPath(new URL("../../src/", import.meta.url));
  copyFileSync(join(built, "statusline.js"), join(APP(home), "statusline.js"));
  mkdirSync(join(APP(home), "statusline"));
  for (const name of readdirSync(join(built, "statusline"))) {
    copyFileSync(join(built, "statusline", name), join(APP(home), "statusline", name));
  }
  writeFileSync(join(APP(home), "package.json"), '{"type":"module"}\n');
  mkdirSync(join(SUPPORT(home), "spool"));
  const command = `if [ -f '${APP(home)}/statusline.js' ]; then '${process.execPath}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db' --chain 'printf old'; else /bin/sh -c 'printf old'; fi`;
  const input = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}\n';
  const ran = spawnSync("/bin/sh", ["-c", command], { input });
  assert.equal(ran.status, 0, ran.stderr.toString());
  assert.equal(ran.stdout.toString(), "old");
  assert.equal(readdirSync(join(SUPPORT(home), "spool")).filter((name) => name.endsWith(".jsonl")).length, 1);
});

test("statusline guard: doctor knows the guarded line as installed", async () => {
  const home = machine(null);
  mkdirSync(join(SUPPORT(home), "spool"));
  const command = `if [ -f '${APP(home)}/statusline.js' ]; then '${process.execPath}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`;
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command } }));
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: installed\n"), result.out);
});

test("statusline guard: doctor does not know a guarded line whose guard names another file", async () => {
  const home = machine(null);
  const command = `if [ -f '/elsewhere/statusline.js' ]; then '${process.execPath}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`;
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command } }));
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: another command\n"), result.out);
});

test("statusline guard: the plain form is still known as installed", async () => {
  const home = machine(null);
  mkdirSync(join(SUPPORT(home), "spool"));
  const command = `'${process.execPath}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'`;
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command } }));
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: installed\n"), result.out);
});

test("statusline guard: uninstall removes a guarded line that wraps nothing", async () => {
  const home = machine(null);
  const command = `if [ -f '${APP(home)}/statusline.js' ]; then '${NODE}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`;
  writeFileSync(SETTINGS(home), JSON.stringify({ model: "opus", statusLine: { type: "command", command } }));
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")), { model: "opus" });
});

test("statusline guard: uninstall puts back the line a guarded line wraps", async () => {
  const home = machine(null);
  const command = `if [ -f '${APP(home)}/statusline.js' ]; then '${NODE}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db' --chain 'echo hi'; else /bin/sh -c 'echo hi'; fi`;
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command } }));
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(
    CONFIG(home),
    JSON.stringify({ limits: { statusLine: { previous: { type: "command", command: "echo hi" } } } }),
  );
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")), {
    statusLine: { type: "command", command: "echo hi" },
  });
});

test("statusline guard: uninstall leaves a guarded line whose else branch was edited", async () => {
  const home = machine(null);
  const command = `if [ -f '${APP(home)}/statusline.js' ]; then '${NODE}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db' --chain 'echo hi'; else /bin/sh -c 'echo bye'; fi`;
  const settings = JSON.stringify({ statusLine: { type: "command", command } });
  writeFileSync(SETTINGS(home), settings);
  const result = await meter(home, argv("meter statusline uninstall"));
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(SETTINGS(home), "utf8"), settings);
});

test("statusline guard: install over a guarded line keeps the guarded form", async () => {
  const home = machine(null);
  const command = `if [ -f '${APP(home)}/statusline.js' ]; then '/old/node' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`;
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command } }));
  const result = await meter(home, argv("meter statusline install"));
  assert.equal(result.code, 0, result.err);
  assert.equal(
    JSON.parse(readFileSync(SETTINGS(home), "utf8")).statusLine.command,
    `if [ -x '${NODE}' ] && [ -f '${APP(home)}/statusline.js' ]; then '${NODE}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`,
  );
});

test("statusline guard: the line printed today is known as installed, and is quiet where its Node is not", async () => {
  const home = machine(null);
  mkdirSync(join(SUPPORT(home), "spool"));
  const line = (node: string) =>
    `if [ -x '${node}' ] && [ -f '${APP(home)}/statusline.js' ]; then '${node}' '${APP(home)}/statusline.js' --db '${SUPPORT(home)}/meter.db'; fi`;
  const command = line(process.execPath);
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command } }));
  const result = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(result.out.includes("status line: installed\n"), result.out);
  const ran = spawnSync("/bin/sh", ["-c", line("/gone/bin/node")], { input: "{}" });
  assert.deepEqual([ran.status, ran.stdout.toString(), ran.stderr.toString()], [0, "", ""]);
});

test("statusline guard: a Node with the words of the guard in its path is read back whole", async () => {
  const home = machine(null);
  const odd = join(home, "a' ]; then b; fi", "node");
  mkdirSync(join(home, "a' ]; then b; fi"));
  writeFileSync(odd, "");
  writeFileSync(SETTINGS(home), JSON.stringify({ statusLine: { type: "command", command: "echo 'x; y'" } }));
  assert.equal((await meter(home, argv("meter statusline install"), odd)).code, 0);
  const seen = await meter(home, ["doctor", "--all", "--dry-run", "--db", join(home, "m.db")]);
  assert.ok(seen.out.includes("status line: installed\n"), seen.out);
  assert.equal((await meter(home, argv("meter statusline uninstall"))).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(home), "utf8")).statusLine.command, "echo 'x; y'");
});
