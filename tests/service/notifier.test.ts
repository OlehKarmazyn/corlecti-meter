import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Exec } from "../../src/secrets/index.js";
import { buildNotifier, notifierMade } from "../../src/service/notifier.js";
import { machine, recorder, runMeter, writeConfig } from "./helpers.js";

// The app that shows the notices, made and removed by install and uninstall with an exec that only records.

const APP = (home: string) =>
  join(home, "Library", "Application Support", "corlecti-meter", "app", "Corlecti Meter.app");
const NOTICES_ON = { limits: { notify: { week: true } } };

test("install makes the app from macOS's applet template, under its own id and name, with meter's icon, and signs it", async () => {
  const m = machine();
  const rec = recorder();
  assert.equal((await runMeter(m, ["install"], { exec: rec.exec })).code, 0);
  const app = APP(m.home);
  const work = join(app, "..", ".notifier-build");
  const making = join(work, "Corlecti Meter.app");
  const resources = join(making, "Contents", "Resources");
  const plist = join(making, "Contents", "Info.plist");
  const removed = [
    "CFBundleIconName",
    "CFBundleDocumentTypes",
    "NSAppleEventsUsageDescription",
    "NSAppleMusicUsageDescription",
    "NSCalendarsUsageDescription",
    "NSCameraUsageDescription",
    "NSContactsUsageDescription",
    "NSHomeKitUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSPhotoLibraryUsageDescription",
    "NSRemindersUsageDescription",
    "NSSiriUsageDescription",
    "NSSystemAdministrationUsageDescription",
  ];
  assert.deepEqual(
    rec.built.map((call) => [call.file, ...call.args]),
    [
      [
        "/bin/cp",
        "-R",
        "-X",
        "/Library/Application Support/Script Editor/Templates/Cocoa-AppleScript Applet.app",
        making,
      ],
      [
        "/usr/bin/osacompile",
        "-o",
        join(resources, "CocoaAppletAppDelegate.scpt"),
        join(work, "delegate.applescript"),
      ],
      ["/usr/bin/osacompile", "-o", join(resources, "Scripts", "main.scpt"), join(work, "main.applescript")],
      ...removed.map((key) => ["/usr/bin/plutil", "-remove", key, plist]),
      ["/usr/bin/plutil", "-replace", "CFBundleIdentifier", "-string", "com.corlecti.meter.notifier", plist],
      ["/usr/bin/plutil", "-replace", "CFBundleName", "-string", "Corlecti Meter", plist],
      ["/usr/bin/plutil", "-replace", "CFBundleDisplayName", "-string", "Corlecti Meter", plist],
      ["/usr/bin/plutil", "-replace", "LSUIElement", "-bool", "true", plist],
      ["/usr/bin/codesign", "--force", "--sign", "-", making],
    ],
  );
  const made = join(app, "Contents", "Resources");
  assert.equal(readFileSync(join(made, "applet.icns")).subarray(0, 4).toString("latin1"), "icns");
  assert.equal(existsSync(join(made, "Assets.car")), false, "macOS would take the icon from it");
  assert.deepEqual(
    readdirSync(made).filter((name) => name.endsWith(".lproj")),
    ["Base.lproj"],
    "the languages go, the menu the delegate is set by stays",
  );
});

test("a Mac without the applet template gets no app, and the line names the template", async () => {
  const m = machine();
  const rec = recorder((call) => call.file === "/bin/cp");
  const result = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /no app with Meter's icon was made.*Cocoa-AppleScript Applet\.app/);
  assert.equal(existsSync(APP(m.home)), false);
});

test("an app of the older make is not taken for a made one, and install replaces it", async () => {
  const m = machine();
  await runMeter(m, ["install"], { exec: recorder().exec });
  rmSync(APP(m.home), { recursive: true });
  const program = join(APP(m.home), "Contents", "MacOS");
  mkdirSync(program, { recursive: true });
  writeFileSync(join(program, "applet"), "");
  assert.equal(notifierMade(join(APP(m.home), "..")), false);
  assert.equal((await runMeter(m, ["install"], { exec: recorder().exec })).code, 0);
  assert.equal(notifierMade(join(APP(m.home), "..")), true);
  assert.equal(existsSync(join(program, "applet")), false);
});

