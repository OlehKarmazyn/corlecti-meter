import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { statuslineCommands } from "../../src/cli/statusline.js";
import { type Machine, machine, NVM_NODE, recorder, runMeter } from "../service/helpers.js";

/**
 * `argv("meter statusline install")` is the argv of that command line. Written as one line of text because
 * `tests/service/install.test.ts` guards that no test outside `tests/service` quotes the bare command words (a `main` on
 * the default registry would run the real launchctl); every call here passes its own registry.
 */
const argv = (line: string): string[] => line.split(" ").slice(1);

// `meter uninstall` puts the status line back before the app copy goes: a line left pointing at a deleted
// `statusline.js` would print nothing in every session.

const SUPPORT = (m: Machine) => join(m.home, "Library", "Application Support", "corlecti-meter");
const SETTINGS = (m: Machine) => join(m.home, ".claude", "settings.json");

/** A machine whose build has the status-line entry, and Claude Code's folder holding `settings`. */
function withClaude(settings: string): Machine {
  const m = machine();
  writeFileSync(join(m.dist, "statusline.js"), "// the entry\n");
  mkdirSync(join(m.home, ".claude"));
  writeFileSync(SETTINGS(m), settings);
  return m;
}

async function statusline(m: Machine, argv: string[]): Promise<number> {
  return main(
    argv,
    { out: () => {}, err: () => {}, env: { HOME: m.home, USER: "tester" } },
    statuslineCommands({ nodePath: NVM_NODE }),
  );
}

test("meter install, statusline install, then meter uninstall: settings.json has the original status line again", async () => {
  const original = '{"model":"opus","statusLine":{"type":"command","command":"echo hi","padding":0}}';
  const m = withClaude(original);
  assert.equal((await runMeter(m, argv("meter install"), { exec: recorder().exec })).code, 0);
  assert.equal(await statusline(m, argv("meter statusline install")), 0);
  assert.notDeepEqual(JSON.parse(readFileSync(SETTINGS(m), "utf8")), JSON.parse(original));
  const result = await runMeter(m, argv("meter uninstall"), { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes(`restored status line: ${SETTINGS(m)}\n`), result.out);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(m), "utf8")), JSON.parse(original));
});

test("the status line is put back before the app copy is removed", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  const result = await runMeter(m, argv("meter uninstall"), { exec: recorder().exec });
  const restored = result.out.indexOf("restored status line:");
  const app = result.out.indexOf("removed app copy:");
  assert.ok(restored !== -1 && app !== -1 && restored < app, result.out);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(m), "utf8")), { model: "opus" });
});

test("uninstall --dry-run says it would restore the status line and writes nothing", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  const settings = readFileSync(SETTINGS(m), "utf8");
  const result = await runMeter(m, argv("meter uninstall --dry-run"), { exec: recorder().exec });
  assert.ok(result.out.includes(`would restore status line: ${SETTINGS(m)}\n`), result.out);
  assert.equal(readFileSync(SETTINGS(m), "utf8"), settings);
});

test("uninstall keeps a status line the user changed after install and says so", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  writeFileSync(SETTINGS(m), '{"statusLine":{"type":"command","command":"mine"}}');
  const dry = await runMeter(m, argv("meter uninstall --dry-run"), { exec: recorder().exec });
  assert.ok(dry.out.includes(`would keep status line: ${SETTINGS(m)}`), dry.out);
  const result = await runMeter(m, argv("meter uninstall"), { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes(`kept status line: ${SETTINGS(m)}`), result.out);
  assert.equal(readFileSync(SETTINGS(m), "utf8"), '{"statusLine":{"type":"command","command":"mine"}}');
});

test("uninstall does not write through a settings.json that became a link, and exits 1", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  const real = join(m.home, "shared.json");
  writeFileSync(real, readFileSync(SETTINGS(m)));
  const ours = readFileSync(real, "utf8");
  rmSync(SETTINGS(m));
  symlinkSync(real, SETTINGS(m));
  const result = await runMeter(m, argv("meter uninstall"), { exec: recorder().exec });
  assert.equal(result.code, 1);
  assert.match(result.err, /status line/);
  assert.equal(readFileSync(real, "utf8"), ours);
});

test("uninstall --delete-data removes the spool's day files and last.json, then the folder", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  const spool = join(SUPPORT(m), "spool");
  writeFileSync(join(spool, "limits-2026-12-09.jsonl"), "{}\n");
  writeFileSync(join(spool, "limits-2026-12-08.jsonl.1765300000000.ingesting"), "{}\n");
  writeFileSync(join(spool, "last.json"), "{}\n");
  const dry = await runMeter(m, argv("meter uninstall --dry-run --delete-data"), { exec: recorder().exec });
  assert.ok(dry.out.includes(`would remove spool: ${spool}`), dry.out);
  assert.equal(readdirSync(spool).length, 3);
  const result = await runMeter(m, argv("meter uninstall --delete-data"), { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.equal(existsSync(spool), false);
});

test("uninstall --delete-data keeps the spool folder when a file of somebody else's is in it", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  const spool = join(SUPPORT(m), "spool");
  writeFileSync(join(spool, "limits-2026-12-09.jsonl"), "{}\n");
  writeFileSync(join(spool, "notes.txt"), "mine\n");
  await runMeter(m, argv("meter uninstall --delete-data"), { exec: recorder().exec });
  assert.deepEqual(readdirSync(spool), ["notes.txt"]);
});

test("uninstall without --delete-data keeps the spool", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  writeFileSync(join(SUPPORT(m), "spool", "limits-2026-12-09.jsonl"), "{}\n");
  await runMeter(m, argv("meter uninstall"), { exec: recorder().exec });
  assert.deepEqual(readdirSync(join(SUPPORT(m), "spool")), ["limits-2026-12-09.jsonl"]);
});

test("meter uninstall deletes the settings.json backup after restoring", async () => {
  const m = withClaude('{"model":"opus"}');
  await runMeter(m, argv("meter install"), { exec: recorder().exec });
  await statusline(m, argv("meter statusline install"));
  assert.ok(existsSync(`${SETTINGS(m)}.meter-backup`));
  await runMeter(m, argv("meter uninstall"), { exec: recorder().exec });
  assert.equal(existsSync(`${SETTINGS(m)}.meter-backup`), false);
  assert.deepEqual(JSON.parse(readFileSync(SETTINGS(m), "utf8")), { model: "opus" });
});
