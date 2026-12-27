// `corlecti-meter/session@1`: what one session did with its time and money, with everything it started from a program, as
// `meter session --json` prints it. It stays on this Mac: no publisher reads it. Times are ISO UTC, `_ms` whole milliseconds,
// `_usd` API-equivalent to the cent, points to 0.1. Parts add up to their total. Evolution is additive; a reader ignores fields it
// does not know.

export const SESSION_SCHEMA = "corlecti-meter/session@1";

/** What names a session: the fields of `window@1`. */
export interface SessionName {
  session_id: string;
  /** display name, never a path */
  project: string;
  /** the label of the computer its logs came from; null: this one */
  host: string | null;
  started_at: string | null;
  started_by: { session_id: string; via: string } | null;
  /** only with `--titles` */
  title?: string | null;
}

/** Writing into the prompt cache, and writing again after it ran out in a pause. Tokens, and money. */
export interface SessionCache {
  write_5m: number;
  write_1h: number;
  /** the requests that found the cache run out */
  rewrites: number;
  /** tokens written again, by the cache that ran out */
  rewritten_5m: number;
  rewritten_1h: number;
  /** what writing them again cost. It is not what was lost: with a warm cache they would have been read, at the read price */
  rewritten_usd: number | null;
  /** what cooling down cost: the same tokens at the write price less the read price */
  rewarm_extra_usd: number | null;
}

export interface SessionPart {
  /** null when nothing of it has a price */
  cost_usd: number | null;
  /** its part of the 5-hour limits, an estimate; null when none of its work was measured */
  points: number | null;
  requests: number;
  cache: SessionCache;
}

/** One 5-hour window of the plan limit that has a reading and work of the session. */
export interface SessionWindow {
  starts_at: string;
  resets_at: string;
  /** as `meter window --json` says of the same sessions */
  points: number | null;
  share_pct: number | null;
  cost_usd: number | null;
}

export interface SessionStep {
  from: string;
  cost_usd: number | null;
  points: number | null;
  main_usd: number | null;
  subagents_usd: number | null;
  runs_usd: number | null;
}

export interface SessionHeaviest extends SessionStep {
  to: string;
  requests: number;
  /** threads (the main thread, sub-agents, runs) at work at one moment, at most; null without transcripts */
  agents_at_once: number | null;
  /** the one with the most cost */
  model: string;
  cache: SessionCache;
}

/**
 * Every moment from the first to the last activity is in exactly one of the six, the first that fits, so they add up to
 * `span_ms`. `only_calls_ms` and `asked_untold` stand beside the sum.
 */
export interface SessionTime {
  span_ms: number;
  /** the main thread works: a call is open, or it waits for the model */
  main_ms: number;
  /** else a sub-agent does */
  subagents_ms: number;
  /** else a session it started does */
  runs_ms: number;
  /** else a person is asked, and the log says so */
  asked_ms: number;
  /** else a background command, a monitor or a wake-up is waited for */
  asleep_ms: number;
  /** nothing of these: the person, or nobody. The log does not say */
  between_ms: number;
  /** at least one call runs, no thread waits for the model, and no person is asked */
  only_calls_ms: number;
  /** calls a person allowed without the log saying when: this time may hold the wait for the answer */
  asked_untold: { calls: number; ms: number };
}

/** From the store, so it stays when the transcript is gone. Of the session asked for alone. */
export interface SessionTurns {
  count: number;
  /** Claude Code's own figure, of the turns that have one */
  worked_ms: number;
  /** the turns without a figure of their own, and their time on the clock */
  without_figure: number;
  without_figure_ms: number;
  /** moments a person answered a question, a plan or a permission */
  answers: number;
  /** the waits for them, without permissions that were given: how long those took, the store cannot tell */
  answered_ms: number;
}

export interface SessionTool {
  tool: string;
  count: number;
  failed: number;
  refused: number;
  repeated: number;
  /** the time at least one of them ran */
  busy_ms: number;
}

export interface SessionCalls {
  count: number;
  failed: number;
  refused: number;
  stopped: number;
  no_result: number;
  /** same tool and input as an earlier call of the same agent */
  repeated: number;
  repeated_after_failure: number;
  /** ran for a minute or more */
  over_minute: number;
  by_tool: SessionTool[];
}

