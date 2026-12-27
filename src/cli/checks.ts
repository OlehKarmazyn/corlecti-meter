import { basename, isAbsolute } from "node:path";
import type { Config, PublishTarget } from "../config/index.js";
import { readLateAfter } from "../config/schema.js";
import { rhythmText } from "../rules/rhythm.js";
import type { KeepChats } from "../service/keep-chats.js";
import { DEFAULT_KEEP_DAYS } from "../service/keep-chats.js";
import { shellQuote } from "../statusline/command.js";
import { type Contents, sizeText } from "../store/backup.js";
import type { NoticeProblem, NoticeTrouble } from "../store/notices.js";

// The one list of checks that `meter doctor` and `meter setup` show. Pure: the facts come from `facts.ts`, so every state of
// every check is a test with literals. A check never says "fix" about something a person may have left out on purpose.

export type CheckId =
  | "logs"
  | "reading"
  | "history-copy"
  | "program"
  | "command"
  | "settings"
  | "git"
  | "job"
  | "menu-bar"
  | "status-line"
  | "plan-limits"
  | "notifications"
  | "chats-kept"
  | "prices"
  | "leaves-this-mac";

export interface Check {
  id: CheckId;
  label: string;
  /** `ok`: works; `fix`: something is wrong and `fix` is the command that mends it; `info`: worth knowing, nothing to do */
  state: "ok" | "fix" | "info";
  line: string;
  /** the exact command; null unless the state is `fix` */
  fix: string | null;
}

/** What a history or a copy holds, and of which history it is. */
type Holding = Pick<Contents, "requests" | "snapshots" | "hostId">;

export interface Facts {
  /** the time of the run, ISO */
  now: string;
  home: string;
  /**
   * `closed`: the files and folders there that cannot be opened; `elsewhere`: the folder Claude Code writes to instead
   * (`CLAUDE_CONFIG_DIR`), null when it is this one or holds nothing
   */
  logs: {
    dir: string;
    enabled: boolean;
    chats: number;
    newestAt: string | null;
    closed: string[];
    elsewhere: string | null;
  };
  /** the config file, and whether it is there */
  config: { path: string; there: boolean };
  reads: {
    /** the start of the newest read; null: never */
    at: string | null;
    /** files and folders the newest read could not open */
    unread: number;
    /** the newest read that met records it does not know the format of; null: none did */
    notUnderstood: { at: string; records: number; version: string | null } | null;
    /** a meter run holds the lock now, or `setup` has just started the first read */
    running: boolean;
    /**
     * the store cannot be looked into: made by an older or a newer program, no store at all, damaged, held by a program, or gone
     * (missing or empty) while copies of it are there, or out of reach (no right to open it, a link to nowhere), so it may be whole
     */
    trouble: "older" | "newer" | "not a store" | "damaged" | "locked" | "gone" | "out of reach" | null;
    /** for `out of reach`: the reason and what to do, as sentences */
    why: string | null;
    /** the totals per quarter hour are not the ones their requests give */
    totalsDiffer?: boolean;
    /** a full sync of the last week found that and made them again */
    mended?: { at: string; rows: number } | null;
  };
  /** the copies of the history (`src/store/backup.ts`) */
  copies: {
    folder: string;
    /** why the folder is no use: it is a symbolic link, or this user may not read it */
    closed: "link" | "unreadable" | null;
    /** what the store holds; null: it is not there, or cannot be looked into */
    stored: Holding | null;
    /** the copies of this history that open; a time later than now is none */
    own: { count: number; bytes: number; newestAt: string | null; weeklyAt: string | null };
    /** of the copies of another history, the one with the most requests */
    foreign: { at: string; requests: number } | null;
    /**
     * the copy to put back, when the history is lost or a copy holds more than it: the most requests, then the most limit
     * readings, then the newest; every page of it was read, unless a run is on
     */
    best: ({ path: string; at: string } & Holding) | null;
    /** the names of the copies that came before it and are damaged */
    broken: string[];
    /** some copies were made by a newer version than this one, which cannot put them back */
    newer: boolean;
    /** a copy with more limit readings and fewer requests than the history: told, never offered */
    poorer: { path: string; at: string; requests: number; snapshots: number } | null;
    /** why the last copy could not be made */
    failure: string | null;
    /** for a history that is gone: its file is there, with nothing in it */
    emptied: boolean;
    /** a copy of the old format that is over 30 days old, beside a weekly copy that holds no less */
    oldFormat?: { path: string; at: string; bytes: number } | null;
  };
  /** the notifications: which are wanted (`noticesOn`), and why none comes */
  /** `hooks`: `hooksState` while a notice that a hook gives is switched on, else null */
  notices: { on: Record<NoticeTrouble, boolean>; problem: NoticeProblem | null; hooks: string | null };
  /** the store this config names */
  dbPath: string;
  /** `meter setup` is about to ask: a line that sends the reader to `meter setup` would send them where they are */
  asking?: boolean;
  intervalSeconds: number;
  /** the version of the running program, and of the installed copy (null: nothing is installed); `missing`: a file it lacks */
  program: {
    version: string;
    installed: string | null;
    missing: string | null;
    /** the copy met a setting it does not know, and this program knows them all */
    held?: boolean;
  };
  /**
   * the folder `meter` was started from when the terminal does not look into it (`npm i -g --prefix ~/.local`), so that a line
   * beginning with `meter` answers "command not found"; null: the name works, or the program was started some other way
   */
  offPath: string | null;
  /** whether git answers; null: not asked (a dry run) */
  git: boolean | null;
  /**
   * `loaded` null: launchd was not asked (a dry run starts no program); `nodeGone`: the Node the job names, when it is not there;
   * `exitCode`: how its last run ended, null while one is running, before the first and when launchd was not asked
   */
  job: { file: boolean; loaded: boolean | null; nodeGone: string | null; exitCode: number | null };
  swiftbar: {
    installed: boolean;
    /** undefined: not asked (a dry run) */
    running: boolean | undefined;
    /** the folder SwiftBar reads its plugins from; null: none chosen yet; undefined: not asked (a dry run) */
    folder: string | null | undefined;
    /** the folder meter writes its plugin file to */
    ours: string;
    /** the two folders are the same place */
    same: boolean;
    /** the plugin file is in `ours` */
    file: boolean;
    /** the Node that file names, when it is not there */
    nodeGone: string | null;
    /** `folder` is one meter does not write to (`src/service/guard.ts`) */
    blocked: boolean;
  };
  /** `statusLineState` of `src/service/statusline.ts` */
  statusLine: string;
  /** `sentTo`: the names of the targets that receive plan limits */
  limits: { enabled: boolean; newestAt: string | null; sentTo: string[] };
  keepChats: KeepChats;
  /** models of the last 30 days that this program has no price for; null: nothing was read yet */
  unpriced: string[] | null;
  /** the date of the price table of this program */
  priceTable: string;
  /** only `meter reprice` moves the store to the prices of this program: until then no cost can be read */
  recost: boolean;
  targets: PublishTarget[];
  oauthUsage: boolean;
  /** the config file, and what it holds that this program does not know, one sentence each */
  settings: { path: string; unknown: string[] };
}

