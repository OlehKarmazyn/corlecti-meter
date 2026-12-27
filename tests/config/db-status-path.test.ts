import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { loadConfig } from "../../src/config/index.js";

function home(): string {
  return mkdtempSync(join(tmpdir(), "meter-db-status-"));
}

test("--db without an explicit status path puts status.json next to that db", () => {
  const dir = home();
  const config = loadConfig({ env: { HOME: dir }, flags: { db: "/tmp/meter-x/m.db" } });
  assert.equal(config.dbPath, "/tmp/meter-x/m.db");
  assert.equal(config.statusPath, "/tmp/meter-x/status.json");
});

test("METER_STATUS is an explicit status path and beats the db's directory", () => {
  const dir = home();
  const config = loadConfig({
    env: { HOME: dir, METER_STATUS: "/tmp/meter-y/menu.json" },
    flags: { db: "/tmp/meter-x/m.db" },
  });
  assert.equal(config.statusPath, "/tmp/meter-y/menu.json");
});

test("without --db the status path stays the default under Application Support", () => {
  const dir = home();
  const config = loadConfig({ env: { HOME: dir } });
  assert.equal(config.statusPath, `${dir}/Library/Application Support/corlecti-meter/status.json`);
});

test("METER_DB alone (not the flag) leaves the status path alone", () => {
  const dir = home();
  const config = loadConfig({ env: { HOME: dir, METER_DB: "/tmp/meter-z/m.db" } });
  assert.equal(config.statusPath, `${dir}/Library/Application Support/corlecti-meter/status.json`);
});

test("meter status --db <tmp> writes status.json beside the db and never into Application Support", async () => {
  const dir = home();
  const work = join(dir, "work");
  let err = "";
  const code = await main(["status", "--db", join(work, "m.db")], {
    out: () => {},
    err: (text) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  });
  assert.equal(code, 0, err);
  assert.equal(existsSync(join(work, "status.json")), true);
  assert.equal(existsSync(join(dir, "Library")), false, "the real support directory is untouched");
});
