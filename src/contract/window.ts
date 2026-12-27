// `corlecti-meter/window@1`: where a 5-hour window of the plan limit went, as `meter window --json` prints it. It stays on this
// Mac: no publisher reads it. Evolution is additive; a reader ignores fields it does not know.

export const WINDOW_SCHEMA = "corlecti-meter/window@1";
export const WINDOWS_SCHEMA = "corlecti-meter/windows@1";

/** What one session, or a family of them, did inside the window. */
export interface WindowUse {
  /**
   * the points of the limit its cost stands for, to 0.1: an estimate; null when nothing of it has a price, or all of that came
   * after the newest reading that the logs explain, or at 100%
   */
  points: number | null;
  /** its part of the cost that the points are shared by, 0-100 to 0.1; null as `points` is */
  share_pct: number | null;
  /** API-equivalent, to the cent; null when nothing of it has a price */
  cost_usd: number | null;
  /** the part of `cost_usd` its sub-agents took; the rest is the main thread; null when nothing of theirs has a price */
  subagent_cost_usd: number | null;
  requests: number;
  /** tokens written into the cache that lives 5 minutes, and into the one that lives an hour */
  cache_write_5m: number;
  cache_write_1h: number;
  /** tokens of a model without a price: they are in no cost here */
  unpriced_tokens: number;
  /** the first and the last minute with a request inside the window; null for a root that did nothing in it */
  first_at: string | null;
  last_at: string | null;
}

export interface WindowSession extends WindowUse {
  session_id: string;
  /** display name, never a path */
  project: string;
  /** the label of the computer its logs came from; null: this one */
  host: string | null;
  /** when the session began, in the window or before it; null when the store does not hold it */
  started_at: string | null;
  /** the session that started it, and Claude Code's word for how; null: none known */
  started_by: { session_id: string; via: string } | null;
  /** only with `--titles`: the name Claude Code gave the session, or its person did */
  title?: string | null;
}

/** A session and everything it started from a program (`claude -p`), at every level. The fields of the root, the use of all. */
export interface WindowFamily extends WindowSession {
  /** every session of it with a request in the window, the root included when it had one; the most points first */
  sessions: WindowSession[];
}

/** About ten minutes between two readings that count (the last one may be shorter). */
export interface WindowStep {
  from: string;
  to: string;
  /** points of the limit used in it */
  points: number;
  /** null when there was work and nothing of it has a price, or when the logs are not read up to it (`not_read_from`) */
  cost_usd: number | null;
  /** the family with the highest cost in it; null: no cost */
  top_session_id: string | null;
}

export interface WindowSpan {
  starts_at: string;
  resets_at: string;
  running: boolean;
  /** everything used in the window, points given back included (so it can be above 100) */
  used_points: number;
  /** points given back inside the window; 0: none */
  given_back_points: number;
  /** the part of `used_points` that was used while Meter saw no work: no session has it */
  unseen_points: number;
  /** when the logs of this Mac were last read to the end; null: never, or the config does not read them */
  logs_read_at: string | null;
  /** the part of `used_points` used after that: what used it is not known yet, so no session has it and it is not unseen */
  not_read_points: number;
  /** the newest reading that the logs explain: a step from here on has no cost yet; null: they explain every reading */
  not_read_from: string | null;
  /** the time of the newest reading that counts */
  read_at: string;
  /** the first reading at 100%; null: it was not reached, or points were given back after it */
  full_at: string | null;
}

export interface WindowObject {
  schema: typeof WINDOW_SCHEMA;
  generated_at: string;
  timezone: string;
  window: WindowSpan;
  totals: {
    /** null when there was work and nothing of it has a price */
    cost_usd: number | null;
    /** the part of the cost that moved no point that is known: work after the newest reading that the logs explain, and work at 100% */
    cost_without_points_usd: number;
    requests: number;
    sessions: number;
    unpriced_tokens: number;
  };
  steps: WindowStep[];
  families: WindowFamily[];
}

export interface WindowListObject {
  schema: typeof WINDOWS_SCHEMA;
  generated_at: string;
  timezone: string;
  /** newest first */
  windows: (WindowSpan & {
    cost_usd: number | null;
    top: { session_id: string; project: string; points: number | null; share_pct: number | null } | null;
  })[];
}
