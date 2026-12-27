import { homedir } from "node:os";
import type { WindowFamily, WindowListObject, WindowObject, WindowStep } from "../contract/window.js";
import { nowIso } from "../rollup/clock.js";
import { zonedDayStartUtc } from "../rollup/time.js";
import { money, textTable } from "../rollup/view.js";
import {
  explainWindow,
  type FiveHourWindow,
  fiveHourWindows,
  fullAtOf,
  listWindows,
} from "../rollup/window.js";
import { localTime } from "../rules/date-text.js";
import { localDay } from "../rules/day.js";
import { win5LogsRead, win5Notes, win5Share, win5Used } from "../rules/win5.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { readSessionTitle } from "../sources/claude-code/title.js";
import { isParserBehind, openReader } from "../store/sources.js";
import type { Command } from "./index.js";
import { neverHadLogs, noLogsLine, notReadLine } from "./logs.js";

const LISTED = 20;
const SHOWN = 10;
const TITLE_CHARS = 48;
const HALF_DAY = 12 * 60;

const WALL_TIME = /^(?:(\d{4}-\d{2}-\d{2})[ T])?([01]\d|2[0-3]):([0-5]\d)$/;

/** The instant of a wall-clock time in the zone; a time that the clocks skip is taken an hour earlier. */
function wallTime(day: string, minutes: number, timezone: string): number {
  const guess = Date.parse(zonedDayStartUtc(day, timezone)) + minutes * 60_000;
  const [hour = 0, minute = 0] = localTime(new Date(guess).toISOString(), timezone)
    .slice(11)
    .split(":")
    .map(Number);
  // the clocks may have moved since the day began: off by an hour at most, never by a day
  const off = minutes - hour * 60 - minute;
  return guess + (off > HALF_DAY ? off - 2 * HALF_DAY : off < -HALF_DAY ? off + 2 * HALF_DAY : off) * 60_000;
}

/** `--at`: an ISO time with its zone, a local date and time, or a local time (its latest passing); null when it is none. */
function instantOf(text: string, timezone: string, now: string): number | null {
  const wall = WALL_TIME.exec(text);
  if (wall === null) {
    const at = /T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? Date.parse(text) : Number.NaN;
    return Number.isFinite(at) ? at : null;
  }
  const minutes = Number(wall[2]) * 60 + Number(wall[3]);
  if (wall[1] !== undefined) {
    const day = Date.parse(`${wall[1]}T00:00:00Z`);
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== wall[1]) return null;
    return wallTime(wall[1], minutes, timezone);
  }
  const today = localDay(now, timezone);
  const at = wallTime(today, minutes, timezone);
  if (at <= Date.parse(now)) return at;
  const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 24 * 3_600_000).toISOString().slice(0, 10);
  return wallTime(yesterday, minutes, timezone);
}

const short = (sessionId: string): string => sessionId.slice(0, 8);

