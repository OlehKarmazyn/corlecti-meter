import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../../src/config/schema.js";
import { runHooksInstall, runHooksUninstall } from "../../src/service/hooks.js";
import { addElement } from "../../src/service/json-key.js";

// Other people's bytes survive: random settings files (nesting, indent, CRLF, hooks of others), from a fixed seed.

const EVENTS = ["Stop", "StopFailure", "Notification"];
const THEIRS = { hooks: [{ type: "command", command: "say added" }] };
const COMMANDS = ["say done", 'echo "a ] b } c"', "x \\ y, z:", "node statusline.js", "écho ✓"];

/** mulberry32: the same files in every run. */
function randomFrom(seed: number): (below: number) => number {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

type Rnd = ReturnType<typeof randomFrom>;

/** `value` as JSON somebody typed: each object or list on one line or on several, with spaces or without. */
function typed(value: unknown, rnd: Rnd, style: { unit: string; eol: string }, depth: number): string {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const list = Array.isArray(value);
  const colon = [":", ": ", " : "][rnd(3)] as string;
  const lines = style.unit !== "" && rnd(4) !== 0;
  const inner = Object.entries(value).map(
    ([key, item]) => `${list ? "" : JSON.stringify(key) + colon}${typed(item, rnd, style, depth + 1)}`,
  );
  const [open, close] = list ? ["[", "]"] : ["{", "}"];
  const space = ["", " "][rnd(2)] as string;
  if (inner.length === 0) return `${open}${space}${close}`;
  if (!lines) return `${open}${space}${inner.join([",", ", "][rnd(2)])}${space}${close}`;
  const indent = style.unit.repeat(depth + 1);
  const gap = `${style.eol}${indent}`;
  return `${open}${gap}${inner.join(`,${gap}`)}${style.eol}${style.unit.repeat(depth)}${close}`;
}

/** Settings of somebody: other keys, and perhaps hooks on our events and on others. */
function settingsOf(rnd: Rnd): Record<string, unknown> {
  const hook = () => ({ type: "command", command: COMMANDS[rnd(COMMANDS.length)] });
  const group = () => ({
    ...(rnd(2) === 0 ? { matcher: "Bash|Edit" } : {}),
    hooks: Array.from({ length: rnd(3) }, hook),
  });
  const settings: [string, unknown][] = [];
  if (rnd(2) === 0) settings.push(["model", "opus"]);
  if (rnd(2) === 0) settings.push(["permissions", { allow: ["Bash(ls:*)", "a}]"], deny: [] }]);
  if (rnd(3) !== 0) {
    const events = [...EVENTS, "PreToolUse", "SessionStart"].filter(() => rnd(2) === 0);
    if (rnd(2) === 0) events.reverse();
    const hooks = Object.fromEntries(events.map((event) => [event, Array.from({ length: rnd(3) }, group)]));
    settings.splice(rnd(settings.length + 1), 0, ["hooks", hooks]);
  }
  if (rnd(2) === 0) settings.push(["n", 1000]);
  return Object.fromEntries(settings);
}

function fileOf(rnd: Rnd): string {
  const style = { unit: ["  ", "    ", "\t", ""][rnd(4)] as string, eol: rnd(3) === 0 ? "\r\n" : "\n" };
  const text = typed(settingsOf(rnd), rnd, style, 0);
  return rnd(2) === 0 ? text : `${text}${style.eol}`;
}

/** The settings without the groups that hold a hook of meter's, to compare what the rest says. */
function withoutOurs(raw: string): unknown {
  const settings = JSON.parse(raw) as { hooks: Record<string, unknown[]> };
  for (const [event, groups] of Object.entries(settings.hooks)) {
    settings.hooks[event] = groups.filter((group) => !JSON.stringify(group).includes("/hook.js'"));
  }
  return settings;
}

test("random settings files: install adds only our hooks, uninstall gives the same bytes", async () => {
  const home = mkdtempSync(join(tmpdir(), "meter-hooks-bytes-"));
  const config = defaultConfig(home, "UTC");
  mkdirSync(join(home, ".claude"));
  mkdirSync(config.appDir, { recursive: true });
  writeFileSync(join(config.appDir, "hook.js"), "");
  const path = join(home, ".claude", "settings.json");
  const run = {
    config,
    env: { HOME: home },
    say: { out: () => {}, err: (text: string) => assert.fail(text) },
    dryRun: false,
    nodePath: "/opt/node/bin/node",
    configPath: join(home, ".config", "corlecti-meter", "config.json"),
  };
  const rnd = randomFrom(20261226);
  const installed = async (before: string): Promise<string> => {
    rmSync(`${path}.meter-backup`, { force: true });
    writeFileSync(path, before);
    assert.equal(await runHooksInstall(run), 0, before);
    return readFileSync(path, "utf8");
  };
  let strict = 0;
  for (let i = 0; i < 400; i++) {
    const before = fileOf(rnd);
    const after = await installed(before);
    // nothing but our elements: their lists and keys say what they said, and each of the three has one of ours more
    const theirs = JSON.parse(before).hooks ?? {};
    const hooks = JSON.parse(after).hooks;
    for (const event of EVENTS) assert.equal(hooks[event].length, (theirs[event]?.length ?? 0) + 1, before);
    const lists = Object.fromEntries(EVENTS.map((event) => [event, []]));
    assert.deepEqual(withoutOurs(after), { ...JSON.parse(before), hooks: { ...lists, ...theirs } }, before);

    assert.equal(await runHooksUninstall(run), 0);
    assert.equal(readFileSync(path, "utf8"), before);

    // without the copy, or with a file that changed since: what a removal does by itself. Only an empty `hooks` or list of
    // theirs cannot be told from one install made.
    if (!hasEmpty(theirs, JSON.parse(before).hooks)) {
      strict++;
      await installed(before);
      rmSync(`${path}.meter-backup`);
      await runHooksUninstall(run);
      // a file that was `{}` and has no copy is taken for one that install made
      if (Object.keys(JSON.parse(before)).length === 0) assert.equal(existsSync(path), false);
      else assert.equal(readFileSync(path, "utf8"), before);

      // somebody adds a hook after ours: their file is as if ours had never been there
      for (const event of ["Stop", "Notification"]) {
        const mine = await installed(before);
        writeFileSync(path, addElement(mine, ["hooks", event], THEIRS));
        await runHooksUninstall(run);
        assert.equal(readFileSync(path, "utf8"), addElement(before, ["hooks", event], THEIRS), before);
      }
    }
  }
  assert.ok(strict > 200, `${strict} files without an empty list`);
});

function hasEmpty(theirs: Record<string, unknown>, hooks: unknown): boolean {
  if (hooks === undefined) return false;
  const lists = EVENTS.map((event) => theirs[event]).filter((list) => list !== undefined);
  return Object.keys(theirs).length === 0 || lists.some((list) => (list as unknown[]).length === 0);
}
