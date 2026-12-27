import { localDay } from "../rules/day.js";
import { sameReset, sameWindow } from "../rules/reset.js";
import { type FiveHourMark, fiveHourMarks, type SegmentReading } from "../store/limits.js";
import type { NoticeKind, SaidNotice } from "../store/notices.js";
import type { Wait } from "./waiting.js";

// Decides which notices are due before a plan limit runs out and after a used-up one has reset, and in which words; and has
// the words of the ones about a session (it has waited for long: `waiting.ts`; it is done, stopped or asks: `src/hook/`) and
// about a cache that expires (`cache.ts`). Pure: readings, forecast, what was said before and the clock go in; the notices and
// the new memory come out. Of a limit numbers and times only; of a session the display name of its project, the kind of the
// wait, times, tokens and a price, never a path, a command, a title or an id.

const MINUTE_MS = 60_000;

/** An older reading says nothing about now: a Mac that wakes up must not warn from the evening before. */
export const NOTICE_MAX_AGE_MS = 15 * MINUTE_MS;

export const FIVE_HOUR_AT = 80;
export const WEEK_AT = 90;
/** The speed of the 5-hour limit is taken against a reading 5 to 20 minutes older than the newest, and judged per 10 minutes. */
const SPEED_OLDER_MIN_MS = 5 * MINUTE_MS;
const SPEED_OLDER_MAX_MS = 20 * MINUTE_MS;
const SPEED_PER_MS = 10 * MINUTE_MS;
/**
 * Under this many percent a forecast is not worth an interruption yet. From 50% on it came in two of ten weeks that last, from here
 * on in one of ten, and in the weeks that end early nearly as often (docs/forecast.md).
 */
export const FORECAST_FROM = 75;

/** One window as its newest reading has it. */
export interface NoticeWindow {
  usedPct: number;
  /** ISO time of its newest counted reading */
  readAt: string;
  resetsAt: string | null;
  /** what was given back of this window's limit, and when (ISO) */
  grants: readonly { at: string; points: number }[];
  /** its readings, oldest first, counted or not: what the speed is taken from (none: no speed is known) */
  readings?: readonly SegmentReading[];
}

export interface NoticeInput {
  now: string;
  timezone: string;
  /** the switches; `speedPoints`: the percent of the 5-hour limit in 10 minutes from which its use is fast */
  wants: { fiveHour: boolean; week: boolean; speed: boolean; speedPoints: number };
  fiveHour: NoticeWindow | null;
  week: NoticeWindow | null;
  /** whether the page says of the week that it may not last (`forecastOf`); asked only when the answer matters */
  weekMayNotLast: () => boolean;
  said: readonly SaidNotice[];
}

export interface Notice {
  title: string;
  body: string;
}

/**
 * Fewer points given back arm nothing. Two sources that disagree by a few points, or an idle session that prints an old
 * figure, read as such a grant again and again, and each would say the same notice anew.
 */
export const REARM_FROM_POINTS = 15;

/** An entry is kept this long after its reset: a reset that moves later inside its day is still the same window. */
const KEEP_SAID_MS = 24 * 60 * MINUTE_MS;

interface Live extends NoticeWindow {
  resetsAt: string;
}

/** The window when its reading may speak about now: not old, not from the future, its reset ahead. */
function live(window: NoticeWindow | null, now: number): Live | null {
  if (window === null || window.resetsAt === null) return null;
  const age = now - Date.parse(window.readAt);
  if (!(age >= 0 && age <= NOTICE_MAX_AGE_MS && Date.parse(window.resetsAt) > now)) return null;
  return { ...window, resetsAt: window.resetsAt };
}

/** How fast the 5-hour limit is being used, from two readings of one source. */
interface Speed {
  /** when the newest of the two was read, and its level */
  at: number;
  level: number;
  /** the points used between them, and the time */
  points: number;
  ms: number;
  /** when the limit would end at that pace */
  endsAt: number;
}

/**
 * The newest reading of a 5-hour window against the one of 5 to 20 minutes before it that is closest to 10, both after the
 * last points given back. The two are of one source: a status line and an endpoint that disagree are no speed. A status line
 * that only repeats the figure held may be an idle session's, so its time starts nothing. Null without such a pair; the
 * start of a window is no reading.
 */