/** What `reads.trouble` says when the history could not be opened at all: nothing of it can be shown, and no run could write it. */
export const SHUT: readonly Facts["reads"]["trouble"][] = [
  "not a store",
  "damaged",
  "locked",
  "gone",
  "out of reach",
];

/** Where SwiftBar is downloaded: it needs no Homebrew. */
export const SWIFTBAR_URL = "https://github.com/swiftbar/SwiftBar/releases/latest";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a read that met unknown records is shown. While Claude Code writes them every read of a chat in use renews it, and
 * a read of other files must not hide it; one odd record of the past is not worth a line for ever.
 */
const NOT_UNDERSTOOD_DAYS = 7;

/** A copy is made once a week: twice that is late, unless the logs were not read either. */
const COPY_LATE_DAYS = 14;
const READ_LATELY_DAYS = 7;
/**
 * The one sentence about logs in a format this program does not know, for `meter doctor`, `status.json` and the menu bar (its
 * plugin finds it among the warnings by "logs only partly read: "); null when there is nothing to say, or nothing any more.
 */
export function partlyReadLine(odd: Facts["reads"]["notUnderstood"], now: string): string | null {
  if (odd === null || older(odd.at, now, NOT_UNDERSTOOD_DAYS * DAY_MS)) return null;
  const version = odd.version === null ? "" : ` ${odd.version}`;
  return `Claude Code${version} logs only partly read: totals may be low, update Meter`;
}

/** The command that updates the program. */
const NEWEST = "npm i -g corlecti-meter@latest";

