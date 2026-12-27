import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../../src/config/schema.js";
import { resolveDeps } from "../../src/service/deps.js";
import { runInstall } from "../../src/service/install.js";
import { filesUnder, machine, NVM_NODE, recorder, runMeter } from "./helpers.js";

// `meter setup` runs the same install with one part left out, when the person dropped that line of the list.

async function install(parts: { job: boolean; menuBar: boolean }) {
  const m = machine();
  const rec = recorder();
  let out = "";
  const code = await runInstall(
    {
      config: defaultConfig(m.home, "UTC"),
      env: { HOME: m.home },
      say: { out: (text) => (out += text), err: (text) => (out += text) },
      dryRun: false,
      parts,
    },
    resolveDeps({
      exec: rec.exec,
      nodePath: NVM_NODE,
      distDir: m.dist,
      uid: 501,
      pluginSource: m.plugin,
      wait: async () => {},
    }),
  );
  return { code, out, files: filesUnder(m.home), calls: rec.calls };
}

test("without the job: the program and the menu bar file are written, nothing is loaded", async () => {
  const done = await install({ job: false, menuBar: true });
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(done.files, [
    "Library/Application Support/SwiftBar/Plugins/corlecti-meter.1m.sh",
    "Library/Application Support/corlecti-meter/app/.corlecti-meter-install",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/MacOS/CocoaApplet",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/Base.lproj/MainMenu.nib",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/CocoaAppletAppDelegate.scpt",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/Scripts/main.scpt",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/applet.icns",
    "Library/Application Support/corlecti-meter/app/Corlecti Meter.app/Contents/Resources/open.sh",
    "Library/Application Support/corlecti-meter/app/cli.js",
    "Library/Application Support/corlecti-meter/app/lib/greeting.js",
    "Library/Application Support/corlecti-meter/app/package.json",
  ]);
  assert.deepEqual(done.calls, []);
  assert.doesNotMatch(done.out, /launchd plist|logs:|loaded/);
});

test("without the menu bar file: the job is loaded and no SwiftBar folder is made", async () => {
  const done = await install({ job: true, menuBar: false });
  assert.equal(done.code, 0, done.out);
  assert.ok(done.files.includes("Library/LaunchAgents/com.corlecti.meter.plist"));
  assert.ok(!done.files.some((file) => file.includes("SwiftBar")), done.files.join("\n"));
  assert.deepEqual(
    done.calls.map((call) => call.args[0]),
    ["bootout", "bootstrap"],
  );
  assert.doesNotMatch(done.out, /SwiftBar|menu bar plugin/);
});

test("install ends with the next command", async () => {
  const result = await runMeter(machine(), ["install"], { exec: recorder().exec });
  assert.match(result.out, /\nNext: meter dashboard --open [^\n]*\n$/);
});
