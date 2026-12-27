import { basename } from "node:path";
import type { Exec } from "../secrets/index.js";
import type { ClickTarget } from "../store/notices.js";
import { checkedTarget } from "./click.js";

// The app a session of Claude Code runs in, found from its process, and whether the person is at that app now. Only programs
// that need no permission of macOS are asked: `ps`, `defaults`, `lsappinfo`, `ioreg`, and `tmux` for a session in one of
// its panes. Neither call ever throws.

const PS = "/bin/ps";
const DEFAULTS = "/usr/bin/defaults";
const LSAPPINFO = "/usr/bin/lsappinfo";
const IOREG = "/usr/sbin/ioreg";
/** by name: it is where the person installed it, on the PATH of their session */
const TMUX = "tmux";

export interface Host {
  bundleId: string;
  /** the name of the app's bundle, without `.app` */
  name: string;
  /** true: a click reaches the window of the session; false: it only brings the app to the front */
  exact: boolean;
  target: ClickTarget;
}

/** Editors that bring the window of a folder to the front when they are asked to open it. */
const FOLDER_APPS = new Set([
  "com.microsoft.VSCode",
  "com.microsoft.VSCodeInsiders",
  "com.todesktop.230313mzl4w4u92",
  "com.exafunction.windsurf",
  "dev.zed.Zed",
]);

const ITERM_ID = "com.googlecode.iterm2";

/** The address a terminal gave of the session, from what it put in its environment. */
function terminalUrl(bundleId: string, env: Record<string, string | undefined>): string | undefined {
  if (bundleId === ITERM_ID && env.ITERM_SESSION_ID !== undefined)
    return `iterm2:reveal?sessionid=${env.ITERM_SESSION_ID}`;
  return bundleId.startsWith("dev.warp.") ? env.WARP_FOCUS_URL : undefined;
}

/** The outermost bundle of a program's path: the helpers of an editor lie inside the editor. */
const APP_OF = /^(\/.*?\.app)\/Contents\//;

/**
 * The app of the nearest parent of `pid` that lies in one: its bundle, or "iTerm2" for the server iTerm2 starts its shells
 * from, which lies in no app. Null: none up to launchd, as for a session that runs in the background.
 */
async function appAbove(exec: Exec, pid: number): Promise<string | null> {
  const rows = new Map<number, { parent: number; program: string }>();
  for (const line of (await exec(PS, ["-ww", "-A", "-o", "pid=,ppid=,comm="])).stdout.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (row !== null) rows.set(Number(row[1]), { parent: Number(row[2]), program: row[3] as string });
  }
  const seen = new Set<number>();
  for (let at = rows.get(pid)?.parent; at !== undefined && !seen.has(at); at = rows.get(at)?.parent) {
    seen.add(at);
    const program = rows.get(at)?.program ?? "";
    const app = APP_OF.exec(program)?.[1];
    if (app !== undefined) return app;
    if (basename(program).startsWith("iTermServer")) return "iTerm2";
  }
  return null;
}

/**
 * The parents of a session in a pane of tmux lead to the tmux server, not to the terminal: the process of the client that
 * shows the pane stands for it. Null: none does.
 */
async function tmuxClient(exec: Exec, pane: string | undefined): Promise<number | null> {
  if (pane === undefined) return null;
  const { stdout } = await exec(TMUX, ["display-message", "-p", "-t", pane, "#{client_pid}"]);
  return /^[1-9]\d*$/.test(stdout.trim()) ? Number(stdout) : null;
}

/**
 * The app the process `pid` runs in; `env` is the session's own (its project folder, its terminal's address). Through tmux
 * only the app is known: what the environment says of a folder or a window may be of another client.
 */
export async function hostOf(
  exec: Exec,
  pid: number,
  env: Record<string, string | undefined>,
): Promise<Host | null> {
  try {
    const inTmux = Boolean(env.TMUX);
    const from = inTmux ? await tmuxClient(exec, env.TMUX_PANE) : pid;
    const app = from === null ? null : await appAbove(exec, from);
    if (app === null) return null;
    const own = inTmux ? {} : env;
    const server = app === "iTerm2";
    const bundleId = server
      ? ITERM_ID
      : (await exec(DEFAULTS, ["read", `${app}/Contents/Info`, "CFBundleIdentifier"])).stdout.trim();
    const target = checkedTarget({
      bundleId,
      folder: FOLDER_APPS.has(bundleId) ? own.CLAUDE_PROJECT_DIR : undefined,
      url: terminalUrl(bundleId, own),
    });
    if (target === null) return null;
    const name = server ? "iTerm" : basename(app, ".app");
    return { bundleId, name, exact: target.folder !== undefined || target.url !== undefined, target };
  } catch {
    return null;
  }
}

/** How long a person may rest their keyboard and mouse and still count as there. */
const AWAY_NS = 2 * 60 * 1e9;

/** Whether the app `bundleId` is in front and the keyboard or the mouse was used in the last 2 minutes. Any doubt: no. */
export async function personAt(exec: Exec, bundleId: string): Promise<boolean> {
  try {
    const front = (await exec(LSAPPINFO, ["front"])).stdout.trim();
    if (!front.startsWith("ASN:")) return false;
    const info = (await exec(LSAPPINFO, ["info", "-only", "bundleid", front])).stdout;
    if (/^"CFBundleIdentifier"="([^"]*)"/m.exec(info)?.[1] !== bundleId) return false;
    const hid = (await exec(IOREG, ["-c", "IOHIDSystem", "-r", "-d", "1"])).stdout;
    const idle = /"HIDIdleTime" = (\d+)/.exec(hid)?.[1];
    return idle !== undefined && Number(idle) < AWAY_NS;
  } catch {
    return false;
  }
}