function speedOf(readings: readonly SegmentReading[]): Speed | null {
  const all = fiveHourMarks(readings);
  const marks = all.slice(Math.max(0, all.map((mark) => mark.grant !== null).lastIndexOf(true)));
  const newest = marks.at(-1);
  if (newest === undefined) return null;
  const age = (mark: FiveHourMark): number => Date.parse(newest.at) - Date.parse(mark.at);
  const off = (mark: FiveHourMark): number => Math.abs(age(mark) - SPEED_PER_MS);
  let older: FiveHourMark | undefined;
  marks.forEach((mark, i) => {
    if (mark.source !== newest.source || age(mark) < SPEED_OLDER_MIN_MS || age(mark) > SPEED_OLDER_MAX_MS)
      return;
    if (mark.source === "statusline" && mark.level === marks[i - 1]?.level) return;
    if (older === undefined || off(mark) < off(older)) older = mark;
  });
  if (older === undefined || newest.level <= older.level) return null;
  const at = Date.parse(newest.at);
  const points = newest.level - older.level;
  const ms = age(older);
  return { at, level: newest.level, points, ms, endsAt: at + ((100 - newest.level) * ms) / points };
}

/** `Thu 14:00` in the zone, to the nearest minute: a reset jitters by a second around its hour. */
function clock(iso: string, timezone: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(Math.round(Date.parse(iso) / MINUTE_MS) * MINUTE_MS));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? "";
  return { day: get("weekday"), time: `${get("hour")}:${get("minute")}` };
}

/** `1 h 10 min`, `2 h`, `40 min`. */
function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 ? `${hours} h` : "", rest > 0 ? `${rest} min` : ""]
    .filter((part) => part !== "")
    .join(" ");
}

/**
 * The notices due at `now`, and what to remember. Each kind is given at most once per window. A window is told apart by its
 * reset as the store does it (`sameReset`; the week also by its local day, so a reset hour that moves inside a day starts no new
 * one). A week that got `REARM_FROM_POINTS` or more back after the reading its notice came from may be spoken of again. When the level of the week is due, its
 * forecast is not said too, then or later. The same holds for the 5 hours: after the notice at 80% the one of the speed is not
 * said, while the one of the speed leaves the notice at 80% to come.
 */
export function dueNotices(input: NoticeInput): { notices: Notice[]; said: SaidNotice[] } {
  const { timezone, wants } = input;
  const now = Date.parse(input.now);
  const notices: Notice[] = [];
  let said = input.said.filter((entry) => Date.parse(entry.resetsAt) > now - KEEP_SAID_MS);

  const isWeek = (kind: NoticeKind): boolean => kind === "week-level" || kind === "week-forecast";
  const isAbout = (entry: SaidNotice, kind: NoticeKind, window: Live): boolean =>
    entry.kind === kind &&
    (sameReset(entry.resetsAt, window.resetsAt) ||
      (isWeek(kind) && localDay(entry.resetsAt, timezone) === localDay(window.resetsAt, timezone)));
  const wasSaid = (kind: NoticeKind, window: Live): boolean =>
    said.some(
      (entry) =>
        isAbout(entry, kind, window) &&
        // five hours are too short for a second one, and their figures the most often stale
        (!isWeek(kind) ||
          !window.grants.some(
            ({ at, points }) => points >= REARM_FROM_POINTS && Date.parse(at) > Date.parse(entry.readAt),
          )),
    );
  const remember = (kind: NoticeKind, window: Live): void => {
    said = said.filter((entry) => !isAbout(entry, kind, window));
    said.push({ kind, resetsAt: window.resetsAt, readAt: window.readAt });
  };
  const used = (window: Live): string => `${Math.round(window.usedPct)}% used`;

  const fiveHour = wants.fiveHour ? live(input.fiveHour, now) : null;
  if (fiveHour !== null && fiveHour.usedPct >= FIVE_HOUR_AT && !wasSaid("five-hour", fiveHour)) {
    const { time } = clock(fiveHour.resetsAt, timezone);
    notices.push({
      title: `5-hour limit: ${used(fiveHour)}`,
      body: `It resets at ${time}, in ${span(Date.parse(fiveHour.resetsAt) - now)}.`,
    });
    remember("five-hour", fiveHour);
  }

  const speed = wants.speed ? speedOf(input.fiveHour?.readings ?? []) : null;
  if (
    speed !== null &&
    input.fiveHour !== null &&
    (speed.points * SPEED_PER_MS) / speed.ms >= wants.speedPoints
  ) {
    // the newest reading of the speed may be older than the window's own: it has to be recent by itself
    const readAt = new Date(speed.at).toISOString();
    const burning = live({ ...input.fiveHour, usedPct: speed.level, readAt }, now);
    if (
      burning !== null &&
      burning.usedPct < FIVE_HOUR_AT &&
      speed.endsAt < Date.parse(burning.resetsAt) &&
      !wasSaid("five-hour", burning) &&
      !wasSaid("five-hour-speed", burning)
    ) {
      // the fastest burn may be over by now
      const endsAt = Math.max(speed.endsAt, now);
      const { time } = clock(new Date(endsAt).toISOString(), timezone);
      notices.push({
        title: `5-hour limit: +${Math.round(speed.points)}% in ${span(speed.ms)}`,
        body: `${used(burning)}. At this pace it ends at ${time}, ${span(Date.parse(burning.resetsAt) - endsAt)} before the reset.`,
      });
      remember("five-hour-speed", burning);
    }
  }

  const week = wants.week ? live(input.week, now) : null;
  if (week !== null) {
    const reset = clock(week.resetsAt, timezone);
    if (week.usedPct >= WEEK_AT) {
      if (!wasSaid("week-level", week)) {
        notices.push({ title: `Weekly limit: ${used(week)}`, body: `It resets ${reset.day} ${reset.time}.` });
        remember("week-level", week);
        remember("week-forecast", week);
      }
    } else if (week.usedPct >= FORECAST_FROM && !wasSaid("week-forecast", week)) {
      // no day and no hour: when this is first said the time is at its least certain
      if (input.weekMayNotLast()) {
        notices.push({
          title: "The weekly limit may not last",
          body: `${used(week)}. At this pace it is used up before the reset, ${reset.day} ${reset.time}.`,
        });
        remember("week-forecast", week);
      }
    }
  }
  return { notices, said };
}

