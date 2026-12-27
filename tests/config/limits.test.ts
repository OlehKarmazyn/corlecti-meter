import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";

function tempConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-limits-config-"));
  const path = join(dir, "config.json");
  writeFileSync(path, content);
  return path;
}

test("no limits key: limits are read locally, the endpoint is off", () => {
  const config = loadConfig({ path: tempConfig("{}"), env: { HOME: "/home/test" } });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("limits.enabled true switches the module on", () => {
  const config = loadConfig({
    path: tempConfig('{"limits":{"enabled":true}}'),
    env: { HOME: "/home/test" },
  });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("limits: an empty object keeps the defaults", () => {
  const config = loadConfig({ path: tempConfig('{"limits":{}}'), env: { HOME: "/home/test" } });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("limits.enabled that is not a boolean is refused by name", () => {
  assert.throws(
    () => loadConfig({ path: tempConfig('{"limits":{"enabled":"yes"}}'), env: { HOME: "/home/test" } }),
    (error: unknown) =>
      error instanceof ConfigError && error.message === "limits.enabled: expected true or false",
  );
});

test("an unknown key under limits is refused by name", () => {
  assert.throws(
    () => loadConfig({ path: tempConfig('{"limits":{"token":"x"}}'), env: { HOME: "/home/test" } }),
    (error: unknown) => error instanceof ConfigError && error.message === "limits.token: unknown key",
  );
});

test("chain: no limits key: reading limits is on, the endpoint and publishing are off, no plan", () => {
  const config = loadConfig({ path: tempConfig("{}"), env: { HOME: "/home/test" } });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("chain: a file that says limits.enabled true and names no limits.publish publishes nothing", () => {
  const config = loadConfig({
    path: tempConfig('{"limits":{"enabled":true}}'),
    env: { HOME: "/home/test" },
  });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("chain: limits.publish false keeps publishing off while the module is on", () => {
  const config = loadConfig({
    path: tempConfig('{"limits":{"enabled":true,"publish":false}}'),
    env: { HOME: "/home/test" },
  });
  assert.equal(config.limits.publish, false);
});

test("chain: limits.publish true without enabled in the file publishes", () => {
  const config = loadConfig({ path: tempConfig('{"limits":{"publish":true}}'), env: { HOME: "/home/test" } });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: true,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("chain: limits.oauthUsage true turns the endpoint on and publishes nothing by itself", () => {
  const config = loadConfig({
    path: tempConfig('{"limits":{"oauthUsage":true}}'),
    env: { HOME: "/home/test" },
  });
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: true,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("chain: limits.plan is a typed plan name; null is no plan", () => {
  const typed = loadConfig({ path: tempConfig('{"limits":{"plan":"Max 5x"}}'), env: { HOME: "/home/test" } });
  assert.equal(typed.limits.plan, "Max 5x");
  const none = loadConfig({ path: tempConfig('{"limits":{"plan":null}}'), env: { HOME: "/home/test" } });
  assert.equal(none.limits.plan, null);
});

test("chain: limits.plan that is empty or not a string is refused by name", () => {
  assert.throws(
    () => loadConfig({ path: tempConfig('{"limits":{"plan":""}}'), env: { HOME: "/home/test" } }),
    (error: unknown) =>
      error instanceof ConfigError && error.message === "limits.plan: expected null or a non-empty string",
  );
  assert.throws(
    () => loadConfig({ path: tempConfig('{"limits":{"plan":5}}'), env: { HOME: "/home/test" } }),
    (error: unknown) =>
      error instanceof ConfigError && error.message === "limits.plan: expected null or a non-empty string",
  );
});

test("limits.notify: each switch is read on its own, the other one stays off", () => {
  const config = loadConfig({
    path: tempConfig('{"limits":{"notify":{"week":true}}}'),
    env: { HOME: "/home/test" },
  });
  assert.deepEqual(config.limits.notify, {
    fiveHour: false,
    week: true,
    speed: false,
    speedPoints: 15,
    back: false,
  });
  assert.equal(config.limits.publish, false);
});

test("limits.notify: a value that is no boolean and an unknown key are refused by name", () => {
  for (const [notify, said] of [
    ['{"week":"yes"}', "limits.notify.week: expected true or false"],
    ['{"fiveHours":true}', "limits.notify.fiveHours: unknown key. Did you mean fiveHour?"],
    ["true", "limits.notify: expected an object"],
  ] as const) {
    assert.throws(
      () => loadConfig({ path: tempConfig(`{"limits":{"notify":${notify}}}`), env: { HOME: "/home/test" } }),
      (error: unknown) => error instanceof ConfigError && error.message === said,
    );
  }
});

test("chain: limits.oauthUsage and limits.publish that are not booleans are refused by name", () => {
  assert.throws(
    () => loadConfig({ path: tempConfig('{"limits":{"oauthUsage":"yes"}}'), env: { HOME: "/home/test" } }),
    (error: unknown) =>
      error instanceof ConfigError && error.message === "limits.oauthUsage: expected true or false",
  );
  assert.throws(
    () => loadConfig({ path: tempConfig('{"limits":{"publish":1}}'), env: { HOME: "/home/test" } }),
    (error: unknown) =>
      error instanceof ConfigError && error.message === "limits.publish: expected true or false",
  );
});

test("limits.notify.speed and speedPoints are read, from 5 to 100 points", () => {
  for (const speedPoints of [5, 100]) {
    const config = loadConfig({
      path: tempConfig(`{"limits":{"notify":{"speed":true,"speedPoints":${speedPoints}}}}`),
      env: { HOME: "/home/test" },
    });
    assert.deepEqual(config.limits.notify, {
      fiveHour: false,
      week: false,
      speed: true,
      speedPoints,
      back: false,
    });
  }
});

test("limits.notify.speed and speedPoints: a wrong value is refused with a sentence", () => {
  const points = "limits.notify.speedPoints: expected a whole number from 5 to 100";
  for (const [notify, said] of [
    ['{"speed":"yes"}', "limits.notify.speed: expected true or false"],
    ['{"speedPoints":4}', points],
    ['{"speedPoints":101}', points],
    ['{"speedPoints":15.5}', points],
    ['{"speedPoints":"20"}', points],
    ['{"speedPoints":null}', points],
  ] as const) {
    assert.throws(
      () => loadConfig({ path: tempConfig(`{"limits":{"notify":${notify}}}`), env: { HOME: "/home/test" } }),
      (error: unknown) => error instanceof ConfigError && error.message === said,
    );
  }
});
