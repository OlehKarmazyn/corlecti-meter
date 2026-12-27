import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";

const ALL_ON = { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true };

function tempConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-config-"));
  const path = join(dir, "config.json");
  writeFileSync(path, content);
  return path;
}

const HOME = "/home/test";

test("config defaults: missing file gives a fully-defaulted object", () => {
  const config = loadConfig({ env: { HOME } });
  const support = "/home/test/Library/Application Support/corlecti-meter";
  assert.equal(config.dbPath, `${support}/meter.db`);
  assert.equal(config.statusPath, `${support}/status.json`);
  assert.equal(config.appDir, `${support}/app`);
  assert.equal(config.lockDir, support);
  assert.equal(config.claudeDir, "/home/test/.claude");
  assert.equal(typeof config.timezone, "string");
  assert.deepEqual(config.aliases, {});
  assert.deepEqual(config.sources, { claudeCode: { enabled: true } });
  assert.deepEqual(config.targets, [
    {
      name: "default",
      boardId: null,
      url: "https://map.corlecti.com/api/mcp",
      projects: "all",
      hostLabel: null,
      byHour: true,
      tables: ALL_ON,
      kind: "corlecti-map",
      dir: null,
      enabled: true,
    },
  ]);
  assert.deepEqual(config.service, {
    intervalSeconds: 900,
    publishSeconds: 3600,
    swiftbarPluginDir: "/home/test/Library/Application Support/SwiftBar/Plugins",
  });
  assert.equal(config.planPriceUsd, null);
});

test("config file values override defaults and keep the other defaults", () => {
  const path = tempConfig(
    JSON.stringify({ timezone: "Europe/Kyiv", aliases: { "/a/b": "B" }, publish: { boardId: "brd_1" } }),
  );
  const config = loadConfig({ path, env: { HOME } });
  assert.equal(config.timezone, "Europe/Kyiv");
  assert.deepEqual(config.aliases, { "/a/b": "B" });
  assert.equal(config.targets[0]?.boardId, "brd_1");
  assert.equal(config.targets[0]?.url, "https://map.corlecti.com/api/mcp");
});

