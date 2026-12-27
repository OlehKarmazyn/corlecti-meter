// Which sessions have been waiting for long, and which of them a person is still to be told about. Pure: the facts of the live
// sessions, the clock and what was said before go in. A session is named only while its process lives, something it set going
// has not ended, and it is not a person who is waited for.

import type { SaidWait } from "../store/notices.js";

const MINUTE_MS = 60_000;

/** What the menu and `meter waiting` take for long while no number is set for the notice. */
export const WAIT_AFTER_MIN = 45;

export const WAIT_KINDS = ["command", "tool", "background_command", "wakeup"] as const;
export type WaitKind = (typeof WAIT_KINDS)[number];

/** Claude Code's own words for a live session; `shell`: its turn is over and a background command still runs. */
export const SESSION_STATUSES = ["busy", "waiting", "idle", "shell"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/** Something a session set going that has not ended. */
export interface OpenWork {
  kind: WaitKind;
  /** the id of the tool call that set it going */
  callId: string;
  inSubAgent: boolean;
  /** ISO time of that call */
  openedAt: string;
  /** when a wake-up is due; null for every other kind */
  until: string | null;
}

/** What is known of one live session: ids, times and kinds, no text. */
export interface SessionFacts {
  sessionId: string;
  /** its process: the app it runs in is found from it, on this Mac only */
  pid?: number;
  status: SessionStatus;
  /** ISO time its status last changed */
  statusAt: string;
  /** ISO time of the last thing that happened in it or in an open sub-agent; null: nothing yet */
  activeAt: string | null;
  /** a question or a plan is open: it waits for the person */
  asksPerson: boolean;
  open: OpenWork[];
  /** ISO time of the last turn that a person began */
  personAt: string | null;
}

/** A look at this Mac: the live sessions, or why life cannot be told. */
export type Look =
  | {
      told: true;
      sessions: SessionFacts[];
      /** session files, or live sessions, that this version cannot read: nothing is said of them */
      notTold: number;
      /** ISO time the Mac last woke up; null: not since it started */
      wokeAt: string | null;
    }
  | {
      told: false;
      /** a sentence for a person */
      reason: string;
      /** true: Claude Code left no folder of sessions here, which is no failure */
      noFolder: boolean;
    };

/** `waits`: it cannot go on before that ends. `runs`: a background command runs and the session is silent; it may be a server. */
export type WaitCertainty = "waits" | "runs";

/** One session that has been waiting for long, and what for. */
export interface Wait {
  sessionId: string;
  pid?: number;
  kind: WaitKind;
  inSubAgent: boolean;
  openedAt: string;
  /** ISO time from which on nothing has happened in it */
  since: string;
  certainty: WaitCertainty;
  until: string | null;
  /** what a notice about it is remembered by: one key for each thing it may be named for */
  keys: string[];
  /** when a person last began a turn in it */
  personAt: string | null;
}

export interface WaitRules {
  now: string;
  /** minutes of silence from which on a wait counts */
  afterMin: number;
  /** the newest work later than `since` that each session has below it in runs of its own; asked at most once */
  workBelow: (since: string) => ReadonlyMap<string, string>;
}

/** What a session may be named for by Claude Code's own word for it: a turn goes on beside a background command of its own. */
function mayBeNamed(status: SessionStatus, { kind, inSubAgent }: OpenWork): boolean {
  if (status === "idle") return kind === "wakeup";
  if (status === "shell") return kind === "background_command" && !inSubAgent;
  if (status !== "busy") return false;
  return kind === "command" || kind === "tool" || (kind === "background_command" && inSubAgent);
}

/** A call is what holds a session back most, a wake-up the least. */
const RANK: Record<WaitKind, number> = { command: 0, tool: 0, background_command: 1, wakeup: 2 };

const later = (a: string | null, b: string | null): string | null =>
  a === null || (b !== null && b > a) ? b : a;

/**
 * The sessions that have waited for `afterMin` minutes or longer: the ones that cannot go on by themselves first, then the
 * longest. A session waits from the last thing that happened in it, the last change of its status or the last wake of the Mac,
 * whichever is the latest.
 */
export function waitsOf(
  look: Extract<Look, { told: true }>,
  { now, afterMin, workBelow }: WaitRules,
): Wait[] {
  const found: Wait[] = [];
  for (const { sessionId, pid, status, statusAt, activeAt, asksPerson, personAt, open } of look.sessions) {
    if (asksPerson) continue;
    const [first, ...rest] = open
      .filter((work) => mayBeNamed(status, work))
      .sort((a, b) => RANK[a.kind] - RANK[b.kind] || (a.openedAt < b.openedAt ? 1 : -1));
    const since = later(later(statusAt, activeAt), look.wokeAt) as string;
    if (first === undefined || Date.parse(now) - Date.parse(since) < afterMin * MINUTE_MS) continue;
    const { kind, inSubAgent, openedAt, until } = first;
    found.push({
      sessionId,
      ...(pid === undefined ? {} : { pid }),
      kind,
      inSubAgent,
      openedAt,
      since,
      certainty: kind === "background_command" ? "runs" : "waits",
      until,
      keys: [first, ...rest].map((work) => keyOf(sessionId, work)),
      personAt,
    });
  }
  if (found.length === 0) return [];
  const below = workBelow(found.map((wait) => wait.since).reduce((least, at) => (at < least ? at : least)));
  return found
    .filter(({ sessionId, since }) => (below.get(sessionId) ?? "") <= since)
    .sort(
      (a, b) =>
        Number(a.certainty === "runs") - Number(b.certainty === "runs") ||
        Date.parse(a.since) - Date.parse(b.since) ||
        (a.sessionId < b.sessionId ? -1 : 1),
    );
}

/** Whole minutes from `since` on, rounded down. */
export function waitedMin({ since }: Pick<Wait, "since">, now: string): number {
  return Math.floor((Date.parse(now) - Date.parse(since)) / MINUTE_MS);
}

const WAKEUP = "wakeup";

/** A session that wakes itself again and again waits for one thing, whatever call asked for the next time. */
const keyOf = (sessionId: string, { kind, callId }: OpenWork): string =>
  `${sessionId}:${kind === "wakeup" ? WAKEUP : callId}`;

/** What a session has open, as the notices about it remember each thing. */
export const waitKeys = (sessionId: string, open: readonly OpenWork[]): string[] =>
  open.map((work) => keyOf(sessionId, work));

const KEEP_SAID_MS = 30 * 24 * 60 * MINUTE_MS;

/**
 * The waits a person is still to be told about, and what to remember. Each thing is told once; a wait with one that was not
 * told is due, and then all of its things count as told. Wake-ups are told again only after a person began a turn.
 */
export function dueWaits<W extends Wait>(
  waits: readonly W[],
  said: readonly SaidWait[],
  now: string,
): { due: W[]; said: SaidWait[] } {
  const waiting = new Set(waits.flatMap(({ keys }) => keys));
  let kept = said.filter(
    ({ key, at }) => waiting.has(key) || Date.parse(now) - Date.parse(at) <= KEEP_SAID_MS,
  );
  const due = waits.filter(({ sessionId, keys, personAt }) =>
    keys.some((key) => {
      const entry = kept.find((one) => one.key === key);
      if (entry === undefined) return true;
      return key === `${sessionId}:${WAKEUP}` && personAt !== null && personAt > entry.at;
    }),
  );
  for (const { keys } of due) {
    kept = kept.filter(({ key }) => !keys.includes(key));
    kept.push(...keys.map((key) => ({ key, at: now })));
  }
  return { due, said: kept };
}
