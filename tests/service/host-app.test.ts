import assert from "node:assert/strict";
import { test } from "node:test";
import type { Exec } from "../../src/secrets/index.js";
import { hostOf, personAt } from "../../src/service/host-app.js";

// The app a session of Claude Code runs in, and whether the person is at it. `ps`, `defaults`, `lsappinfo` and `ioreg` are fakes.

/** The processes of a Mac: `ps -o pid=,ppid=,comm=`. 900 is the session; `chain` are its parents, the nearest first. */
function processes(...chain: string[]): string {
  const rows = ["    1     0 /sbin/launchd", "  900   800 claude"];
  chain.forEach((comm, i) => {
    rows.push(`  ${800 - i}   ${i === chain.length - 1 ? 1 : 800 - i - 1} ${comm}`);
  });
  return `${rows.join("\n")}\n`;
}

function mac(ps: string, bundleId = "com.example.app") {
  const calls: { file: string; args: string[] }[] = [];
  const exec: Exec = async (file, args) => {
    calls.push({ file, args });
    return { stdout: file === "/bin/ps" ? ps : `${bundleId}\n` };
  };
  return { calls, exec };
}

const CURSOR = "com.todesktop.230313mzl4w4u92";

test("the app is the outermost bundle of the nearest parent that lies in one", async () => {
  const m = mac(
    processes(
      "/bin/zsh",
      "/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)",
      "/Applications/Cursor.app/Contents/MacOS/Cursor",
    ),
    CURSOR,
  );
  assert.deepEqual(await hostOf(m.exec, 900, { CLAUDE_PROJECT_DIR: "/work/shop" }), {
    bundleId: CURSOR,
    name: "Cursor",
    exact: true,
    target: { bundleId: CURSOR, folder: "/work/shop" },
  });
  assert.deepEqual(m.calls, [
    { file: "/bin/ps", args: ["-ww", "-A", "-o", "pid=,ppid=,comm="] },
    {
      file: "/usr/bin/defaults",
      args: ["read", "/Applications/Cursor.app/Contents/Info", "CFBundleIdentifier"],
    },
  ]);
});

const inApp = (path: string) => processes("/bin/zsh", "/usr/bin/login", path);

test("each editor takes the folder of the project; without one only the app is known", async () => {
  for (const id of [
    "com.microsoft.VSCode",
    "com.microsoft.VSCodeInsiders",
    "com.exafunction.windsurf",
    "dev.zed.Zed",
  ]) {
    const m = mac(inApp("/Applications/X.app/Contents/MacOS/x"), id);
    assert.equal((await hostOf(m.exec, 900, { CLAUDE_PROJECT_DIR: "/work/shop" }))?.exact, true, id);
    assert.deepEqual(await hostOf(m.exec, 900, {}), {
      bundleId: id,
      name: "X",
      exact: false,
      target: { bundleId: id },
    });
  }
});

test("iTerm2 and Warp are reached by their own address of the session", async () => {
  const iterm = mac(inApp("/Applications/iTerm.app/Contents/MacOS/iTerm2"), "com.googlecode.iterm2");
  assert.deepEqual((await hostOf(iterm.exec, 900, { ITERM_SESSION_ID: "w0t0p0:6F2A-11EE" }))?.target, {
    bundleId: "com.googlecode.iterm2",
    url: "iterm2:reveal?sessionid=w0t0p0:6F2A-11EE",
  });
  const warp = mac(inApp("/Applications/Warp.app/Contents/MacOS/stable"), "dev.warp.Warp-Stable");
  assert.deepEqual((await hostOf(warp.exec, 900, { WARP_FOCUS_URL: "warp://session/ab12" }))?.target, {
    bundleId: "dev.warp.Warp-Stable",
    url: "warp://session/ab12",
  });
  const odd = await hostOf(warp.exec, 900, { WARP_FOCUS_URL: "https://example.test/" });
  assert.deepEqual([odd?.exact, odd?.target], [false, { bundleId: "dev.warp.Warp-Stable" }]);
});

test("any other app is only brought to the front, whatever the environment says", async () => {
  const m = mac(
    inApp("/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"),
    "com.apple.Terminal",
  );
  const env = { CLAUDE_PROJECT_DIR: "/work/shop", ITERM_SESSION_ID: "w0t0p0:AB" };
  assert.deepEqual(await hostOf(m.exec, 900, env), {
    bundleId: "com.apple.Terminal",
    name: "Terminal",
    exact: false,
    target: { bundleId: "com.apple.Terminal" },
  });
});

test("the shells of iTerm2 hang from a server of its own that lies in no app", async () => {
  const m = mac(inApp("/Users/you/Library/Application Support/iTerm2/iTermServer-3.5.4"));
  assert.deepEqual(await hostOf(m.exec, 900, { ITERM_SESSION_ID: "w0t0p0:AB" }), {
    bundleId: "com.googlecode.iterm2",
    name: "iTerm",
    exact: true,
    target: { bundleId: "com.googlecode.iterm2", url: "iterm2:reveal?sessionid=w0t0p0:AB" },
  });
});

test("a session with no app above it has no host, whatever it inherited from the shell that started it", async () => {
  const m = mac(processes("claude bg-pty-host", "/Users/you/.local/bin/claude"));
  assert.equal(await hostOf(m.exec, 900, { ITERM_SESSION_ID: "w0t0p0:AB" }), null);
  assert.equal(await hostOf(m.exec, 12345, {}), null);
});

test("a ps or a defaults that fails gives no host", async () => {
  const failing: Exec = async () => {
    throw new Error("not allowed");
  };
  assert.equal(await hostOf(failing, 900, {}), null);
  const noId: Exec = async (file) => {
    if (file === "/bin/ps") return { stdout: inApp("/Applications/X.app/Contents/MacOS/x") };
    throw new Error("no such key");
  };
  assert.equal(await hostOf(noId, 900, {}), null);
});

/** The front app is `front`; the keyboard and the mouse rest for `idleSeconds`. */
function desk(front: string, idleSeconds: number | null) {
  const calls: string[][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    if (file === "/usr/sbin/ioreg") {
      return { stdout: idleSeconds === null ? "{\n}\n" : `  "HIDIdleTime" = ${idleSeconds}000000000\n` };
    }
    return { stdout: args[0] === "front" ? "ASN:0x0-0x34034:\n" : `"CFBundleIdentifier"="${front}"\n` };
  };
  return { calls, exec };
}

test("the person is at an app that is in front while they use the keyboard or the mouse", async () => {
  const at = desk("com.apple.Terminal", 119);
  assert.equal(await personAt(at.exec, "com.apple.Terminal"), true);
  assert.deepEqual(at.calls, [
    ["/usr/bin/lsappinfo", "front"],
    ["/usr/bin/lsappinfo", "info", "-only", "bundleid", "ASN:0x0-0x34034:"],
    ["/usr/sbin/ioreg", "-c", "IOHIDSystem", "-r", "-d", "1"],
  ]);
});

test("another app in front, two minutes of rest, or any doubt: the person is not there", async () => {
  assert.equal(await personAt(desk("com.apple.Safari", 0).exec, "com.apple.Terminal"), false);
  assert.equal(await personAt(desk("com.apple.Terminal", 120).exec, "com.apple.Terminal"), false);
  assert.equal(await personAt(desk("com.apple.Terminal", null).exec, "com.apple.Terminal"), false);
  const failing: Exec = async () => {
    throw new Error("not allowed");
  };
  assert.equal(await personAt(failing, "com.apple.Terminal"), false);
});
