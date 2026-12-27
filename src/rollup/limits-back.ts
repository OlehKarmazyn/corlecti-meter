// The newest window of each limit that has ended, for the notice that a used-up limit is back. It reads the store; whether
// to say something of it is `dueBack` (`notices.ts`).

import { fiveHourMarks, readLimitWeeks } from "../store/limits.js";
import type { Reader } from "../store/sources.js";
import type { EndedWindow } from "./notices.js";
import { fiveHourWindows } from "./window.js";

/** Null: no window that has ended has a reading. */
export function endedFiveHours(reader: Reader, now: string): EndedWindow | null {
  const window = fiveHourWindows(reader).find(({ resetsAt }) => resetsAt <= now);
  const last = window === undefined ? undefined : fiveHourMarks(window.readings).at(-1);
  if (window === undefined || last === undefined) return null;
  return { resetsAt: window.resetsAt, usedPct: last.level, readAt: last.at };
}

/**
 * The same for the week. A week whose reset was moved away while it went on did not end: another week was named between its
 * own last naming and the time it was to reset.
 */
export function endedWeek(reader: Reader, now: string): EndedWindow | null {
  const weeks = readLimitWeeks(reader);
  const week = weeks.filter(({ resetsAt }) => resetsAt <= now).at(-1);
  const named = week?.named;
  if (week === undefined || named === undefined) return null;
  const moved = weeks.some(
    (other) =>
      other !== week &&
      other.points?.some((point) => point.idle !== true && point.at > named.at && point.at < week.resetsAt),
  );
  if (moved) return null;
  return { resetsAt: week.resetsAt, usedPct: week.levelPct ?? week.peakPct, readAt: named.at };
}