export interface SessionCall {
  session_id: string;
  /** null: the main thread */
  agent_id: string | null;
  tool: string;
  started_at: string;
  /** how long it ran; 0: it never did (a question, a plan, a refusal); null: its end is not in the log */
  ms: number | null;
  /** how long it was open before it ran: behind another Bash call, or for an answer; 0 when not known */
  queued_ms: number;
  /** `told`: a person was asked, and that is not in `ms`. `untold`: one was, and `ms` may hold it. null: nobody was */
  asked: "told" | "untold" | null;
  outcome: "ok" | "failed" | "refused" | "stopped" | "no_result";
  /** Bash: it ran more than 30 s longer than its own timeout (10 minutes when it names none); the Mac may have been asleep */
  over_own_limit: boolean;
}

export interface SessionSleep {
  from: string;
  to: string;
  ms: number;
  on: ("command" | "monitor" | "wakeup")[];
}

export interface SessionErrors {
  /** the API errors Claude Code gave up on, plan limits included */
  count: number;
  /** those of them that were a plan limit */
  limit_hits: number;
  by: { error: string | null; status: number | null; count: number }[];
  /** the time of retried requests, added up over all agents: it can be longer than the clock; null: not known */
  retry_ms: number | null;
  /** turns of the session asked for that hold an error and no request */
  only_errors: { turns: number; ms: number };
}

export interface SessionAgent extends SessionPart {
  agent_id: string;
  session_id: string;
  type: string | null;
  /** of its first and its last request */
  started_at: string;
  last_at: string;
  active_ms: number | null;
  /** the one with the most cost */
  model: string;
  calls: number | null;
  failed: number | null;
}

/** A session that the one asked for started from a program, at any level. */
export interface SessionRun extends SessionName {
  first_at: string;
  last_at: string;
  active_ms: number | null;
  cost_usd: number | null;
  points: number | null;
  requests: number;
  sub_agents: number;
}

export interface SessionListedCall extends SessionCall {
  repeated: boolean;
}

/** Calls one after another with no moment of a person between. */
export interface SessionStreak {
  from: string;
  to: string;
  ms: number;
  calls: number;
  failed: number;
  repeated: number;
}

/** Null in it: the transcript that would tell is gone, or on another computer. */
export interface SessionObject {
  schema: typeof SESSION_SCHEMA;
  generated_at: string;
  timezone: string;
  logs_read_at: string | null;
  /** `first_at` and `last_at`: of the requests of all of it; null: there are none */
  session: SessionName & { first_at: string | null; last_at: string | null };
  /** how many of `use.sessions` have a transcript here */
  transcripts: { read: number; missing: number };
  use: {
    cost_usd: number | null;
    /** of all windows together: 100 is one whole window, so it can be more */
    points: number | null;
    requests: number;
    /** itself and the sessions below it that have a request */
    sessions: number;
    sub_agents: number;
    unpriced_tokens: number;
    compactions: number;
  };
  /** oldest first */
  windows: SessionWindow[];
  /** the cost in no window with a reading */
  cost_outside_windows_usd: number | null;
  parts: { main: SessionPart; subagents: SessionPart; runs: SessionPart };
  /** the most cost first */
  models: { model: string; cost_usd: number | null; requests: number }[];
  step_minutes: number;
  /** a step without a request is left out */
  steps: SessionStep[];
  /** null: no cost */
  heaviest: SessionHeaviest | null;
  time: SessionTime | null;
  turns: SessionTurns;
  calls: SessionCalls | null;
  /** the 10 longest calls of a minute or more */
  waits: SessionCall[] | null;
  /** the 10 longest */
  sleeps: SessionSleep[] | null;
  /** background commands and monitors whose end is not in the log: they are never in `asleep_ms`, so sleep on them is in `between_ms` */
  background_without_end: number | null;
  errors: SessionErrors;
  /** every sub-agent, those of the runs too, the most cost first */
  agents: SessionAgent[];
  runs: SessionRun[];
  /** only with `--calls`: all of them by start, and the 5 longest runs of calls */
  call_list?: SessionListedCall[] | null;
  streaks?: SessionStreak[] | null;
}
