import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hooksCommands } from "../../src/cli/hooks.js";
import { main } from "../../src/cli/index.js";
import { statuslineCommands } from "../../src/cli/statusline.js";

// The status line and the hooks are two writes of one settings file, and it has one copy from before meter. A temp HOME.

const NODE = "/opt/node-22/bin/node";
const APP = (home: string) => join(home, "Library", "Application Support", "corlecti-meter", "app");
const SETTINGS = (home: string) => join(home, ".claude", "settings.json");
const BACKUP = (home: string) => `${SETTINGS(home)}.meter-backup`;

function machine(settings: string): string {
  const home = mkdtempSync(join(tmpdir(), "meter-settings-copy-"));
  mkdirSync(join(home, ".claude"));
  writeFileSync(SETTINGS(home), settings);
  mkdirSync(APP(home), { recursive: true });
  writeFileSync(join(APP(home), "hook.js"), "// the hook\n");
  writeFileSync(join(APP(home), "statusline.js"), "// the entry\n");
  return home;
}

async function meter(home: string, line: string): Promise<void> {
  let err = "";
  const code = await main(
    line.split(" "),
    {
      out: () => {},
      err: (text) => {
        err += text;
      },
      env: { HOME: home },
    },
    [...statuslineCommands({ nodePath: NODE }), ...hooksCommands({ nodePath: NODE })],
  );
  assert.equal(code, 0, `${line}: ${err}`);
}

const FILES = [
  "{}",
  "{}\n",
  '{"hooks":{}}',
  '{\n  "hooks": {}\n}\n',
  '{\n  "model": "opus",\n  "hooks": {}\n}\n',
];
const ORDERS = [
  ["statusline", "hooks"],
  ["hooks", "statusline"],
] as const;

for (const installs of ORDERS) {
  for (const uninstalls of ORDERS) {
    const name = `install ${installs.join(" then ")}, uninstall ${uninstalls.join(" then ")}`;
    test(`${name}: an empty file and an empty hooks of the person's own come back byte for byte`, async () => {
      for (const before of FILES) {
        const home = machine(before);
        for (const what of installs) await meter(home, `${what} install`);
        assert.equal(readFileSync(BACKUP(home), "utf8"), before, `the copy of ${before}`);
        for (const what of uninstalls) await meter(home, `${what} uninstall`);
        assert.ok(existsSync(SETTINGS(home)), `${before} is gone`);
        assert.equal(readFileSync(SETTINGS(home), "utf8"), before);
        assert.equal(existsSync(BACKUP(home)), false, `a copy is left of ${before}`);
      }
    });
  }
}

test("a file the person changed since the first install gets a new copy, and keeps the change", async () => {
  const home = machine('{"model":"opus"}');
  await meter(home, "statusline install");
  const edited = readFileSync(SETTINGS(home), "utf8").replace('"opus"', '"haiku"');
  writeFileSync(SETTINGS(home), edited);
  await meter(home, "hooks install");
  assert.equal(readFileSync(BACKUP(home), "utf8"), edited);
  await meter(home, "hooks uninstall");
  await meter(home, "statusline uninstall");
  assert.equal(JSON.parse(readFileSync(SETTINGS(home), "utf8")).model, "haiku");
});