test("config rejects an unknown nested key and names it", () => {
  const path = tempConfig(JSON.stringify({ publish: { boardid: "x" } }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("publish.boardid"),
  );
});

test("config rejects an unknown top-level key", () => {
  const path = tempConfig(JSON.stringify({ mapKey: "mmap_test_fake" }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("mapKey"),
  );
});

test("config rejects a wrong type and names the key", () => {
  const path = tempConfig(JSON.stringify({ service: { intervalSeconds: "3600" } }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("service.intervalSeconds"),
  );
});

test("config rejects dayBlocks other than off", () => {
  const path = tempConfig(JSON.stringify({ publish: { dayBlocks: "currentMonth" } }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("publish.dayBlocks"),
  );
});

test("config rejects a file that is not JSON", () => {
  const path = tempConfig("{ not json");
  assert.throws(() => loadConfig({ path, env: { HOME } }), ConfigError);
});

test("env METER_DB overrides the config file value", () => {
  const path = tempConfig(JSON.stringify({ dbPath: "/from/config.db" }));
  const config = loadConfig({ path, env: { HOME, METER_DB: "/from/env.db" } });
  assert.equal(config.dbPath, "/from/env.db");
});

test("env METER_STATUS, METER_APP_DIR and METER_LOCK_DIR override defaults", () => {
  const config = loadConfig({
    env: { HOME, METER_STATUS: "/s.json", METER_APP_DIR: "/app", METER_LOCK_DIR: "/locks" },
  });
  assert.equal(config.statusPath, "/s.json");
  assert.equal(config.appDir, "/app");
  assert.equal(config.lockDir, "/locks");
});

test("dbPath precedence: flag beats env beats config beats default", () => {
  const path = tempConfig(JSON.stringify({ dbPath: "/from/config.db" }));
  assert.equal(loadConfig({ path, env: { HOME } }).dbPath, "/from/config.db");
  assert.equal(loadConfig({ path, env: { HOME, METER_DB: "/from/env.db" } }).dbPath, "/from/env.db");
  assert.equal(
    loadConfig({ path, env: { HOME, METER_DB: "/from/env.db" }, flags: { db: "/from/flag.db" } }).dbPath,
    "/from/flag.db",
  );
});

test("config file path defaults to ~/.config/corlecti-meter/config.json", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-home-"));
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(
    join(home, ".config", "corlecti-meter", "config.json"),
    JSON.stringify({ planPriceUsd: 200 }),
  );
  assert.equal(loadConfig({ env: { HOME: home } }).planPriceUsd, 200);
});

test("a relative path in the config file is rejected and the key is named", () => {
  const path = tempConfig(JSON.stringify({ dbPath: "data/meter.db" }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("dbPath"),
  );
});

test("a relative path in an env variable is rejected and the variable is named", () => {
  assert.throws(
    () => loadConfig({ env: { HOME, METER_DB: "meter.db" } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("METER_DB"),
  );
});

test("a relative --db flag is rejected", () => {
  assert.throws(
    () => loadConfig({ env: { HOME }, flags: { db: "meter.db" } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("--db"),
  );
});

test("~/ is expanded in env and flag values", () => {
  const config = loadConfig({
    env: { HOME, METER_LOCK_DIR: "~/locks", METER_STATUS: "~/s.json" },
    flags: { db: "~/m.db" },
  });
  assert.equal(config.dbPath, "/home/test/m.db");
  assert.equal(config.lockDir, "/home/test/locks");
  assert.equal(config.statusPath, "/home/test/s.json");
});

test("planPriceUsd of 0 is rejected", () => {
  const path = tempConfig(JSON.stringify({ planPriceUsd: 0 }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("planPriceUsd"),
  );
});

test("an explicit config path that does not exist throws ConfigError naming the path", () => {
  assert.throws(
    () => loadConfig({ path: "/nonexistent/typo.json", env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("/nonexistent/typo.json"),
  );
});

test("an empty --db flag value is refused, not ignored", () => {
  assert.throws(() => loadConfig({ env: { HOME }, flags: { db: "" } }), ConfigError);
});

test("hostLabel defaults to the computer name without .local, lower-cased", () => {
  const expected = hostname()
    .replace(/\.local$/i, "")
    .toLowerCase();
  assert.equal(loadConfig({ env: { HOME } }).hostLabel, expected);
  assert.notEqual(expected, "");
});

test("hostLabel from the config file overrides the default", () => {
  const path = tempConfig(JSON.stringify({ hostLabel: "mbp-you" }));
  assert.equal(loadConfig({ path, env: { HOME } }).hostLabel, "mbp-you");
});

test("hostLabel with a wrong type or an empty string is rejected and the key is named", () => {
  for (const bad of [42, "", null]) {
    const path = tempConfig(JSON.stringify({ hostLabel: bad }));
    assert.throws(
      () => loadConfig({ path, env: { HOME } }),
      (error: unknown) => error instanceof ConfigError && error.message.startsWith("hostLabel: expected"),
    );
  }
});

test("hostLabel containing a slash is rejected: a label is a name, never a path", () => {
  const path = tempConfig(JSON.stringify({ hostLabel: "/Users/you" }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.startsWith("hostLabel:"),
  );
});

test("an alias value containing a slash is rejected and the alias is named", () => {
  const path = tempConfig(JSON.stringify({ aliases: { "/work/app": "work/app" } }));
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message.startsWith("aliases./work/app:"),
  );
});

test("config: timezoneSource tells a zone set in the file from the system default", () => {
  const unset = loadConfig({ path: tempConfig(JSON.stringify({ hostLabel: "h" })), env: { HOME } });
  assert.equal(unset.timezoneSource, "system");
  const set = loadConfig({ path: tempConfig(JSON.stringify({ timezone: "Europe/Kyiv" })), env: { HOME } });
  assert.equal(set.timezoneSource, "config");
  assert.equal(loadConfig({ env: { HOME } }).timezoneSource, "system");
});

test("config still loads a target that says dayBlocks off, a key that is gone", () => {
  const path = tempConfig(JSON.stringify({ publish: { dayBlocks: "off" } }));
  assert.equal("dayBlocks" in (loadConfig({ path, env: { HOME } }).targets[0] ?? {}), false);
});
