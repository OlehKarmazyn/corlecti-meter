import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";
import { changeStatusLinePrevious } from "../../src/config/write.js";

// The one key of the status-line install: `limits.statusLine.previous`, read into `Config.statusLinePrevious`, written only by
// `changeStatusLinePrevious`.

function tempConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-statusline-config-"));
  const path = join(dir, "config.json");
  writeFileSync(path, content);
  return path;
}

function refused(content: string, message: string): void {
  assert.throws(
    () => loadConfig({ path: tempConfig(content), env: { HOME: "/home/test" } }),
    (error: unknown) => error instanceof ConfigError && error.message === message,
  );
}

test("no key: statusLinePrevious is null and limits stays as it was", () => {
  const config = loadConfig({ path: tempConfig('{"limits":{"enabled":true}}'), env: { HOME: "/home/test" } });
  assert.equal(config.statusLinePrevious, null);
  assert.deepEqual(config.limits, {
    enabled: true,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("limits.statusLine.previous is read verbatim, padding and all, beside limits.enabled", () => {
  const config = loadConfig({
    path: tempConfig(
      '{"limits":{"enabled":false,"statusLine":{"previous":{"type":"command","command":"~/bin/line.sh \'a b\'","padding":0}}}}',
    ),
    env: { HOME: "/home/test" },
  });
  assert.deepEqual(config.statusLinePrevious, {
    type: "command",
    command: "~/bin/line.sh 'a b'",
    padding: 0,
  });
  assert.deepEqual(config.limits, {
    enabled: false,
    oauthUsage: false,
    publish: false,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  });
});

test("limits.statusLine without previous is no previous", () => {
  const config = loadConfig({
    path: tempConfig('{"limits":{"statusLine":{}}}'),
    env: { HOME: "/home/test" },
  });
  assert.equal(config.statusLinePrevious, null);
});

test("a previous that is not an object is refused by name", () => {
  refused(
    '{"limits":{"statusLine":{"previous":"echo hi"}}}',
    'limits.statusLine.previous: expected an object with "type": "command" and a string "command"',
  );
});

test("a previous of another type is refused by name", () => {
  refused(
    '{"limits":{"statusLine":{"previous":{"type":"static","command":"x"}}}}',
    'limits.statusLine.previous: expected an object with "type": "command" and a string "command"',
  );
});

test("a previous without a string command is refused by name", () => {
  refused(
    '{"limits":{"statusLine":{"previous":{"type":"command","command":7}}}}',
    'limits.statusLine.previous: expected an object with "type": "command" and a string "command"',
  );
});

test("an unknown key under limits.statusLine is refused by name", () => {
  refused('{"limits":{"statusLine":{"current":{}}}}', "limits.statusLine.current: unknown key");
});

test("changeStatusLinePrevious adds the key, keeps every other key and its order, backs the file up", () => {
  const path = tempConfig('{"dbPath":"/x/m.db","limits":{"enabled":true},"menuBar":{"tokens":"all"}}');
  changeStatusLinePrevious(path, { type: "command", command: "echo 'hi'", padding: 2 });
  assert.equal(
    readFileSync(path, "utf8"),
    `${JSON.stringify(
      {
        dbPath: "/x/m.db",
        limits: {
          enabled: true,
          statusLine: { previous: { type: "command", command: "echo 'hi'", padding: 2 } },
        },
        menuBar: { tokens: "all" },
      },
      null,
      2,
    )}\n`,
  );
  assert.equal(
    readFileSync(`${path}.bak`, "utf8"),
    '{"dbPath":"/x/m.db","limits":{"enabled":true},"menuBar":{"tokens":"all"}}',
  );
});

test("changeStatusLinePrevious null removes statusLine and leaves limits.enabled", () => {
  const path = tempConfig(
    '{"limits":{"enabled":true,"statusLine":{"previous":{"type":"command","command":"x"}}}}',
  );
  changeStatusLinePrevious(path, null);
  assert.equal(readFileSync(path, "utf8"), `${JSON.stringify({ limits: { enabled: true } }, null, 2)}\n`);
});

test("changeStatusLinePrevious null removes limits when nothing else is left in it", () => {
  const path = tempConfig(
    '{"hostLabel":"mac","limits":{"statusLine":{"previous":{"type":"command","command":"x"}}}}',
  );
  changeStatusLinePrevious(path, null);
  assert.equal(readFileSync(path, "utf8"), `${JSON.stringify({ hostLabel: "mac" }, null, 2)}\n`);
});

test("changeStatusLinePrevious null on a file without the key writes nothing", () => {
  const path = tempConfig('{"hostLabel":"mac"}');
  changeStatusLinePrevious(path, null);
  assert.equal(readFileSync(path, "utf8"), '{"hostLabel":"mac"}');
  assert.equal(existsSync(`${path}.bak`), false);
});

test("changeStatusLinePrevious creates a missing config holding only the key, mode 0600", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-statusline-config-"));
  const path = join(dir, "corlecti-meter", "config.json");
  changeStatusLinePrevious(path, { type: "command", command: "x" });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    limits: { statusLine: { previous: { type: "command", command: "x" } } },
  });
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("changeStatusLinePrevious null with no config file creates nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-statusline-config-"));
  changeStatusLinePrevious(join(dir, "config.json"), null);
  assert.equal(existsSync(join(dir, "config.json")), false);
});

test("changeStatusLinePrevious keeps the file's mode and writes through a link to the file it points at", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-statusline-config-"));
  const real = join(dir, "real.json");
  writeFileSync(real, "{}");
  chmodSync(real, 0o640);
  const link = join(dir, "config.json");
  symlinkSync(real, link);
  changeStatusLinePrevious(link, { type: "command", command: "x" });
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(statSync(real).mode & 0o777, 0o640);
  assert.deepEqual(JSON.parse(readFileSync(real, "utf8")), {
    limits: { statusLine: { previous: { type: "command", command: "x" } } },
  });
});

test("changeStatusLinePrevious refuses a file that is not a JSON object and leaves it", () => {
  const path = tempConfig("[1]");
  assert.throws(
    () => changeStatusLinePrevious(path, { type: "command", command: "x" }),
    (error: unknown) => error instanceof ConfigError && /is not a JSON object/.test(error.message),
  );
  assert.equal(readFileSync(path, "utf8"), "[1]");
});

test("changeStatusLinePrevious refuses a limits that is not an object and leaves the file", () => {
  const path = tempConfig('{"limits":true}');
  assert.throws(
    () => changeStatusLinePrevious(path, { type: "command", command: "x" }),
    (error: unknown) => error instanceof ConfigError && /limits/.test(error.message),
  );
  assert.equal(readFileSync(path, "utf8"), '{"limits":true}');
});
