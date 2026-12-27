import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";

// The root key `notify`: the notice about a session that has waited for long. It is no plan limit, so it has a section of its own.

function load(content: string): unknown {
  const path = join(mkdtempSync(join(tmpdir(), "meter-notify-config-")), "config.json");
  writeFileSync(path, content);
  return loadConfig({ path, env: { HOME: "/home/test" } }).notify;
}

const OFF = { sessionDone: false, sessionAsks: false, cacheExpires: false };

test("without the key, and with null, the notice is off", () => {
  assert.deepEqual(load("{}"), { asleepMinutes: null, ...OFF });
  assert.deepEqual(load('{"notify":{}}'), { asleepMinutes: null, ...OFF });
  assert.deepEqual(load('{"notify":{"asleepMinutes":null}}'), { asleepMinutes: null, ...OFF });
});

test("the two notices about a session are off until they are switched on, and take true or false alone", () => {
  assert.deepEqual(load('{"notify":{"sessionDone":true}}'), {
    asleepMinutes: null,
    ...OFF,
    sessionDone: true,
  });
  assert.deepEqual(load('{"notify":{"sessionAsks":true}}'), {
    asleepMinutes: null,
    ...OFF,
    sessionAsks: true,
  });
  for (const key of ["sessionDone", "sessionAsks"]) {
    for (const wrong of ["1", "null", '"true"']) {
      assert.throws(
        () => load(`{"notify":{"${key}":${wrong}}}`),
        { name: "ConfigError", message: `notify.${key}: expected true or false` },
        wrong,
      );
    }
  }
});

test("a whole number from 5 to 1440 is taken, also while the plan limits are off", () => {
  assert.deepEqual(load('{"notify":{"asleepMinutes":5}}'), { asleepMinutes: 5, ...OFF });
  assert.deepEqual(load('{"notify":{"asleepMinutes":1440}}'), { asleepMinutes: 1440, ...OFF });
  assert.deepEqual(load('{"limits":{"enabled":false},"notify":{"asleepMinutes":45}}'), {
    asleepMinutes: 45,
    ...OFF,
  });
});

test("anything else is refused by name", () => {
  for (const wrong of ["4", "1441", "45.5", '"45"', "true", "0"]) {
    assert.throws(
      () => load(`{"notify":{"asleepMinutes":${wrong}}}`),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message === "notify.asleepMinutes: expected null or a whole number from 5 to 1440",
      wrong,
    );
  }
  assert.throws(() => load('{"notify":{"asleep":45}}'), /notify\.asleep: unknown key/);
});

test("the switch of the notice about a cache is true or false, off until set", () => {
  assert.deepEqual(load('{"notify":{"cacheExpires":true}}'), {
    asleepMinutes: null,
    ...OFF,
    cacheExpires: true,
  });
  assert.throws(() => load('{"notify":{"cacheExpires":1}}'), {
    message: "notify.cacheExpires: expected true or false",
  });
});

test("the notice that a used-up limit is back is one more switch of limits.notify, off until set", () => {
  const limits = (content: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "meter-notify-config-")), "config.json");
    writeFileSync(path, content);
    return loadConfig({ path, env: { HOME: "/home/test" } }).limits.notify.back;
  };
  assert.equal(limits("{}"), false);
  assert.equal(limits('{"limits":{"notify":{"back":true}}}'), true);
  assert.throws(() => limits('{"limits":{"notify":{"back":"yes"}}}'), {
    message: "limits.notify.back: expected true or false",
  });
});
