import { getMeta, type Store, setMeta } from "./index.js";

// What the notices remember between runs, those before a limit runs out and those about a session that waits: one `meta` row
// each, so an older store needs no new table and the memory goes with the history. SQL stays in src/store/.

export const NOTICE_KINDS = [
  "five-hour",
  "five-hour-speed",
  "week-forecast",
  "week-level",
  "five-hour-back",
  "week-back",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** One notice that was given: its kind, the window it was about (its reset) and the time of the reading it came from. */
export interface SaidNotice {
  kind: NoticeKind;
  resetsAt: string;
  readAt: string;
}

const SAID_KEY = "limits_notified";

const isTime = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

/** A row that holds a list; an unreadable one reads as none (the worst of it is one notice given twice). */
function readList(store: Pick<Store, "db">, key: string): (Record<string, unknown> | null)[] {
  try {
    const rows: unknown = JSON.parse(getMeta(store, key) ?? "[]");
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** The notices given so far. */
export function readSaidNotices(store: Pick<Store, "db">): SaidNotice[] {
  return readList(store, SAID_KEY).flatMap((row): SaidNotice[] => {
    const kind = NOTICE_KINDS.find((name) => name === row?.kind);
    return kind !== undefined && row !== null && isTime(row.resetsAt) && isTime(row.readAt)
      ? [{ kind, resetsAt: row.resetsAt, readAt: row.readAt }]
      : [];
  });
}

export function writeSaidNotices(store: Store, said: readonly SaidNotice[]): void {
  setMeta(store, SAID_KEY, JSON.stringify(said));
}

/** One wait of a session that a notice was given for: ids alone, and the time of that notice. */
export interface SaidWait {
  key: string;
  at: string;
}

const SAID_WAITS_KEY = "waits_notified";

export function readSaidWaits(store: Pick<Store, "db">): SaidWait[] {
  return readList(store, SAID_WAITS_KEY).flatMap((row): SaidWait[] =>
    typeof row?.key === "string" && isTime(row.at) ? [{ key: row.key, at: row.at }] : [],
  );
}

export function writeSaidWaits(store: Store, said: readonly SaidWait[]): void {
  setMeta(store, SAID_WAITS_KEY, JSON.stringify(said));
}

const SAID_CACHE_KEY = "cache_notified";

/** The sessions told of an expiring cache: `key` is a session id. */
export function readSaidCache(store: Pick<Store, "db">): SaidWait[] {
  return readList(store, SAID_CACHE_KEY).flatMap((row): SaidWait[] =>
    typeof row?.key === "string" && isTime(row.at) ? [{ key: row.key, at: row.at }] : [],
  );
}

export function writeSaidCache(store: Store, said: readonly SaidWait[]): void {
  setMeta(store, SAID_CACHE_KEY, JSON.stringify(said));
}

/** One notice the hooks gave about a session: what it was about, when, and whether it said that a command still ran. */
interface SaidSession {
  key: string;
  at: string;
  command: boolean;
}

const SAID_SESSIONS_KEY = "session_notified";
const MAX_SAID_SESSIONS = 200;

function readSaidSessions(store: Pick<Store, "db">): SaidSession[] {
  return readList(store, SAID_SESSIONS_KEY).flatMap((row): SaidSession[] =>
    typeof row?.key === "string" && isTime(row.at)
      ? [{ key: row.key, at: row.at, command: row.command === true }]
      : [],
  );
}

export interface SessionClaim {
  /** what is said; null: nothing tells it apart from the next, so it is said and not remembered */
  key: string | null;
  /** it says that a background command still runs: the same thing is said once more when none runs */
  command: boolean;
  /** what the session has open, which counts as said for the notice about waiting too */
  waitKeys: readonly string[];
  now: string;
}

/**
 * Whether the thing is still to be said; when it is, it is remembered at once. In one transaction: of two hooks at the same
 * moment one gets true.
 */
export function claimSessionNotice(store: Store, { key, command, waitKeys, now }: SessionClaim): boolean {
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const said = readSaidSessions(store);
    const before = said.find((one) => one.key === key);
    const due = before === undefined || (before.command && !command);
    if (due) {
      if (key !== null) {
        const kept = [...said.filter((one) => one.key !== key), { key, at: now, command }];
        setMeta(store, SAID_SESSIONS_KEY, JSON.stringify(kept.slice(-MAX_SAID_SESSIONS)));
      }
      if (waitKeys.length > 0) {
        const others = readSaidWaits(store).filter((one) => !waitKeys.includes(one.key));
        writeSaidWaits(store, [...others, ...waitKeys.map((waitKey) => ({ key: waitKey, at: now }))]);
      }
    }
    store.db.exec("COMMIT");
    return due;
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

/** Where a click on a notification goes back to: an app, and the folder or the terminal's own address in it. */
export interface ClickTarget {
  bundleId: string;
  folder?: string;
  url?: string;
}

/** A target under the key its notification carries, and when it was kept. */
interface KeptClick extends ClickTarget {
  key: string;
  at: string;
}

const CLICKS_KEY = "click_targets";
const MAX_CLICKS = 100;
const KEEP_CLICK_MS = 14 * 24 * 60 * 60 * 1000;

/** The targets kept that are not older than 14 days at `now`. */
function keptClicks(store: Pick<Store, "db">, now: string): KeptClick[] {
  return readList(store, CLICKS_KEY).flatMap((row): KeptClick[] => {
    if (typeof row?.key !== "string" || typeof row.bundleId !== "string" || !isTime(row.at)) return [];
    if (Date.parse(now) - Date.parse(row.at) > KEEP_CLICK_MS) return [];
    const { key, at, bundleId, folder, url } = row;
    return [
      {
        key,
        at,
        bundleId,
        ...(typeof folder === "string" ? { folder } : {}),
        ...(typeof url === "string" ? { url } : {}),
      },
    ];
  });
}

export function readClickTarget(store: Pick<Store, "db">, key: string, now: string): ClickTarget | null {
  const found = keptClicks(store, now).find((one) => one.key === key);
  if (found === undefined) return null;
  const { key: _key, at: _at, ...target } = found;
  return target;
}

/** Keeps `target` under `key`, the newest 100. In one transaction: two runs that keep at the same moment lose neither. */
export function keepClickTarget(store: Store, key: string, target: ClickTarget, at: string): void {
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const kept = [...keptClicks(store, at), { key, at, ...target }];
    setMeta(store, CLICKS_KEY, JSON.stringify(kept.slice(-MAX_CLICKS)));
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

/** What stopped the notices: `show`, the last one could not be shown; `look`, it could not be told which sessions wait. */
export const NOTICE_TROUBLES = ["show", "look"] as const;
export type NoticeTrouble = (typeof NOTICE_TROUBLES)[number];

/** `reason` is a sentence of Meter's own, never the words of another program: those can repeat the notice with its project. */
export interface NoticeProblem {
  kind: NoticeTrouble;
  reason: string;
  since: string;
}

const PROBLEMS_KEY = "notices_stopped";

export function readNoticeProblems(store: Pick<Store, "db">): NoticeProblem[] {
  return readList(store, PROBLEMS_KEY).flatMap((row): NoticeProblem[] => {
    const kind = NOTICE_TROUBLES.find((name) => name === row?.kind);
    return kind !== undefined && typeof row?.reason === "string" && isTime(row.since)
      ? [{ kind, reason: row.reason, since: row.since }]
      : [];
  });
}

export function writeNoticeProblems(store: Store, problems: readonly NoticeProblem[]): void {
  setMeta(store, PROBLEMS_KEY, JSON.stringify(problems));
}
