import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hooksCommands } from "../../src/cli/hooks.js";
import { main } from "../../src/cli/index.js";
import { statuslineCommands } from "../../src/cli/statusline.js";
import { type Machine, machine, NVM_NODE, recorder, runMeter } from "./helpers.js";

// `meter uninstall` takes the hooks out before the app copy goes, and says so.

const argv = (line: string): string[] => line.split(" ").slice(1);
const SETTINGS = (m: Machine) => join(m.home, ".claude", "settings.json");

/** A machine with meter installed, a build that has the two entries, and Claude Code's folder holding `settings`. */
async function installed(settings: string | null): Promise<Machine> {
  const m = machine();
  writeFileSync(join(m.dist, "statusline.js"), "// the entry\n");
  writeFileSync(join(m.dist, "hook.js"), "// the hook\n");
  mkdirSync(join(m.home, ".claude"));
  if (settings !== null) writeFileSync(SETTINGS(m), settings);
  assert.equal((await runMeter(m, argv("meter install"), { exec: recorder().exec })).code, 0);
  return m;
}

async function claude(m: Machine, ...lines: string[]): Promise<void> {
  for (const line of lines) {
    const code = await main(argv(line), { out: () => {}, err: () => {}, env: { HOME: m.home } }, [
      ...statuslineCommands({ nodePath: NVM_NODE }),
      ...hooksCommands({ nodePath: NVM_NODE }),
    ]);
    assert.equal(code, 0, line);
  }
}

const uninstall = (m: Machine, more = "") =>
  runMeter(m, argv(`meter uninstall${more}`), { exec: recorder().exec });

test("meter uninstall takes the hooks out before the app copy goes, and says so", async () => {
  const before = '{\n  "model": "opus",\n  "hooks": {}\n}\n';
  const m = await installed(before);
  await claude(m, "meter hooks install");
  const result = await uninstall(m);
  assert.equal(result.code, 0, result.err);
  const taken = result.out.indexOf(`took out hooks: ${SETTINGS(m)}\n`);
  const app = result.out.indexOf("removed app copy:");
  assert.ok(taken !== -1 && app !== -1 && taken < app, result.out);
  assert.equal(readFileSync(SETTINGS(m), "utf8"), before);
  assert.equal(existsSync(`${SETTINGS(m)}.meter-backup`), false);
});

test("meter uninstall --dry-run says it would take the hooks out and writes nothing", async () => {
  const m = await installed('{"model":"opus"}');
  await claude(m, "meter hooks install");
  const settings = readFileSync(SETTINGS(m), "utf8");
  const result = await uninstall(m, " --dry-run");
  assert.ok(result.out.includes(`would take out hooks: ${SETTINGS(m)}\n`), result.out);
  assert.equal(readFileSync(SETTINGS(m), "utf8"), settings);
});

test("hooks and status line, installed in either order: meter uninstall puts the file back", async () => {
  for (const before of [null, '{"model":"opus"}', '{"statusLine":{"type":"command","command":"echo hi"}}']) {
    for (const order of [
      ["meter hooks install", "meter statusline install"],
      ["meter statusline install", "meter hooks install"],
    ]) {
      const m = await installed(before);
      await claude(m, ...order);
      const result = await uninstall(m);
      assert.equal(result.code, 0, result.err);
      const now = existsSync(SETTINGS(m)) ? readFileSync(SETTINGS(m), "utf8") : null;
      // the status line's own uninstall writes the old line back as meter writes a value
      assert.deepEqual(now && JSON.parse(now), before && JSON.parse(before), `${order[0]}: ${before}`);
    }
  }
});

test("meter uninstall does not write through a settings.json that became a link, and exits 1", async () => {
  const m = await installed('{"model":"opus"}');
  await claude(m, "meter hooks install");
  const real = join(m.home, "shared.json");
  writeFileSync(real, readFileSync(SETTINGS(m)));
  const ours = readFileSync(real, "utf8");
  rmSync(SETTINGS(m));
  symlinkSync(real, SETTINGS(m));
  const result = await uninstall(m);
  assert.equal(result.code, 1);
  assert.match(result.err, /kept hooks: .*symbolic link/);
  assert.equal(readFileSync(real, "utf8"), ours);
});
