// The period contract `corlecti-meter/period@1`. The JSON schema next to this file is the SSOT for
// agents; these types are the same shape for the code. Evolution is additive: a new field is optional for readers.

export const PERIOD_SCHEMA = "corlecti-meter/period@1";

/** The block body: 64 KB. A block over this is refused alone; a period object over it is flagged by the rollup. */
export const MAX_BLOCK_BYTES = 65_536;

export type UsageKind = "day" | "month" | "today" | "last7" | "last30";
export type PeriodKind = UsageKind | "activity";

/** How the cost of a total was obtained; `mixed` when its rows differ. */
export type CostBasisLabel = "cc_allocated" | "logged_calibrated" | "logged" | "mixed";

export interface Tokens {
  /** uncached input only */
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface PeriodSource {
  host: string;
  tool: string;
  coverage: "full";
}

export interface PeriodTotals {
  /** API-equivalent dollars, rounded to cents; null only when nothing in the period could be priced */
  cost_usd: number | null;
  cost_logged_usd: number | null;
  cost_basis: CostBasisLabel;
  requests: number;
  prompts: number;
  tokens: Tokens;
  /** tokens of models without a price; their cost is never guessed */
  unpriced_tokens: number;
  /** distinct counts, NOT additive across rows or days (see `non_additive`) */
  sessions: number;
  projects: number;
}

export interface PeriodRow {
  host: string;
  tool: string;
  /** a display name, never a path; `other` on the remainder row of a day */
  project: string;
  model: string;
  requests: number;
  /** null when the row's model has no price and no cost-state share was allocated to it */
  cost_usd: number | null;
  cost_logged_usd: number | null;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  unpriced_tokens: number;
  /** how this row's cost was obtained; present only on the unfolded day rows of the data tables (`tableDays`) */
  cost_basis?: CostBasisLabel;
}

export interface PeriodDay {
  date: string;
  /** null when all of the day's usage is unpriced (same rule as the totals); a day mixing both keeps the priced number */
  cost_usd: number | null;
  cost_logged_usd: number | null;
  requests: number;
  prompts: number;
  /** requests per local clock hour; a DST repeat is folded into one hour. Absent only when `omitted` names `days[].by_hour` */
  by_hour: number[];
  /** top 10 by cost, plus one `other` row so that the rows sum to the day */
  rows: PeriodRow[];
}

export interface Calibration {
  /** Claude Code cost-state over logged cost, 30 days ending at the period's end; null when unknown */
  factor: number | null;
  window: { from: string; to: string };
  by_model: Record<string, number>;
}

export interface RateLimits {
  hits: number;
  /** ISO time of the latest reset announced by a 429 in the period, or null */
  last_reset_at: string | null;
}

export interface Trend {
  /** the previous period of equal length (`period` string of that window) */
  previous_period: string;
  /** null when all usage of the previous period is unpriced */
  cost_usd: number | null;
  requests: number;
  /** (cost - previous cost) / previous cost x 100, one decimal; null when the previous cost is 0 or either cost is unknown */
  cost_change_pct: number | null;
}

/**
 * The settings a publisher wrote the record under. Two records with an equal stamp were cut the same way (same zone,
 * host label, allowlist and aliases), so their days and rows line up; a record without it was written by an older build or
 * edited by hand. `projects` is the first 12 hex characters of a SHA-256 over the allowlist and aliases, sorted (and `byHour:
 * false` when the target publishes without by_hour).
 */
export interface PeriodSettings {
  tz: string;
  host: string;
  projects: string;
}

export interface PeriodObject {
  schema: typeof PERIOD_SCHEMA;
  /** YYYY-MM-DD, YYYY-MM, or the start date of a rolling window */
  period: string;
  kind: UsageKind;
  tz: string;
  sources: PeriodSource[];
  totals: PeriodTotals;
  rows: PeriodRow[];
  days: PeriodDay[];
  non_additive: string[];
  pricing_version: string;
  calibration: Calibration;
  rate_limits: RateLimits;
  trend: Trend;
  generated_at: string;
  /** present only when there is something to say (size over 64 KB, merged display names, unpriced models) */
  warnings?: string[];
  /**
   * Set by a publisher that left parts out; each path is independent of the other. `days[].rows` = the per-day rows were
   * removed to fit a block; `days[].by_hour` = the hour counts were left out because the target publishes without them
   * (`byHour: false`). Absent when nothing was left out; `days[].rows` is required exactly when this does not name it,
   * and so is `days[].by_hour`.
   */
  omitted?: string[];
  /** Set on every record the meter publishes */
  settings?: PeriodSettings;
}

export interface ActivityDay {
  date: string;
  prompts: number;
  requests: number;
}

export interface ActivityObject {
  schema: typeof PERIOD_SCHEMA;
  /** YYYY-MM of the first month with a prompt */
  period: string;
  kind: "activity";
  tz: string;
  days: ActivityDay[];
  generated_at: string;
  /** Set on every record the meter publishes */
  settings?: PeriodSettings;
}