/** `just now`, `4 min ago`, `3 hours ago`, `2 days ago`. */
export function ago(at: string, now: string): string {
  const minutes = Math.floor((Date.parse(now) - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** `every hour`, `every 15 minutes`: the words of the page's Settings view. */
export const every = rhythmText;

/** A path as a person reads it: `~` for the home folder. */
export function short(path: string, home: string): string {
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

const older = (at: string, now: string, ms: number): boolean => Date.parse(now) - Date.parse(at) > ms;

const list = (names: string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

type Verdict = Omit<Check, "id" | "label" | "fix"> & { fix?: string };

const ok = (line: string): Verdict => ({ state: "ok", line });
const info = (line: string): Verdict => ({ state: "info", line });
const fix = (line: string, command: string): Verdict => ({ state: "fix", line, fix: command });

/** `meter setup`'s flags for the parts a person left out: without them it would add those, as `meter install` does. */
const leftOut = (f: Facts): string =>
  `${f.job.file ? "" : " --job no"}${f.swiftbar.file ? "" : " --menu-bar no"}`;

/** The command that writes the program again, with the parts that are there and no other. */
function again(f: Facts): string {
  const flags = leftOut(f);
  return flags === "" ? "meter install" : `meter setup${flags}`;
}

/** Puts `claudeDir` into a config that is not there yet; one that is there is opened, for the person to add the line. */
function nameFolder(config: Facts["config"], dir: string): string {
  if (config.there) return `open -e ${shellQuote(config.path)}`;
  const folder = config.path.slice(0, config.path.lastIndexOf("/"));
  return `mkdir -p ${shellQuote(folder)} && printf '%s\\n' ${shellQuote(JSON.stringify({ claudeDir: dir }))} > ${shellQuote(config.path)}`;
}

function logs({ logs: found, now, home, config }: Facts): Verdict {
  if (!found.enabled) return info("switched off in the config (sources.claudeCode.enabled)");
  const [closed] = found.closed;
  if (closed !== undefined) {
    const more = found.closed.length === 1 ? "" : ` (and ${found.closed.length - 1} more)`;
    return fix(
      `${short(closed, home)}${more} cannot be opened, so its chats are in no figure`,
      `chmod -R u+rX ${shellQuote(closed)}`,
    );
  }
  if (found.elsewhere !== null && found.newestAt === null) {
    return fix(
      `Claude Code keeps them in ${short(found.elsewhere, home)} (CLAUDE_CONFIG_DIR), Meter reads ${short(found.dir, home)}: its config needs "claudeDir": ${JSON.stringify(found.elsewhere)}`,
      nameFolder(config, found.elsewhere),
    );
  }
  if (found.newestAt === null) {
    return fix(
      `none at ${short(found.dir, home)} yet: ask Claude Code something, and Meter finds it at its next read`,
      "claude",
    );
  }
  if (found.chats === 0) {
    return fix(`no chats in ${short(found.dir, home)} any more; the figures read so far stay`, "claude");
  }
  const chats = `${found.chats.toLocaleString("en-US")} ${found.chats === 1 ? "chat" : "chats"}`;
  const line = `${chats}, the newest used ${ago(found.newestAt, now)}`;
  if (found.elsewhere === null) return ok(line);
  return info(
    `${line}; those in ${short(found.elsewhere, home)} (CLAUDE_CONFIG_DIR) are not read: claudeDir in the config names one folder`,
  );
}

const requests = (count: number): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "request" : "requests"}`;

const limitReadings = (count: number): string =>
  `${count.toLocaleString("en-US")} limit ${count === 1 ? "reading" : "readings"}`;

type Counts = Pick<Contents, "requests" | "snapshots">;

/** `5 requests and 0 limit readings`. */
export const holdings = (counts: Counts): string =>
  `${requests(counts.requests)} and ${limitReadings(counts.snapshots)}`;

/** The time of a copy, to the minute: `2026-12-01 10:00 UTC`. */
export const minuteOf = (at: string): string => `${at.slice(0, 16).replace("T", " ")} UTC`;

/**
 * What putting `copy` back costs, as a sentence. `stored`: what the history holds, null when it cannot be counted; `there`: a file
 * of it is there and goes aside. The numbers are a least: totals do not say which rows the two have in common.
 */
export function lossText(stored: Holding | null, copy: Holding & { at: string }, there: boolean): string {
  const logs =
    "meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back.";
  if (!there) return `The copy does not hold what was recorded after ${minuteOf(copy.at)}: ${logs}`;
  if (stored !== null && stored.hostId !== copy.hostId)
    return `It is another history than the copy's, so all of it goes aside: ${logs}`;
  const more = [
    ...(stored !== null && stored.requests > copy.requests
      ? [requests(stored.requests - copy.requests)]
      : []),
    ...(stored !== null && stored.snapshots > copy.snapshots
      ? [limitReadings(stored.snapshots - copy.snapshots)]
      : []),
  ];
  const least = more.length === 0 ? "" : ` (at least ${more.join(" and ")})`;
  return `What the copy does not hold goes aside with it${least}, all that was recorded after ${minuteOf(copy.at)} included: ${logs}`;
}

/** The same at the end of a line of a check, which has no full stop. */
const costs = ({ copies: { stored, best } }: Facts, there: boolean): string =>
  best === null ? "" : `. ${lossText(stored, best, there).slice(0, -1)}`;

const compared = (copy: Counts & { at: string }, stored: Counts, now: string): string =>
  `the copy made ${ago(copy.at, now)} holds ${holdings(copy)}, the history ${stored.requests.toLocaleString("en-US")} and ${stored.snapshots.toLocaleString("en-US")}`;

/** A copy that would bring limit readings back and lose requests. */
export const poorerText = (copy: Counts & { at: string }, stored: Counts, now: string): string =>
  `${compared(copy, stored, now)}. Putting it back would lose requests, so it is not offered.`;

/** The damaged copies by name, as a sentence to follow another; empty when there is none. */
export function brokenText(broken: string[]): string {
  if (broken.length === 0) return "";
  return `. ${list(broken)} ${broken.length === 1 ? "is" : "are"} damaged and left out`;
}

/** The command that puts back the copy `best` of the facts; it asks first. */
const RESTORE = "meter restore";

/** `problem`, then what puts the copy back; nothing is moved while a run may write. */
function putBack(f: Facts, problem: string, does: string): Verdict {
  return f.reads.running
    ? info(`${problem}. ${WAIT}`)
    : fix(`${problem}. ${does}${brokenText(f.copies.broken)}`, RESTORE);
}

const WAIT = "A read is running: look again when it has ended";

function gone(f: Facts): Verdict {
  const { best, broken, closed, emptied, folder, newer } = f.copies;
  const problem = `the history is gone: ${short(f.dbPath, f.home)} is ${emptied ? "empty" : "missing"}`;
  if (best === null && newer) {
    return fix(`${problem}. Its copies were made by a newer version than this one`, NEWEST);
  }
  if (best === null) {
    const why =
      closed === "unreadable"
        ? "This user may not open the folder of its copies"
        : broken.length > 0
          ? `None of its copies is whole${brokenText(broken)}`
          : "None of its copies could be opened";
    return fix(`${problem}. ${why}`, `open -R ${shellQuote(folder)}`);
  }
  return putBack(
    f,
    problem,
    `This puts back the copy made ${ago(best.at, f.now)}, with ${requests(best.requests)}${costs(f, false)}`,
  );
}

function reading(f: Facts): Verdict {
  const { at, unread, running, trouble } = f.reads;
  if (trouble === "older") {
    // reading brings the history up to date, and an older installed copy could not open it after that: the copy goes first
    const { installed, version } = f.program;
    return fix(
      "the history was made by an older version and is brought up to date by the next read",
      installed !== null && installed !== version ? again(f) : "meter sync",
    );
  }
  if (trouble === "newer") {
    return fix("the history was made by a newer version than this one", NEWEST);
  }
  const path = short(f.dbPath, f.home);
  const { best } = f.copies;
  if (trouble === "not a store" && best !== null) {
    return putBack(
      f,
      `the file at ${path} is not a history of Meter`,
      `This moves it aside and puts back the copy made ${ago(best.at, f.now)}, with ${requests(best.requests)}${costs(f, true)}`,
    );
  }
  if (trouble === "not a store") {
    return fix(
      `the file at ${path} is not a history of Meter: move it away, or set another dbPath in the config`,
      `open -R ${shellQuote(f.dbPath)}`,
    );
  }
  if (trouble === "gone") return gone(f);
  if (trouble === "out of reach") return fix(String(f.reads.why), `open -R ${shellQuote(f.dbPath)}`);
  if (trouble === "damaged" && best !== null) {
    return putBack(
      f,
      `the history at ${path} is damaged`,
      `This moves it aside and puts back the copy made ${ago(best.at, f.now)}, with ${requests(best.requests)}${costs(f, true)}`,
    );
  }
  if (trouble === "damaged") {
    return fix(
      `the history at ${path} is damaged: put a backup in its place, or move it away and the next read starts a new one${brokenText(f.copies.broken)}`,
      `open -R ${shellQuote(f.dbPath)}`,
    );
  }
  if (trouble === "locked") {
    return fix(
      `the history at ${path} is held by another program: this names it`,
      `lsof ${shellQuote(f.dbPath)}`,
    );
  }
  if (running)
    return info(at === null ? "the first read has started, give it a minute" : "reading right now");
  if (f.reads.totalsDiffer === true) {
    return fix(
      "the totals do not agree with the requests they are made of",
      "meter ingest --rebuild-summary",
    );
  }
  // also before the first good read: a run that left something unread is not one
  if (unread > 0) {
    const what = unread === 1 ? "1 file or folder" : `${unread} files or folders`;
    return fix(`${what} could not be opened, so the totals may be low`, "meter sync");
  }
  if (at === null) {
    // before anything is installed, or without a log, there is nothing to be late with
    return f.program.installed === null || f.logs.newestAt === null
      ? info("not read yet")
      : fix("not read yet", "meter sync");
  }
  const odd = f.reads.notUnderstood;
  const partly = partlyReadLine(odd, f.now);
  if (odd !== null && partly !== null) {
    const records = `${odd.records.toLocaleString("en-US")} ${odd.records === 1 ? "record" : "records"}`;
    return fix(
      `${partly} (${records}, read ${ago(odd.at, f.now)}). If this is the newest version, the one that knows the new log format is on its way`,
      NEWEST,
    );
  }
  const line = `last read ${ago(at, f.now)}`;
  const late = older(at, f.now, readLateAfter(f) * 1000);
  if (late && f.job.file) return fix(`${line}, expected ${every(f.intervalSeconds)}`, "meter sync");
  const { mended } = f.reads;
  if (mended !== undefined && mended !== null) {
    return info(
      `${line}. The totals did not agree with the requests (${mended.rows} rows) and were made again ${ago(mended.at, f.now)}: please report it`,
    );
  }
  return late ? info(`${line}; meter sync reads again`) : ok(line);
}

function historyCopy(f: Facts): Verdict {
  const { folder, closed, stored, own, foreign, best, broken, poorer, failure } = f.copies;
  if (closed !== null) {
    return fix(
      closed === "link"
        ? `${short(folder, f.home)} is a symbolic link, and Meter makes no copy through one: put a folder in its place`
        : `${short(folder, f.home)} cannot be opened by this user, so no copy can be made`,
      `open -R ${shellQuote(folder)}`,
    );
  }
  // `reading` says what is wrong with the history and offers a copy
  if (f.reads.trouble === "damaged" || (stored === null && f.reads.trouble !== null)) {
    return info("not compared: the history itself cannot be read");
  }
  if (failure !== null) {
    const last =
      own.newestAt === null
        ? "there is none"
        : `the last good copy is ${ago(own.newestAt, f.now).replace(" ago", " old")}`;
    const more =
      stored === null || best === null
        ? ""
        : `. ${compared(best, stored, f.now)}: meter restore puts it back`;
    return fix(`could not be made: ${failure}; ${last}${more}`, "meter sync");
  }
  if (stored !== null && best !== null) {
    return putBack(
      f,
      compared(best, stored, f.now),
      `This puts the copy back and moves the history aside${costs(f, true)}`,
    );
  }
  if (stored !== null && broken.length > 0) {
    return fix(
      `a copy holds more than the history, but it cannot be put back${brokenText(broken)}`,
      `open -R ${shellQuote(folder)}`,
    );
  }
  const { at } = f.reads;
  const readLately = at !== null && !older(at, f.now, READ_LATELY_DAYS * DAY_MS);
  if (own.weeklyAt !== null && older(own.weeklyAt, f.now, COPY_LATE_DAYS * DAY_MS) && readLately) {
    return fix(
      `the newest is ${ago(own.weeklyAt, f.now).replace(" ago", " old")}, although the logs were read ${ago(at, f.now)}`,
      "meter sync",
    );
  }
  if (stored !== null && poorer !== null) {
    return info(
      `${poorerText(poorer, stored, f.now)} Delete ${basename(poorer.path)} from ${short(folder, f.home)} to end this line`,
    );
  }
  const made =
    own.newestAt === null
      ? "made by the next read"
      : `made ${ago(own.newestAt, f.now)}, ${own.count} ${own.count === 1 ? "copy" : "copies"}, ${sizeText(own.bytes)}`;
  const { oldFormat } = f.copies;
  if (oldFormat !== undefined && oldFormat !== null) {
    return info(
      `${made}. The copy from before the new format (${sizeText(oldFormat.bytes)}, ${oldFormat.at.slice(0, 10)}) keeps what no newer one does, the raw usage of each request: rm ${shellQuote(oldFormat.path)} removes it`,
    );
  }
  if (foreign !== null) {
    return info(
      `${made}. One of another history is there too, of ${foreign.at.slice(0, 10)} with ${requests(foreign.requests)}: Meter never removes it`,
    );
  }
  return own.newestAt === null ? info(made) : ok(made);
}

function program(f: Facts): Verdict {
  const { version, installed, missing, held } = f.program;
  if (installed === null) return fix("not set up yet", "meter setup");
  if (missing !== null) return fix(`the installed copy is not whole: ${missing} is missing`, again(f));
  if (installed === version) return ok(version);
  const stopped = held ? ". The copy does not know a setting of config.json, so it publishes nothing" : "";
  return fix(`the installed copy is ${installed}, this program is ${version}${stopped}`, again(f));
}

function settings({ settings: { path, unknown } }: Facts): Verdict | null {
  if (unknown.length === 0) return null;
  return fix(
    `${unknown.join("; ")}. Nothing is published until it is solved: correct it if it is a typing error; if a newer Meter wrote it, update this one and run meter install`,
    `open -e ${shellQuote(path)}`,
  );
}

function command({ offPath, home }: Facts): Verdict | null {
  if (offPath === null) return null;
  const folder = offPath.startsWith(`${home}/`) ? `$HOME${offPath.slice(home.length)}` : offPath;
  return fix(
    `the terminal does not know the word meter yet: it is in ${short(offPath, home)}. Run this, then open a new terminal window`,
    `echo ${shellQuote(`export PATH="${folder}:$PATH"`)} >> ~/.zprofile`,
  );
}

function git({ git: answers }: Facts): Verdict {
  if (answers === null) return info("not checked in a dry run");
  if (answers) return ok("found, so all folders of one repository count as one project");
  return fix(
    "not found, so every folder counts as a project of its own. Meter tries again at every read",
    "xcode-select --install",
  );
}

function job(f: Facts): Verdict {
  if (f.job.file && f.job.nodeGone !== null) {
    return fix(`cannot start: the Node it runs is gone (${short(f.job.nodeGone, f.home)})`, again(f));
  }
  if (f.job.loaded === true && f.job.exitCode !== null && f.job.exitCode !== 0) {
    return fix(
      `its last run could not finish everything (exit code ${f.job.exitCode}): a board or another computer was not reached, or something failed. The log says which: ~/Library/Logs/corlecti-meter/sync.err.log. This runs the same now`,
      "meter sync",
    );
  }
  if (f.job.loaded === true) {
    return ok(`running: new logs ${every(f.intervalSeconds)}, plan limits every 5 minutes`);
  }
  if (f.program.installed === null) return info("not installed yet");
  if (!f.job.file) return info("left out: logs are read when you run meter sync. meter setup can add it");
  if (f.job.loaded === null) return info("installed; a dry run does not ask macOS whether it runs");
  return fix("installed, but macOS is not running it", again(f));
}

function menuBar(f: Facts): Verdict {
  const { installed, running, folder, ours, same, file, nodeGone, blocked } = f.swiftbar;
  if (!installed) {
    return file
      ? fix(
          "needs the free app SwiftBar in Applications. Get it here, then run meter doctor for the last step",
          `open ${SWIFTBAR_URL}`,
        )
      : info(
          `needs the free app SwiftBar, which is not installed (${SWIFTBAR_URL}). The page works without it`,
        );
  }
  if (!file) {
    return info(
      f.program.installed === null
        ? "SwiftBar is installed"
        : "left out: SwiftBar is installed, meter setup can add Meter to it",
    );
  }
  if (nodeGone !== null) {
    return fix(
      `its menu cannot run anything: the Node it names is gone (${short(nodeGone, f.home)})`,
      again(f),
    );
  }
  if (folder === undefined)
    return info("the file is there; a dry run does not ask which folder SwiftBar reads");
  if (folder === null) {
    // its own question opens a file window that does not show ~/Library
    return fix(
      `SwiftBar has no plugin folder yet. This gives it ${short(ours, f.home)}, so it need not ask`,
      `killall SwiftBar; defaults write com.ameba.SwiftBar PluginDirectory ${shellQuote(ours)} && open -a SwiftBar`,
    );
  }
  if (same) {
    return running === false
      ? fix("SwiftBar has the file of Meter, and is not running", "open -a SwiftBar")
      : ok("SwiftBar shows Meter");
  }
  if (blocked) {
    return fix(
      `SwiftBar reads ${short(folder, f.home)}, where Meter cannot put its file: choose another folder in SwiftBar, then run meter setup`,
      "open -a SwiftBar",
    );
  }
  return fix(
    `SwiftBar reads ${short(folder, f.home)}, the file of Meter is in ${short(ours, f.home)}`,
    `meter setup${leftOut(f)}`,
  );
}

function statusLine(f: Facts): Verdict {
  const { statusLine: state } = f;
  if (state === "installed") return ok("connected");
  if (state === "not installed")
    return info(`not connected${f.asking ? "" : "; meter setup can connect it, for the plan limits"}`);
  if (state === "another command")
    return info("you have one of your own; Meter can show it inside its own, for the plan limits");
  if (state.startsWith("the folder "))
    return fix(
      "the folder of its readings is not there, so every reading is dropped",
      f.limits.enabled ? "meter sync" : "meter statusline install",
    );
  const nodeGone = /^node (.*) is gone: /.exec(state)?.[1];
  return nodeGone !== undefined
    ? fix(`the Node it runs is gone (${short(nodeGone, f.home)})`, "meter statusline install")
    : fix("the program it runs is gone", again(f));
}

function planLimits(f: Facts): Verdict {
  if (!f.limits.enabled) return info("switched off in the config (limits.enabled)");
  const connected = f.statusLine === "installed";
  const at = f.limits.newestAt;
  if (at === null) {
    return info(
      connected
        ? "no reading yet: one comes with the next answer in Claude Code, on a Pro, Max or Ultra plan"
        : "no reading yet: they come through the status line",
    );
  }
  const line = `read ${ago(at, f.now)}`;
  if (!older(at, f.now, DAY_MS)) return ok(line);
  // no command brings a reading: Claude Code gives one with an answer
  return info(
    connected
      ? `${line}: a new reading comes with the next answer in Claude Code, on a Pro, Max or Ultra plan`
      : `${line}; new readings come through the status line`,
  );
}

/** Which notices are switched on and can come: about a limit only while the limits are read. */
export function noticesOn({
  limits,
  notify,
}: Pick<Config, "limits" | "notify">): Record<NoticeTrouble, boolean> {
  const { fiveHour, week, speed, back } = limits.notify;
  const look = notify.asleepMinutes !== null || notify.cacheExpires;
  const hooked = notify.sessionDone || notify.sessionAsks;
  return { show: look || hooked || (limits.enabled && (fiveHour || week || speed || back)), look };
}

/** Why no notice comes though one is switched on; null: they work, or none is wanted. */
export function noticeProblem(
  config: Pick<Config, "limits" | "notify">,
  stopped: readonly NoticeProblem[],
): NoticeProblem | null {
  const on = noticesOn(config);
  return stopped.find(({ kind }) => on[kind]) ?? null;
}

/** A switch is on that only a hook of Claude Code serves, and the hook is not there; `hooks`: what `hooksState` says. */
function noHook(f: Facts, hooks: string): Verdict {
  const none = "switched on, but none comes when a session is done or waits:";
  if (hooks === "not installed") return fix(`${none} the hook is not installed`, "meter hooks install");
  if (hooks === "switched off") {
    return fix(
      `${none} disableAllHooks switches the hooks of Claude Code off. Take it out of the file`,
      `open -e ${shellQuote(f.keepChats.path)}`,
    );
  }
  const what = `${none} ${hooks.replace(/: run meter hooks install$/, "")}`;
  // the entry of the hook is a file of the app copy, which the hooks' own command does not make
  return fix(what, hooks.endsWith("hook.js is gone") ? again(f) : "meter hooks install");
}

function notifications(f: Facts): Verdict {
  const {
    notices: { on, problem, hooks },
    logs,
    now,
  } = f;
  if (!on.show) return info("switched off: meter config set limits.notify.fiveHour true");
  if (problem === null && hooks !== null && hooks !== "installed" && hooks !== "by hand") {
    return noHook(f, hooks);
  }
  if (problem === null && on.look && !logs.enabled) {
    return info(
      "switched on, but none comes about a session that waits: its source is off (sources.claudeCode.enabled)",
    );
  }
  if (problem === null) return ok("switched on");
  const line = `they do not come: ${problem.reason.replace(/\.$/, "")} (since ${ago(problem.since, now)})`;
  return fix(line, problem.kind === "show" ? "meter notify test" : "meter waiting");
}

function chatsKept({ keepChats: kept, home }: Facts): Verdict {
  if (!isAbsolute(kept.path)) {
    return fix(
      "CLAUDE_CONFIG_DIR is not an absolute path, so the settings of Claude Code are not found",
      "unset CLAUDE_CONFIG_DIR",
    );
  }
  if (!kept.readable)
    return fix(`${short(kept.path, home)} is not valid JSON`, `open -e ${shellQuote(kept.path)}`);
  if (kept.days === null) {
    return fix(
      `cleanupPeriodDays in ${short(kept.path, home)} is not a whole number of days, 1 or more`,
      `open -e ${shellQuote(kept.path)}`,
    );
  }
  const days = `${kept.days} ${kept.days === 1 ? "day" : "days"}`;
  if (kept.managed) return ok(`${days}, set by your organization`);
  return ok(kept.set || kept.days !== DEFAULT_KEEP_DAYS ? days : `${days}, the default of Claude Code`);
}

function prices({ unpriced, priceTable, recost }: Facts): Verdict {
  const of = `(price table of ${priceTable})`;
  if (recost) {
    return fix(
      `Meter's prices changed, and history is not recounted on its own: no cost is shown until then ${of}`,
      "meter reprice",
    );
  }
  if (unpriced === null) return info(`checked after the first read of the logs ${of}`);
  if (unpriced.length === 0) return ok(`known for every model of the last 30 days ${of}`);
  return fix(
    `${list(unpriced)} ${unpriced.length === 1 ? "has" : "have"} no price yet, so the cost leaves ${unpriced.length === 1 ? "it" : "them"} out. If this is the newest version of Meter, the price is on its way ${of}`,
    NEWEST,
  );
}

function leaves({ targets, limits, oauthUsage, home, settings: { unknown } }: Facts): Verdict {
  const on = unknown.length > 0 ? [] : targets.filter((target) => target.enabled);
  const boards = on.filter((target) => target.kind === "corlecti-map" && target.boardId !== null);
  const folders = on.flatMap((target) => (target.dir === null ? [] : [short(target.dir, home)]));
  const sent = [
    ...boards.map(({ name }) => {
      const what = limits.sentTo.includes(name) ? "daily figures and plan limits" : "daily figures";
      return `${what} to a Corlecti Map board (${name})`;
    }),
    ...(oauthUsage ? ["one question about your plan limits to Anthropic (limits.oauthUsage)"] : []),
  ];
  const copy = folders.length === 0 ? "" : `; a copy of the figures goes to ${list(folders)}`;
  return sent.length === 0
    ? ok(copy === "" ? "nothing: the figures stay here" : `nothing${copy}`)
    : info(`${list(sent)}${copy}`);
}

/** A check that has nothing to say (null) is left out. */
const CHECKS: readonly [CheckId, string, (facts: Facts) => Verdict | null][] = [
  ["logs", "Claude Code logs", logs],
  ["reading", "Reading them", reading],
  ["history-copy", "Copy of the history", historyCopy],
  ["program", "Program", program],
  ["command", "Command", command],
  ["settings", "Settings file", settings],
  ["git", "Git", git],
  ["job", "Background job", job],
  ["menu-bar", "Menu bar", menuBar],
  ["status-line", "Status line", statusLine],
  ["plan-limits", "Plan limits", planLimits],
  ["notifications", "Notifications", notifications],
  ["chats-kept", "Chats are kept", chatsKept],
  ["prices", "Prices", prices],
  ["leaves-this-mac", "Leaves this Mac", leaves],
];

/** Every check, in the order a person reads them. */
export function checksOf(facts: Facts): Check[] {
  return CHECKS.flatMap(([id, label, judge]) => {
    const verdict = judge(facts);
    if (verdict === null) return [];
    const { state, line, fix: mend = null } = verdict;
    return [{ id, label, state, line, fix: mend }];
  });
}

const MARK = { ok: "✓", fix: "!", info: "·" } as const;

/** One line per check, and under a `fix` the command. */
export function checkText(checks: readonly Check[]): string {
  const width = Math.max(...checks.map((check) => check.label.length));
  return checks
    .map((check) => {
      const line = `  ${MARK[check.state]} ${check.label.padEnd(width)}  ${check.line}\n`;
      return check.fix === null ? line : `${line}    ${" ".repeat(width)}  Fix: ${check.fix}\n`;
    })
    .join("");
}

/** `Nothing to fix.` or `2 things to fix.` */
export function verdictText(checks: readonly Check[]): string {
  const count = checks.filter((check) => check.state === "fix").length;
  return count === 0 ? "Nothing to fix." : `${count} ${count === 1 ? "thing" : "things"} to fix.`;
}
