// `corlecti-meter/waiting@1`: which sessions have been waiting for long, as `meter waiting --json` prints it. It stays on this
// Mac: no publisher reads it. Evolution is additive; a reader ignores fields it does not know. Every time is ISO in UTC.

export const WAITING_SCHEMA = "corlecti-meter/waiting@1";

/** One session that waits, and what for. */
export interface WaitingSession {
  session_id: string;
  /** display name, never a path; null: the history does not know the session */
  project: string | null;
  /** a command or a tool without a result, a command in the background, or a wake-up the session asked for */
  kind: "command" | "tool" | "background_command" | "wakeup";
  /** it is a sub-agent of the session that waits */
  in_sub_agent: boolean;
  /** when the call, the command or the wake-up was made: it can be long before `since` */
  opened_at: string;
  /** nothing has happened in the session since then */
  since: string;
  /** whole minutes from `since` on, rounded down; of `runs` it is not said that the session waits */
  waited_min: number;
  /** `waits`: it cannot go on before that ends; `runs`: a background command runs and the session is silent, it may be a server */
  certainty: "waits" | "runs";
  /** when a wake-up is due; null for every other kind */
  until: string | null;
}

export interface WaitingObject {
  schema: typeof WAITING_SCHEMA;
  generated_at: string;
  timezone: string;
  /** minutes of silence from which on a session is named */
  after_min: number;
  /** when the Mac last woke up: no wait is counted from before it; null: not since it started */
  woke_at: string | null;
  /** sessions of Claude Code that run on this Mac, waiting or not */
  live: number;
  /** session files, or running sessions, that this version cannot read: nothing is said of them */
  not_told: number;
  /** the ones that cannot go on by themselves first, then the longest; empty: nobody waits */
  sessions: WaitingSession[];
}
