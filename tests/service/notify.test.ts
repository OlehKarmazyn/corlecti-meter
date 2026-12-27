import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../../src/config/schema.js";
import type { Exec } from "../../src/secrets/index.js";
import { notifyWay, sendNotice } from "../../src/service/notify.js";
import { openStore } from "../../src/store/index.js";
import { readClickTarget } from "../../src/store/notices.js";

// How a notification is shown, with an exec that only records: no program is started and nothing appears on the screen.

/** The app of the notices as `meter install` leaves it, as far as the way of a notice looks. */
function made(appDir: string): void {
  const resources = join(appDir, "Corlecti Meter.app", "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, "CocoaAppletAppDelegate.scpt"), "");
}

const NOTICE = { title: "5-hour limit: 82% used", body: "It resets at 18:20, in 1 h 10 min." };

interface Call {
  file: string;
  args: string[];
}

/** SwiftBar runs unless `running` is false, and reads `folder`. */
function machine(folder: string, running = true): { calls: Call[]; exec: Exec } {
  const calls: Call[] = [];
  return {
    calls,
    exec: async (file, args) => {
      calls.push({ file, args });
      if (file === "/usr/bin/pgrep" && !running) throw new Error("no such process");
      return { stdout: file === "/usr/bin/defaults" ? `${folder}\n` : "" };
    },
  };
}

/** A home whose menu bar file and program are installed; `named` is the last part of the home's path. */
function installed(named = "home") {
  const home = join(mkdtempSync(join(tmpdir(), "meter-notify-")), named);
  const config = defaultConfig(home, "UTC");
  const plugins = config.service.swiftbarPluginDir;
  const node = join(home, "node");
  mkdirSync(plugins, { recursive: true });
  mkdirSync(config.appDir, { recursive: true });
  writeFileSync(node, "");
  writeFileSync(join(config.appDir, "cli.js"), "");
  writeFileSync(join(plugins, "corlecti-meter.1m.sh"), `if [ -f "${node}" ] && [ -x "${node}" ]; then\n`);
  return { home, config, plugins, node, env: { HOME: home } };
}

test("SwiftBar that runs and reads our folder is the way", async () => {
  const { config, env, plugins } = installed();
  const mac = machine(plugins);
  assert.equal(await notifyWay({ config, env, exec: mac.exec, uid: 501 }), "swiftbar");
  assert.deepEqual(mac.calls, [
    { file: "/usr/bin/pgrep", args: ["-a", "-x", "-U", "501", "SwiftBar"] },
    { file: "/usr/bin/defaults", args: ["read", "com.ameba.SwiftBar", "PluginDirectory"] },
  ]);
});

test("SwiftBar that does not run is not started: macOS shows it", async () => {
  const { config, env, plugins } = installed();
  const mac = machine(plugins, false);
  assert.equal(await notifyWay({ config, env, exec: mac.exec, uid: 501 }), "macos");
  assert.ok(!mac.calls.some((call) => call.file === "/usr/bin/open"));
});

test("SwiftBar that reads another folder does not know our file: macOS shows it", async () => {
  const { config, env, home } = installed();
  assert.equal(await notifyWay({ config, env, exec: machine(join(home, "other")).exec }), "macos");
});

test("without our menu bar file no program is asked about SwiftBar", async () => {
  const home = mkdtempSync(join(tmpdir(), "meter-notify-"));
  const mac = machine("");
  assert.equal(
    await notifyWay({ config: defaultConfig(home, "UTC"), env: { HOME: home }, exec: mac.exec }),
    "macos",
  );
  assert.deepEqual(mac.calls, []);
});

test("through SwiftBar: one `open -g` with the whole address encoded, and the click of Open dashboard", async () => {
  const { config, env, plugins, node } = installed("a&b=c +1% é'(x)*#?");
  const mac = machine(plugins);
  await sendNotice({ config, env, exec: mac.exec }, "swiftbar", NOTICE);
  assert.equal(mac.calls.length, 1);
  const [call] = mac.calls;
  assert.equal(call?.file, "/usr/bin/open");
  assert.equal(call?.args.length, 2);
  assert.equal(call?.args[0], "-g");
  const url = call?.args[1] as string;
  assert.ok(
    url.startsWith(
      "swiftbar://notify?plugin=corlecti-meter&title=5-hour%20limit%3A%2082%25%20used&body=It%20resets%20at%2018%3A20%2C%20in%201%20h%2010%20min.&bash=%2Fbin%2Fsh&param1=-c&param2=%22%240%22%20%22%241%22%20dashboard%20--open%20--refresh&param3=",
    ),
    url,
  );
  assert.match(url, /^swiftbar:\/\/notify\?[A-Za-z0-9\-._~%&=]+$/);
  assert.ok(url.includes("a%26b%3Dc%20%2B1%25%20"), url);
  assert.deepEqual(
    url
      .split("?")[1]
      ?.split("&")
      .map((pair) => pair.split("=").map(decodeURIComponent)),
    [
      ["plugin", "corlecti-meter"],
      ["title", "5-hour limit: 82% used"],
      ["body", "It resets at 18:20, in 1 h 10 min."],
      ["bash", "/bin/sh"],
      ["param1", "-c"],
      ["param2", '"$0" "$1" dashboard --open --refresh'],
      ["param3", node],
      ["param4", join(config.appDir, "cli.js")],
      ["terminal", "false"],
      ["refresh", "true"],
    ],
  );
});

test("through SwiftBar without the installed program there is no click", async () => {
  const { config, env, plugins } = installed();
  const mac = machine(plugins);
  const gone = { ...config, appDir: join(plugins, "none") };
  await sendNotice({ config: gone, env, exec: mac.exec }, "swiftbar", NOTICE);
  assert.ok(!mac.calls[0]?.args[1]?.includes("bash="));
});

test("the app of meter, once made, is the way, and SwiftBar is not asked about", async () => {
  const { config, env, plugins } = installed();
  made(config.appDir);
  const mac = machine(plugins);
  assert.equal(await notifyWay({ config, env, exec: mac.exec, uid: 501 }), "app");
  assert.deepEqual(mac.calls, []);
});

test("through the app of meter: a new start of it in the background, the text as its arguments", async () => {
  const { config, env, plugins } = installed();
  const mac = machine(plugins);
  const hostile = { title: '" & (do shell script "id") & "', body: "-e $(id) `id`" };
  await sendNotice({ config, env, exec: mac.exec }, "app", hostile);
  assert.deepEqual(mac.calls, [
    {
      file: "/usr/bin/open",
      args: [
        "-n",
        "-g",
        "-a",
        join(config.appDir, "Corlecti Meter.app"),
        "--args",
        '" & (do shell script "id") & "',
        "-e $(id) `id`",
      ],
    },
  ]);
});

test("through macOS: the text is an argument of the script, never a part of it", async () => {
  const { config, env, plugins } = installed();
  const mac = machine(plugins);
  const hostile = { title: '" & (do shell script "id") & "', body: "-e $(id) `id`" };
  await sendNotice({ config, env, exec: mac.exec }, "macos", hostile);
  assert.deepEqual(mac.calls, [
    {
      file: "/usr/bin/osascript",
      args: [
        "-e",
        "on run argv",
        "-e",
        "display notification (item 2 of argv) with title (item 1 of argv)",
        "-e",
        "end run",
        "--",
        '" & (do shell script "id") & "',
        "-e $(id) `id`",
      ],
    },
  ]);
});

const CURSOR = { bundleId: "com.todesktop.230313mzl4w4u92", folder: "/work/SECRET folder" };

test("with a target, the notification of meter's app carries a key, and the history keeps the target under it", async () => {
  const { config, env, plugins } = installed();
  openStore(config.dbPath).close();
  const mac = machine(plugins);
  await sendNotice(
    { config, env: { ...env, METER_NOW: "2026-12-20T12:00:00Z" }, exec: mac.exec },
    "app",
    NOTICE,
    CURSOR,
  );
  const args = mac.calls[0]?.args ?? [];
  const key = args.at(-1) as string;
  assert.match(key, /^[0-9a-f]{16}$/);
  assert.deepEqual(args.slice(4), ["--args", NOTICE.title, NOTICE.body, key]);
  assert.doesNotMatch(args.join(" "), /SECRET|todesktop/);
  const store = openStore(config.dbPath);
  assert.deepEqual(readClickTarget(store, key, "2026-12-20T12:00:00Z"), CURSOR);
  store.close();
});

test("without a history the notice goes without a key, and none is made for it", async () => {
  const { config, env, plugins } = installed();
  const mac = machine(plugins);
  await sendNotice({ config, env, exec: mac.exec }, "app", NOTICE, CURSOR);
  assert.deepEqual(mac.calls[0]?.args.slice(4), ["--args", NOTICE.title, NOTICE.body]);
  assert.equal(existsSync(config.dbPath), false);
});

test("the other ways take no target", async () => {
  const { config, env, plugins } = installed();
  openStore(config.dbPath).close();
  const mac = machine(plugins);
  await sendNotice({ config, env, exec: mac.exec }, "macos", NOTICE, CURSOR);
  await sendNotice({ config, env, exec: mac.exec }, "swiftbar", NOTICE, CURSOR);
  assert.doesNotMatch(JSON.stringify(mac.calls), /SECRET|todesktop/);
});