/** A display name on one line; a control character in it would break the notification. */
export const oneLine = (name: string): string => name.replace(/[\s\p{Cc}]+/gu, " ").trim();

/** A session by the display name of its project; one the history does not know has none. */
const sessionName = (project: string | null): string => oneLine(project ?? "") || "A session";

/**
 * The app a session runs in; `exact`: a click reaches its window. Null: it runs in no app. Undefined: nothing tells which
 * process the session is, so nothing is said of the place.
 */
export type Place = { name: string; exact: boolean } | null | undefined;

function placeWords(place: Place): string | null {
  if (place === undefined) return null;
  if (place === null) return "It runs in the background.";
  return place.exact ? `In ${place.name}.` : `In one of your ${place.name} windows.`;
}

const sentences = (...words: (string | null)[]): string => words.filter((word) => word !== null).join(" ");

/**
 * The notice that the turn of a session ended. `tookMs`: since its person's prompt, null when that is not known; under a
 * minute it is left out. `command`: a background command still runs.
 */
export function doneNotice(session: {
  project: string | null;
  tookMs: number | null;
  command: boolean;
  place: Place;
}): Notice {
  const { project, tookMs, command, place } = session;
  return {
    title: `${sessionName(project)} is done`,
    body: sentences(
      tookMs === null || tookMs < MINUTE_MS ? null : `It took ${span(tookMs)}.`,
      command ? "A background command still runs." : null,
      placeWords(place),
    ),
  };
}

/** What Claude Code calls the errors that a sign-in answers. */
const SIGN_IN = new Set(["authentication_failed", "oauth_org_not_allowed", "cloud_credential_error"]);

/** The notice that a turn ended on an error of the API; of the error only one of three sentences of Meter's own. */
export function stoppedNotice(session: {
  project: string | null;
  error: string | null;
  place: Place;
}): Notice {
  const { project, error, place } = session;
  const why =
    error === "rate_limit"
      ? "Claude's usage limit is reached."
      : SIGN_IN.has(error ?? "")
        ? "Claude Code needs you to sign in."
        : "The API gave an error.";
  return { title: `${sessionName(project)} stopped`, body: sentences(why, placeWords(place)) };
}

/** The notice that a session waits for its person. */
export function asksNotice({ project, place }: { project: string | null; place: Place }): Notice {
  return {
    title: `${sessionName(project)} waits for you`,
    body: sentences("For your permission or an answer.", placeWords(place)),
  };
}

