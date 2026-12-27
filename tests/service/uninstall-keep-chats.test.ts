import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { raiseKeepChats } from "../../src/service/keep-chats.js";
import { type Machine, machine, recorder, runMeter } from "./helpers.js";

// `meter uninstall` and the time Claude Code keeps chats: the value stays, because a shorter one deletes chats.

const SETTINGS = (m: Machine) => join(m.home, ".claude", "settings.json");

function withClaude(settings: string): Machine {
  const m = machine();
  mkdirSync(join(m.home, ".claude"));
  writeFileSync(SETTINGS(m), settings);
  return m;
}

test("uninstall leaves the time chats are kept and prints how to change it", async () => {
  const m = withClaude('{"model":"opus"}');
  raiseKeepChats({ HOME: m.home }, 365, { backup: true });
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(SETTINGS(m), "utf8"), '{"model":"opus","cleanupPeriodDays":365}');
  assert.ok(
    result.out.includes(
      `kept how long Claude Code keeps chats: 365 days. To change it, edit cleanupPeriodDays in ${SETTINGS(m)}; a shorter time deletes older chats\n`,
    ),
    result.out,
  );
});

test("uninstall removes the copy of settings.json that setup made; the dry run says so and removes nothing", async () => {
  const m = withClaude('{"model":"opus"}');
  raiseKeepChats({ HOME: m.home }, 365, { backup: true });
  const backup = `${SETTINGS(m)}.meter-backup`;
  const dry = await runMeter(m, ["uninstall", "--dry-run"]);
  assert.ok(dry.out.includes(`would remove settings backup: ${backup}\n`), dry.out);
  assert.match(dry.out, /^would keep how long Claude Code keeps chats: 365 days\./m);
  assert.ok(existsSync(backup));
  await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(existsSync(backup), false);
});

test("uninstall says nothing about chats when no settings file names a time", async () => {
  const m = withClaude('{"model":"opus"}');
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.doesNotMatch(result.out, /chats/);
});
