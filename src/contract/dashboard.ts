// The input of the dashboard renderer, `corlecti-meter/dashboard@1`:
// the cell values of the Map data tables, by column id, money in whole cents. The local shell builds it from the store
// (`src/sinks/dashboard/local.ts`), the artifact decodes it from `query_dataset` pages. Types only: nothing here is a value.

/** A Map table's cell as the renderer sees it: integer and money as numbers (money in cents), date, datetime and text as strings. */
export type Cell = string | number | boolean | null;

/** One table row by column id; the row key is not carried. */
export type Row = Record<string, Cell>;

/** The six tables of the board, by slot name (the same names as `TableSlot` of the publisher). */
export type Slot = "usage" | "activity" | "prompts" | "hours" | "limits" | "limitsNow" | "limitCurve";

/** The type of a Map table column. */
export type ColumnType = "date" | "text" | "integer" | "number" | "boolean" | "datetime" | "money";

export interface DashboardData {
  schema: "corlecti-meter/dashboard@1";
  /** the tables' zone (local: config.timezone) */
  tz: string;
  /** YYYY-MM-DD in `tz` */
  today: string;
  /** `at` null: the store was never read, every cost renders n/a, never $0.00 */
  asOf: { source: "ingest" | "board"; at: string | null; readAt?: string | null };
  /** required */
  usage: Row[];
  activity?: Row[];
  prompts?: Row[];
  hours?: Row[];
  limits?: Row[];
  limitsNow?: Row[];
  limitCurve?: Row[];
  /** rows refused (local) or undecodable (board), per slot */
  skipped: Partial<Record<Slot, number>>;
  /** a slot that was present but unusable: why (no value quoted) */
  refused: Partial<Record<Slot, string>>;
  /**
   * Local only: the settings as `meter config get` lists them, each value as its JSON text, with the line that changes
   * it. Set by the local shell, never by the board's decoder: the artifact never has it.
   */
  settings?: DashboardSetting[];
  /** the local page only: whether the status line of Claude Code is the one Meter installed */
  statusLine?: boolean;
  /**
   * Local only: what each publish target receives, in plain words (the Settings panel's cards). Set by the local shell, never
   * by the board's decoder: the artifact never has it.
   */
  boards?: DashboardBoard[];
  /**
   * Local only: per project, where its cost came from by folder (the project page's Folders block), over the whole history.
   * Set by the local shell, never by the board's decoder: the split is not on the board, so the artifact never has it.
   */
  folders?: DashboardProject[];
  /**
   * Local only: the usage of the running limit week, counted from its reset to the minute. Set by the local shell, never by
   * the board's decoder: the board carries whole days, and the reset falls inside one.
   */
  limitWeek?: DashboardLimitWeek;
  /**
   * Local only: up to when the logs hold no use after the week's newest reading (`StatusLimits.idle`). Set by the local shell,
   * never by the board's decoder: a board does not carry when the logs were read.
   */
  limitIdle?: { since: string; until: string };
  /**
   * Local only: where the newest 5-hour windows went, newest first, 20 at most. Set by the local shell, never by the board's
   * decoder: which session used what stays on this Mac.
   */
  windows?: DashboardWindow[];
}

/** One 5-hour window, cut down from `corlecti-meter/window@1`: whole cents, and points of the limit to 0.1. */
export interface DashboardWindow {
  startsAt: string;
  resetsAt: string;
  /** the newest reading that counts */
  readAt: string;
  /** the first reading at 100%; null: it was not reached, or points were given back after it */
  fullAt: string | null;
  /** everything used, points given back included (so it can be above 100) */
  used: number;
  givenBack: number;
  /** the part of `used` that was used while Meter saw no work */
  unseen: number;
  /** the part of `used` that was used after the logs were last read: no session has it, and it is not in `unseen` */
  notRead: number;
  /** the steps from here on are not explained by the logs yet; null: every step is */
  notReadFrom: string | null;
  /** with `notReadFrom`: when the logs were last read */
  logsReadAt: string | null;
  /** null: there was work, and nothing of it has a price */
  cents: number | null;
  /** the part of `cents` after the newest reading or at 100% */
  centsWithoutPoints: number;
  unpricedTokens: number;
  /** oldest first; the first begins at `startsAt`, each next one where the one before ended */
  steps: DashboardWindowStep[];
  /** the most points first, 8 at most */
  families: DashboardWindowFamily[];
  rest: DashboardWindowRest | null;
}

export interface DashboardWindowStep {
  to: string;
  points: number;
  cents: number | null;
  /** the family with the highest cost in it, `trail-map 1a2b3c4d`; null: no cost */
  most: string | null;
}

/** What one session, or a family of them, used of the window. */
export interface DashboardWindowUse {
  /** the whole id */
  id: string;
  project: string;
  /** the computer its logs came from; null: this one */
  host: string | null;
  /** its id is not a plain one (`isPlainSessionId`), so no command is made of it */
  oddId?: true;
  /** when it began; its first minute in the window when the store does not hold that */
  began: string | null;
  /** null: nothing of it has a price, or all of that came after the newest reading or at 100% */
  points: number | null;
  cents: number | null;
  subagentCents: number | null;
}

/** A session with everything it started from a program. */
export interface DashboardWindowFamily extends DashboardWindowUse {
  /** the sessions beside the root, all of them */
  runs: number;
  /** the root's own use first, then the heaviest runs, 10 at most; empty when `runs` is 0 */
  sessions: DashboardWindowUse[];
  rest: DashboardWindowRest | null;
}

/** What the caps cut off; `points` and `cents` are null when none of it has any. */
export interface DashboardWindowRest {
  count: number;
  points: number | null;
  cents: number | null;
}

/** The running limit week's usage since its reset; `usage` and `prompts` are rows of those two tables, dated the reset's day. */
export interface DashboardLimitWeek {
  startsAt: string;
  resetsAt: string;
  usage: Row[];
  prompts: Row[];
  /** requests per clock hour, 24 counts */
  hours: number[];
  promptCount: number;
  /** sessions whose first request is in the week */
  sessions: number;
  /** what the week before cost up to the same hour, whole cents; null when the store cannot say */
  previousCents: number | null;
}

/** One project's folders, as the local page lists them: cents descending, then name. */
export interface DashboardProject {
  project: string;
  folders: DashboardFolder[];
}

/** One folder of a project: whole cents like every money here, `null` for a folder that holds unpriced tokens and no cent. */
export interface DashboardFolder {
  folder: string;
  cents: number | null;
  requests: number;
}

/** One setting of the local page's Settings panel. */
export interface DashboardSetting {
  key: string;
  /** the words the panel shows the setting by; the key is shown under it */
  label: string;
  /** the heading the row sits under (`Publishing · <target>`, `Plan limits`, `General`), in the list's order */
  group: string;
  /** the value as JSON text */
  value: string;
  change: string;
  /** one plain sentence: what the setting does */
  help: string;
}

/** One thing a board may receive, and whether it really does. */
export interface DashboardBoardItem {
  key: string | null;
  label: string;
  what: string;
  on: boolean | null;
  sent: boolean;
  why: string | null;
}

/** One publish target as the Settings panel's card shows it. */
export interface DashboardBoard {
  name: string;
  kind: "corlecti-map" | "file";
  /** `false` only for a Map target that names no board; absent otherwise */
  board?: false;
  enabled: boolean;
  projects: "all" | string[];
  /** the host text written on every row of this target */
  host: string;
  items: DashboardBoardItem[];
}
