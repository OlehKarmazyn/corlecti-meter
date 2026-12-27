import { localTime } from "./date-text.js";

// "Where the 5-hour limit went": the wording that `meter window` and the page share. The figures are the ones of the command;
// here they are only said.

/** `100% used by 09:53`, or the figure of the newest reading while 100% was not reached. */
export function win5Used(
  w: { used: number; readAt: string; fullAt: string | null },
  clock: (iso: string) => string,
): string {
  return w.fullAt === null ? `${w.used}% used by ${clock(w.readAt)}` : `100% used by ${clock(w.fullAt)}`;
}

/** A session's part of the limit is an estimate, so it always says `≈`. */
export function win5Share(points: number | null): string {
  return points === null ? "n/a" : `≈${points.toFixed(1)}%`;
}

/** When the logs were last read, as the clock says it; with its day when that is not the day of the newest reading. */
export function win5LogsRead(w: { logsReadAt: string | null; readAt: string }, tz: string): string {
  if (w.logsReadAt === null) return "";
  const at = localTime(w.logsReadAt, tz);
  return at.slice(0, 10) === localTime(w.readAt, tz).slice(0, 10) ? at.slice(11) : at;
}

/** What the notes are made of; money in dollars. */
export interface Win5Facts {
  used: number;
  givenBack: number;
  unseen: number;
  notRead: number;
  notReadFrom: string | null;
  /** when the logs were last read, in words, and the command that reads them and shows this again */
  logsRead: string;
  readCommand: string;
  readAt: string;
  fullAt: string | null;
  withoutPointsUsd: number;
  unpricedTokens: number;
  /** whether anything in the window has a price */
  priced: boolean;
  /** whether a session on show has runs of its own */
  runs: boolean;
  /** whether a session on show has a part of the limit */
  shares: boolean;
  /** whether a row beside the notes already has the figure of `unseen` */
  unseenRow: boolean;
}

/** What has to be known beside the figures, a line each: `top` belongs to the window as a whole, `below` to its sessions. */
export function win5Notes(
  w: Win5Facts,
  clock: (iso: string) => string,
  money: (usd: number) => string,
): { top: string[]; below: string[] } {
  const below: string[] = [];
  if (w.runs) below.push("runs: what the session started from a program (claude -p), counted with it.");
  if (w.unseen > 0) {
    below.push(
      w.unseenRow
        ? "Meter does not see claude.ai or a computer it does not read."
        : `${w.unseen}% was used while Meter saw no work: on claude.ai or on a computer Meter does not read.`,
    );
  }
  if (w.withoutPointsUsd > 0) {
    const said = money(w.withoutPointsUsd);
    below.push(
      w.notReadFrom !== null
        ? `${said} of the work has no percent yet: it was done shortly before the logs were last read, or at 100%.`
        : w.fullAt !== null
          ? `${said} of the work was done at 100% (from ${clock(w.fullAt)}): it moved no percent.`
          : w.givenBack > 0
            ? `${said} of the work was done at 100% or after the newest reading (${clock(w.readAt)}): it has no percent.`
            : `${said} of the work came after the newest reading (${clock(w.readAt)}): it has no percent yet.`,
    );
  }
  if (w.unpricedTokens > 0) {
    const tokens = `${w.unpricedTokens} tokens`;
    below.push(
      !w.priced
        ? `${tokens}, all of models without a price: no session has a cost or a percent.`
        : w.shares && w.used > w.unseen + w.notRead
          ? `${tokens} are of a model without a price. What they used is in the percents of the other sessions, so those are too high.`
          : `${tokens} are of a model without a price. What they used is in no session's percent.`,
    );
  }
  if (w.shares) {
    below.push(
      "The percents of sessions are an estimate, shared out by cost. claude.ai and computers Meter does not read use the same limit, so a session's part may be smaller.",
    );
  }
  return {
    top: [
      ...(w.givenBack > 0
        ? [`Anthropic gave ${w.givenBack} points back inside it: ${w.used} points were used in all.`]
        : []),
      ...(w.notRead > 0
        ? [
            `${w.notRead}% was used since the logs were last read at ${w.logsRead}: run "${w.readCommand}" to see by what.`,
          ]
        : []),
    ],
    below,
  };
}