function cut(title: string): string {
  const chars = [...title];
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS - 1).join("")}…` : title;
}

/** `1 session`, `2 sessions`. */
const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

function windowText(result: WindowObject, titleOf: (sessionId: string) => string | null): string {
  const { window, totals, families, timezone } = result;
  const local = (iso: string): string => localTime(iso, timezone);
  const clock = (iso: string): string => local(iso).slice(11);
  const facts = {
    used: window.used_points,
    givenBack: window.given_back_points,
    unseen: window.unseen_points,
    notRead: window.not_read_points,
    notReadFrom: window.not_read_from,
    logsRead: win5LogsRead({ logsReadAt: window.logs_read_at, readAt: window.read_at }, timezone),
    readCommand: "meter ingest",
    readAt: window.read_at,
    fullAt: window.full_at,
    withoutPointsUsd: totals.cost_without_points_usd,
    unpricedTokens: totals.unpriced_tokens,
    priced: totals.cost_usd !== null,
    runs: families.some((family) => runsOf(family) > 0),
    shares: families.some((family) => family.points !== null),
    unseenRow: false,
  };
  const notes = win5Notes(facts, clock, money);
  const lines = [
    `5-hour window ${local(window.starts_at)} to ${clock(window.resets_at)} (${timezone})${window.running ? ", running" : ""}: ${win5Used(facts, clock)}`,
    `≈ ${money(totals.cost_usd)} API-equivalent · ${counted(totals.requests, "request")} · ${counted(totals.sessions, "session")}`,
    ...notes.top,
  ];
  const familyOf = new Map(families.map((family) => [family.session_id, family]));
  const nameOf = (id: string | null): string => {
    const family = id === null ? undefined : familyOf.get(id);
    return family === undefined ? "" : `${family.project} ${short(family.session_id)}`;
  };
  const isRead = (step: WindowStep): boolean =>
    window.not_read_from === null || Date.parse(step.from) < Date.parse(window.not_read_from);
  const steps = result.steps.filter((step) => step.points > 0 || (isRead(step) && step.cost_usd !== 0));
  if (steps.length > 0) {
    lines.push(
      "",
      textTable([
        ["when", "used", "cost", "most of it"],
        ...steps.map((step) => [
          `${clock(step.from)}-${clock(step.to)}`,
          `+${step.points}%`,
          money(step.cost_usd),
          isRead(step) ? nameOf(step.top_session_id) : "not read yet",
        ]),
      ]),
    );
  }
  if (families.length > 0) {
    lines.push(
      "",
      textTable([FAMILY_HEAD, ...families.slice(0, SHOWN).map((f) => familyRow(f, local, titleOf))]),
    );
    const rest = families.slice(SHOWN);
    if (rest.length > 0) {
      const points = rest.every((f) => f.points === null)
        ? null
        : rest.reduce((sum, f) => sum + (f.points ?? 0), 0);
      const cents = rest.reduce((sum, f) => sum + Math.round((f.cost_usd ?? 0) * 100), 0);
      const cost = rest.every((f) => f.cost_usd === null) ? null : cents / 100;
      lines.push(
        `and ${rest.length} more: ${win5Share(points)} of the limit, ${money(cost)} (all of them: --json)`,
      );
    }
  }
  lines.push("", ...notes.below);
  return `${lines.join("\n").trimEnd()}\n`;
}

const FAMILY_HEAD = ["limit", "cost", "sub-agents", "runs", "project", "began", "session", "name"];

/** The sessions a family has beside its root. */
const runsOf = (family: WindowFamily): number =>
  family.sessions.filter((session) => session.session_id !== family.session_id).length;

function familyRow(
  family: WindowFamily,
  local: (iso: string) => string,
  titleOf: (sessionId: string) => string | null,
): string[] {
  const runs = runsOf(family);
  const began = family.started_at ?? family.first_at;
  const title = family.host === null ? titleOf(family.session_id) : null;
  return [
    win5Share(family.points),
    money(family.cost_usd),
    family.subagent_cost_usd === 0 ? "" : money(family.subagent_cost_usd),
    runs === 0 ? "" : String(runs),
    family.host === null ? family.project : `${family.project} (${family.host})`,
    began === null ? "" : local(began).slice(5),
    short(family.session_id),
    title === null ? "" : cut(title),
  ];
}

function listText(list: WindowListObject): string {
  const local = (iso: string): string => localTime(iso, list.timezone);
  return `${textTable([
    ["window", "used", "full at", "cost", "most of it"],
    ...list.windows.map((w) => [
      `${local(w.starts_at)}-${local(w.resets_at).slice(11)}`,
      `${w.used_points}%`,
      w.full_at === null ? "" : local(w.full_at).slice(11),
      money(w.cost_usd),
      w.not_read_points > 0 && w.not_read_points >= (w.top?.points ?? 0)
        ? `${w.not_read_points}% not read yet`
        : w.top === null
          ? ""
          : `${win5Share(w.top.points)} ${w.top.project} ${short(w.top.session_id)}`,
    ]),
  ])}\n${list.windows.some((w) => w.given_back_points > 0) ? "Over 100%: points were given back inside the window.\n" : ""}One of them: meter window --at "${local(list.windows[0]?.starts_at ?? list.generated_at)}"\n`;
}

function withTitles(result: WindowObject, titleOf: (sessionId: string) => string | null): WindowObject {
  return {
    ...result,
    families: result.families.map((family) => ({
      ...family,
      title: titleOf(family.session_id),
      sessions: family.sessions.map((session) => ({ ...session, title: titleOf(session.session_id) })),
    })),
  };
}

// `meter window`: where the 5-hour limit went. The running window, or the newest one there is a reading of; `--at` another one,
// `--list` the newest 20. Read-only and on this Mac only: it opens the store read-only and takes no lock. The names of the
// sessions are read from their transcripts for the terminal, and for `--json` only when `--titles` asks for them.
export const window: Command = {
  name: ["window"],
  flags: { at: "string", list: "boolean", titles: "boolean" },
  run({ flags, config, io }) {
    const now = nowIso(io.env);
    const refuse = (sentence: string): number => {
      io.err(sentence);
      return 2;
    };
    let at: number | null = null;
    if (typeof flags.at === "string") {
      if (flags.list === true) return refuse("window: --at and --list do not go together\n");
      at = instantOf(flags.at, config.timezone, now);
      if (at === null) {
        return refuse(
          `window: --at takes a time such as 14:30, "2026-11-12 14:30" or 2026-11-12T13:30:00Z, got "${flags.at}"\n`,
        );
      }
    }
    const reader = openReader(config.dbPath);
    try {
      if (neverHadLogs(reader, config)) return refuse(noLogsLine(config.claudeDir));
      const notRead = notReadLine(reader, config);
      if (notRead !== null) return refuse(notRead);
      if (reader === null)
        return refuse(`window: no store at ${config.dbPath}; run \`meter ingest\` first\n`);
      const windows = fiveHourWindows(reader);
      if (windows.length === 0 && !config.limits.enabled) {
        return refuse(
          "The plan limits are off, so there is no reading of the 5-hour limit. Turn them on with `meter config set limits.enabled true`, then use Claude Code.\n",
        );
      }
      if (windows.length === 0) {
        return refuse(
          "No reading of the 5-hour limit yet. Readings come from the status line of Claude Code: run `meter statusline install`, then use Claude Code.\n",
        );
      }
      // lines under the answer: what would make it another one, and where to look next
      const source = createClaudeCodeSource();
      const after = [
        ...(isParserBehind(reader, { source: source.name, version: source.parserVersion })
          ? [
              "The runs of a session are not joined to it yet: this version of Meter has not read all logs. Run `meter ingest` once.",
            ]
          : []),
        ...(config.limits.enabled
          ? []
          : [
              "The plan limits are off, so no new reading comes. Turn them on with `meter config set limits.enabled true`.",
            ]),
      ];
      const context = { now, home: io.env.HOME || homedir() };
      if (flags.list === true) {
        const list = listWindows(reader, config, windows.slice(0, LISTED), context);
        io.out(
          flags.json === true
            ? `${JSON.stringify(list)}\n`
            : [listText(list), ...after.map((line) => `${line}\n`)].join(""),
        );
        return 0;
      }
      const wanted = (w: FiveHourWindow): boolean =>
        at === null || (Date.parse(w.startsAt) <= at && at < Date.parse(w.resetsAt));
      const found = windows.find(wanted);
      if (found === undefined) {
        return refuse(
          `No reading of a 5-hour window at ${localTime(new Date(at ?? 0).toISOString(), config.timezone)}. The windows there are: meter window --list\n`,
        );
      }
      const result = explainWindow(reader, config, found, context);
      const titleOf = (sessionId: string): string | null => readSessionTitle(config.claudeDir, sessionId);
      if (at === null && windows.length > 1) {
        const emptied = windows.find((w) => fullAtOf(w) !== null);
        if (emptied !== undefined && emptied !== found) {
          const day = localTime(emptied.startsAt, config.timezone);
          after.push(`The last one that was used up: meter window --at "${day}"`);
        }
        after.push("Earlier windows: meter window --list");
      }
      if (flags.json !== true) {
        const under = after.length === 0 ? "" : `\n${after.join("\n")}\n`;
        io.out(`${windowText(result, titleOf)}${under}`);
      } else io.out(`${JSON.stringify(flags.titles === true ? withTitles(result, titleOf) : result)}\n`);
      return 0;
    } finally {
      reader?.close();
    }
  },
};
