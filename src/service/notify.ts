import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/index.js";
import { resolvePath } from "../config/schema.js";
import { nowIso } from "../rollup/clock.js";
import type { Notice } from "../rollup/notices.js";
import type { Exec } from "../secrets/index.js";
import { openStore } from "../store/index.js";
import { type ClickTarget, keepClickTarget } from "../store/notices.js";
import { checkedTarget, OPEN } from "./click.js";
import { canonicalPath } from "./guard.js";
import { NOTIFIER_NAME, notifierMade, notifierPath } from "./notifier.js";
import { PLUGIN_FILE, PLUGIN_NAME } from "./plan.js";
import { nodeOfPlugin } from "./plugin.js";

// Shows one macOS notification. Through Meter's own app when `meter install` made it: macOS then draws Meter's icon, and a
// click opens the page. Without it through SwiftBar when it runs and reads our menu bar file: a click then opens the page. Else
// through `osascript`, where a click cannot. SwiftBar is never started for it: a person who quit it would get it back, and
// before it has read its plugins it drops a notification without a word. The text travels as data every way.

export const OSASCRIPT = "/usr/bin/osascript";
export const PGREP = "/usr/bin/pgrep";

const DEFAULTS = "/usr/bin/defaults";

export type NotifyWay = "app" | "swiftbar" | "macos";

/** The name macOS knows each way by, in its question and in System Settings. */
export const SENDER: Record<NotifyWay, string> = {
  app: NOTIFIER_NAME,
  swiftbar: "SwiftBar",
  macos: "Script Editor",
};

/** Said after a sample that a setup or an install sends by itself. */
export const askedLine = (way: NotifyWay): string =>
  `A test notification was sent. If macOS asks whether ${SENDER[way]} may notify you, choose Options › Allow.`;

/** SwiftBar 2.1.1 answers a click with a window of its own as well, and its menu waits behind it. */
export const CLICK_NOTE =
  "SwiftBar 2.1.1 then also says that it is already running: choose Dismiss, its menu is grey until you do.";

/**
 * What is shown when the notices are switched on, and by `meter notify test`. macOS asks for its permission with the first
 * notification of a program and never shows that one, so the first must not be a warning somebody needs.
 */
export const SAMPLE: Notice = {
  title: "Corlecti Meter: a test",
  body: "This is how a notification of Meter looks.",
};

export interface NotifyRun {
  config: Config;
  env: Record<string, string | undefined>;
  exec: Exec;
  /** whose SwiftBar counts; default: the user of this process */
  uid?: number;
}

/** What the notification can go through now: asks two questions of other programs, changes nothing. */
export async function notifyWay({ config, env, exec, uid }: NotifyRun): Promise<NotifyWay> {
  if (notifierMade(config.appDir)) return "app";
  const ours = config.service.swiftbarPluginDir;
  if (!existsSync(join(ours, PLUGIN_FILE))) return "macos";
  try {
    // -a: when a click in the menu runs this, SwiftBar is an ancestor, which pgrep leaves out by itself
    await exec(PGREP, ["-a", "-x", "-U", String(uid ?? process.getuid?.() ?? ""), "SwiftBar"]);
    // a SwiftBar that reads another folder does not know our file and says nothing about it
    const said = (await exec(DEFAULTS, ["read", "com.ameba.SwiftBar", "PluginDirectory"])).stdout.trim();
    const folder = resolvePath(said, env.HOME || homedir(), "the SwiftBar plugin folder");
    return canonicalPath(folder) === canonicalPath(ours) ? "swiftbar" : "macos";
  } catch {
    return "macos";
  }
}

/** Every character but letters, digits and `-._~`: SwiftBar reads a bare `+` as a space. */
const encoded = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** The click of the menu's `Open dashboard`, with the node its file names; none when the installed program is not there. */
function clickOf({ config }: NotifyRun): [string, string][] {
  const node = nodeOfPlugin(readFileSync(join(config.service.swiftbarPluginDir, PLUGIN_FILE), "utf8"));
  const cli = join(config.appDir, "cli.js");
  if (node === null || !existsSync(node) || !existsSync(cli)) return [];
  return [
    ["bash", "/bin/sh"],
    ["param1", "-c"],
    ["param2", '"$0" "$1" dashboard --open --refresh'],
    ["param3", node],
    ["param4", cli],
    ["terminal", "false"],
    ["refresh", "true"],
  ];
}

/**
 * Keeps `target` in the history and returns the key a notification carries in its place; null when it cannot be kept, and the
 * click then opens the page. No history is made for it.
 */
function keyFor({ config, env }: NotifyRun, target: ClickTarget): string | null {
  const checked = checkedTarget(target);
  if (checked === null || !existsSync(config.dbPath)) return null;
  const key = randomBytes(8).toString("hex");
  try {
    const store = openStore(config.dbPath);
    try {
      keepClickTarget(store, key, checked, nowIso(env));
    } finally {
      store.close();
    }
    return key;
  } catch {
    return null;
  }
}

/**
 * Shows `notice` that way; rejects when the program that shows it fails. `target` is where a click goes: only Meter's own app
 * takes one, and its notification carries a key to it, never a path or an id.
 */
export async function sendNotice(
  run: NotifyRun,
  way: NotifyWay,
  notice: Notice,
  target?: ClickTarget,
): Promise<void> {
  if (way === "app") {
    const key = target === undefined ? null : keyFor(run, target);
    // -n: a new start that reads these arguments; -g: the window the person works in keeps the focus
    await run.exec(OPEN, [
      "-n",
      "-g",
      "-a",
      notifierPath(run.config.appDir),
      "--args",
      notice.title,
      notice.body,
      ...(key === null ? [] : [key]),
    ]);
    return;
  }
  if (way === "macos") {
    await run.exec(OSASCRIPT, [
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      "--",
      notice.title,
      notice.body,
    ]);
    return;
  }
  const query: [string, string][] = [
    ["plugin", PLUGIN_NAME],
    ["title", notice.title],
    ["body", notice.body],
    ...clickOf(run),
  ];
  // -g: the window the person works in keeps the focus
  await run.exec(OPEN, [
    "-g",
    `swiftbar://notify?${query.map(([key, value]) => `${key}=${encoded(value)}`).join("&")}`,
  ]);
}