/**
 * The notice about a session that has waited for long: its project, for how long, what for and since when. A background
 * command may be a server somebody left on, so of one it is never said that the session waits. Of a sub-agent's call nothing
 * tells whether it runs or asks for a permission.
 */
export function waitNotice(
  { project, kind, inSubAgent, openedAt, since, until }: Wait & { project: string | null },
  { now, timezone }: { now: string; timezone: string },
): Notice {
  // rounded down, as the menu and `meter waiting` print it
  const at = (iso: string): string =>
    clock(new Date(Math.floor(Date.parse(iso) / MINUTE_MS) * MINUTE_MS).toISOString(), timezone).time;
  const name = sessionName(project);
  const long = span(Date.parse(now) - Date.parse(since));
  if (kind === "background_command") {
    return {
      title: `${name}: a background command has been running for ${span(Date.parse(now) - Date.parse(openedAt))}`,
      body: `${inSubAgent ? "In a sub-agent. " : ""}Nothing else has happened in the session since ${at(since)}.`,
    };
  }
  const title = `${name} has been waiting for ${long}`;
  if (kind === "wakeup") return { title, body: `It goes on by itself at ${at(until as string)}.` };
  const permission = inSubAgent ? ", or for your permission," : "";
  return { title, body: `For a ${kind} that has not come back${permission} since ${at(since)}.` };
}

/** The newest window of a limit that has ended, and how far it was used (`limits-back.ts`). */
export interface EndedWindow {
  resetsAt: string;
  usedPct: number;
  readAt: string;
}

/** From this level on the end of a window is news. */
export const BACK_FROM = 95;
/** A Mac that slept through more than this after the reset says nothing of it. */
const BACK_WITHIN_MS = 30 * MINUTE_MS;

/** The used-up limits that are back, each window once, and what to remember. */
export function dueBack(input: {
  now: string;
  fiveHour: EndedWindow | null;
  week: EndedWindow | null;
  said: readonly SaidNotice[];
}): { notices: Notice[]; said: SaidNotice[] } {
  const now = Date.parse(input.now);
  const notices: Notice[] = [];
  const said = input.said.filter((entry) => Date.parse(entry.resetsAt) > now - KEEP_SAID_MS);
  for (const [kind, name, window, key] of [
    ["five-hour-back", "5-hour", input.fiveHour, "five_hour"],
    ["week-back", "weekly", input.week, "seven_day"],
  ] as const) {
    if (window === null || window.usedPct < BACK_FROM) continue;
    const since = now - Date.parse(window.resetsAt);
    if (!(since >= 0 && since <= BACK_WITHIN_MS)) continue;
    if (said.some((entry) => entry.kind === kind && sameWindow(key, entry.resetsAt, window.resetsAt)))
      continue;
    notices.push({
      title: `The ${name} limit is back`,
      body: `It was used up to ${Math.round(window.usedPct)}%.`,
    });
    said.push({ kind, resetsAt: window.resetsAt, readAt: window.readAt });
  }
  return { notices, said };
}

/** `180k`, `1.2M`. */
const tokenWords = (tokens: number): string =>
  tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`;

/** So many sessions are named in one notice; the rest are three dots. */
const NAMED = 4;

/** The one notice about the caches that are about to expire, the first to expire first; `due` is never empty. */
export function cacheNotice(
  due: readonly { project: string | null; expiresAt: string; tokens: number; usd: number | null }[],
  timezone: string,
): Notice {
  const sorted = [...due].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  const name = (project: string | null): string => oneLine(project ?? "") || "A session";
  // rounded down: never later than the cache lasts
  const at = (iso: string): string =>
    clock(new Date(Math.floor(Date.parse(iso) / MINUTE_MS) * MINUTE_MS).toISOString(), timezone).time;
  const [first] = sorted as [(typeof sorted)[number]];
  if (sorted.length === 1) {
    const sum = first.usd === null ? "" : `, about $${first.usd.toFixed(2)} at API prices`;
    return {
      title: `The cache of ${name(first.project)} expires soon`,
      body: `At ${at(first.expiresAt)}. After that its ${tokenWords(first.tokens)} tokens are written anew${sum}.`,
    };
  }
  const named = sorted.slice(0, NAMED).map((one) => `${name(one.project)} at ${at(one.expiresAt)}`);
  return {
    title: `The cache of ${sorted.length} sessions expires soon`,
    body: `${named.join(", ")}${sorted.length > NAMED ? ", …" : "."}`,
  };
}