// compiled only, never run: a word AppleScript keeps for itself fails the build of the app, and no recording exec sees it
test("macOS's compiler takes the delegate", { skip: process.platform !== "darwin" }, async () => {
  const appDir = mkdtempSync(join(tmpdir(), "meter-notifier-test-"));
  const rec = recorder();
  const compiling: Exec = async (file, args) => {
    if (file !== "/usr/bin/osacompile") return rec.exec(file, args);
    const ran = spawnSync(file, args, { encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
    return { stdout: ran.stdout };
  };
  await buildNotifier(compiling, { appDir, nodePath: "/opt/node", cliPath: "/opt/cli.js" });
});

test("a click runs the installed program with the node of the install: the key's target, else the page", async () => {
  const appDir = mkdtempSync(join(tmpdir(), "meter-notifier-test-"));
  await buildNotifier(recorder().exec, {
    appDir,
    nodePath: "/Users/you/it's here/node",
    cliPath: "/Users/you/app $(id)/cli.js",
  });
  assert.equal(
    readFileSync(join(appDir, "Corlecti Meter.app", "Contents", "Resources", "open.sh"), "utf8"),
    [
      "[ -n \"$1\" ] && exec '/Users/you/it'\\''s here/node' '/Users/you/app $(id)/cli.js' notify open \"$1\" >/dev/null 2>&1",
      "exec '/Users/you/it'\\''s here/node' '/Users/you/app $(id)/cli.js' dashboard --open --refresh >/dev/null 2>&1",
      "",
    ].join("\n"),
  );
});

test("a Mac that cannot sign the app still gets meter: the install says so and leaves no half of the app", async () => {
  const m = machine();
  const rec = recorder((call) => call.file === "/usr/bin/codesign");
  const result = await runMeter(m, ["install"], { exec: rec.exec });
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /no app with Meter's icon was made.*codesign --force failed/);
  assert.doesNotMatch(result.out, /notifier app/);
  assert.equal(existsSync(APP(m.home)), false);
});

test("a rebuild that fails leaves the app of before as it was, and says so", async () => {
  const m = machine();
  await runMeter(m, ["install"], { exec: recorder().exec });
  const script = join(APP(m.home), "Contents", "Resources", "open.sh");
  const before = readFileSync(script, "utf8");
  const rec = recorder((call) => call.file === "/usr/bin/codesign");
  const result = await runMeter(m, ["install"], { exec: rec.exec, nodePath: "/Users/you/other/node" });
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /the app of the notices was not renewed, the one there stays/);
  assert.equal(readFileSync(script, "utf8"), before);
  assert.equal(existsSync(join(APP(m.home), "..", ".notifier-build")), false);
});

test("uninstall removes what a build that was killed left", async () => {
  const m = machine();
  await runMeter(m, ["install"], { exec: recorder().exec });
  mkdirSync(join(APP(m.home), "..", ".notifier-build", "Corlecti Meter.app"), { recursive: true });
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.equal(existsSync(join(APP(m.home), "..")), false);
});

test("with a notice on, the first install shows one sample through the app, and the next none", async () => {
  const m = machine();
  writeConfig(m, NOTICES_ON);
  const rec = recorder();
  const first = await runMeter(m, ["install"], { exec: rec.exec });
  assert.match(first.out, /asks whether Corlecti Meter may notify you/);
  const second = await runMeter(m, ["install"], { exec: rec.exec });
  assert.doesNotMatch(second.out, /may notify you/);
  assert.deepEqual(
    rec.calls.filter((call) => call.file === "/usr/bin/open").map((call) => call.args[3]),
    [APP(m.home)],
  );
});

test("with only the speed notice on, the first install shows the sample too", async () => {
  const m = machine();
  writeConfig(m, { limits: { notify: { speed: true } } });
  const first = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.match(first.out, /asks whether Corlecti Meter may notify you/);
});

test("with only the notice of a waiting session on, also without the plan limits, the first install shows the sample", async () => {
  const m = machine();
  writeConfig(m, { limits: { enabled: false }, notify: { asleepMinutes: 45 } });
  const first = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.match(first.out, /asks whether Corlecti Meter may notify you/);
});

test("with the notices off, install shows nothing", async () => {
  const m = machine();
  const rec = recorder();
  await runMeter(m, ["install"], { exec: rec.exec });
  assert.ok(!rec.calls.some((call) => call.file === "/usr/bin/open"));
});

test("uninstall removes the app", async () => {
  const m = machine();
  await runMeter(m, ["install"], { exec: recorder().exec });
  const result = await runMeter(m, ["uninstall"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /removed notifier app: /);
  assert.equal(existsSync(join(APP(m.home), "..")), false);
});
