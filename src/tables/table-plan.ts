import { createHash } from "node:crypto";
import { canonicalJson } from "../rollup/hash.js";
import type { LedgerCounts, LedgerEntry } from "../store/table-ledger.js";
import type { Cell, TableRow, TableSlot } from "./tables.js";

// The publisher of the Map data tables (the plan-limit weeks when the collection has them). This part is pure: the plan of what to add, change, delete and refuse,
// from the rows 03 builds (`produced`) against what the per-table ledger says the meter last wrote.
//
// In one place: history is never lowered and only the meter's own stale keys are deleted. A key is deleted only when
// it is in THIS host's ledger, is no longer produced, and its date is covered by the store. Two guards stand between a
// settings change and a lowered table, both lifted only by `meter publish --allow-shrink`:
//   floor        a changed row with a count below the ledger's is not sent (but see `replied`, and `moved`: a count that
//                moved between the usage rows of one host, tool and model, or the prompts rows of one host and kind, keeps
//                their sum, so a project-list change that keeps every sum passes without the flag);
//   conservation per date and per count field, the produced rows must hold at least what the STALE keys of that date (the ones
//                about to be deleted) held; otherwise that date sends nothing and deletes nothing (the old rows stay, so nothing doubles).

export interface PlannedRow {
  row: TableRow;
  hash: string;
  day: string;
  counts: LedgerCounts;
}

export interface PlanRefusal {
  /** the local day the refusal is about */
  date: string;
  /** names fields and the rule, never a value */
  reason: string;
}

export interface TablePlan {
  add: PlannedRow[];
  change: PlannedRow[];
  /** keys */
  unchanged: string[];
  /** keys to delete, sorted */
  remove: string[];
  refused: PlanRefusal[];
  /** a rebuilding run only: dates that hold a key a later run will delete; nothing is sent for them now (see `PlanInput`) */
  deferred: string[];
}

export interface PlanInput {
  slot: TableSlot;
  produced: TableRow[];
  ledger: ReadonlyMap<string, LedgerEntry>;
  /** the local days the store holds something on */
  covered: ReadonlySet<string>;
  allowShrink: boolean;
  /**
   * A run that has just rebuilt its ledger from the table deletes nothing. It also sends nothing for a date that holds a
   * stale key: the add would sit beside the old row until the next run deletes it, and the ledger would then count both.
   * Such a date is `deferred` and the next run plans it whole.
   */
  rebuilding?: boolean;
  /** the command a refusal names (default: `meter publish --allow-shrink`) */
  command?: string;
}

const ALLOW_SHRINK = "meter publish --allow-shrink";

/** The command a refusal line tells the owner to run; with several targets it names the one the line is about. */
export function shrinkCommand(targetName: string | null): string {
  return targetName === null ? ALLOW_SHRINK : `${ALLOW_SHRINK} --target ${targetName}`;
}

type CountField = Exclude<keyof LedgerCounts, "extra">;
const FIELDS: readonly CountField[] = ["requests", "input", "output", "cacheRead", "cacheWrite", "prompts"];
const COLUMN_OF: Record<CountField, string> = {
  requests: "requests",
  input: "input",
  output: "output",
  cacheRead: "cache_read",
  cacheWrite: "cache_write",
  prompts: "prompts",
};
const SLOT_COLUMNS: Record<TableSlot, readonly CountField[]> = {
  usage: ["requests", "input", "output", "cacheRead", "cacheWrite"],
  activity: ["requests", "prompts"],
  prompts: ["prompts"],
  // the hour columns are guarded counts too: see EXTRA_COLUMNS
  hours: [],
  // a week's figures are readings, not counts that add up: no floor and no conservation guard
  limits: [],
  limitsNow: [],
  limitCurve: [],
};

/** Guarded count columns beyond the six: `sessions` of the activity table, every `h00`..`h23` of the hours table. */
const EXTRA_COLUMNS: Partial<Record<TableSlot, readonly string[]>> = {
  activity: ["sessions"],
  hours: Array.from({ length: 24 }, (_, h) => `h${String(h).padStart(2, "0")}`),
};

/** The day a row is ledgered under (what `covered` holds): its date, the week's end, or `current` for the one set of windows. */
export function dayOf(slot: TableSlot, values: Record<string, Cell>): string {
  if (slot === "limitsNow") return "current";
  const day = values[slot === "limits" || slot === "limitCurve" ? "week_end" : "date"];
  return typeof day === "string" ? day : "";
}

/** The dirty-check hash of a row: sha256 of the canonical JSON of its cell values (03's `Cell`s, money in cents). */
export function hashValues(values: Record<string, Cell>): string {
  return createHash("sha256").update(canonicalJson(values)).digest("hex");
}

/** The counts the floor and the conservation guard compare; a column the slot does not have is null. */
export function countsOf(slot: TableSlot, values: Record<string, Cell>): LedgerCounts {
  const counts: LedgerCounts = {
    requests: null,
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    prompts: null,
  };
  for (const field of SLOT_COLUMNS[slot]) {
    const cell = values[COLUMN_OF[field]];
    counts[field] = typeof cell === "number" ? cell : null;
  }
  const extra = EXTRA_COLUMNS[slot];
  if (extra !== undefined) {
    counts.extra = Object.fromEntries(
      extra.map((id) => [id, typeof values[id] === "number" ? (values[id] as number) : null]),
    );
  }
  return counts;
}

/** Fields in which `produced` is below `held` (a held number against no number is a lowering). */
function lowered(produced: LedgerCounts, held: LedgerCounts): string[] {
  const below = (now: number | null | undefined, was: number | null | undefined): boolean =>
    was !== null && was !== undefined && (now === null || now === undefined || now < was);
  return [
    ...FIELDS.filter((f) => below(produced[f], held[f])).map((f) => COLUMN_OF[f]),
    ...Object.keys(held.extra ?? {})
      .filter((id) => below(produced.extra?.[id], held.extra?.[id]))
      .sort(),
  ];
}

const named = (columns: string[]): string => columns.join(", ");

function sums(counts: LedgerCounts[]): LedgerCounts {
  const total: LedgerCounts = {
    requests: null,
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    prompts: null,
  };
  for (const c of counts) {
    for (const f of FIELDS) if (c[f] !== null) total[f] = (total[f] ?? 0) + (c[f] as number);
    for (const [id, n] of Object.entries(c.extra ?? {})) {
      if (n === null) continue;
      total.extra ??= {};
      total.extra[id] = (total.extra[id] ?? 0) + n;
    }
  }
  return total;
}

/**
 * The prompts no request has answered yet (the model rows' empty name) move to a model's row once one does: that row
 * may get lower, as long as the date's model rows together lose nothing.
 */
function replied(
  slot: TableSlot,
  key: string,
  planned: readonly PlannedRow[],
  ledger: ReadonlyMap<string, LedgerEntry>,
): boolean {
  if (slot !== "prompts" || !key.endsWith("|model|")) return false;
  const total = (rows: [string, LedgerCounts][]): number =>
    rows.reduce((n, [k, counts]) => (k.startsWith(key) ? n + (counts.prompts ?? 0) : n), 0);
  return (
    total(planned.map((p) => [p.row.key, p.counts])) >= total([...ledger].map(([k, e]) => [k, e.counts]))
  );
}

/** The segments of a row key (`keyOf` of `tables.ts`: `|` between segments, `\\` and `\|` escaped inside one). */
function segmentsOf(key: string): string[] {
  const segments: string[] = [];
  let current = "";
  for (let i = 0; i < key.length; i += 1) {
    const c = key[i];
    if (c === "\\" && i + 1 < key.length) {
      current += key[i + 1];
      i += 1;
    } else if (c === "|") {
      segments.push(current);
      current = "";
    } else current += c;
  }
  segments.push(current);
  return segments;
}

/**
 * The rows a count can move between, as one group id: the usage rows of one date, host, tool and model (only the project
 * differs: a request re-attributed to another project) and the prompts rows of one date, host and kind (only the name
 * differs). Null for every other slot and for a key of another shape: no count moves there, so the floor stands.
 */
function moveGroup(slot: TableSlot, key: string): string | null {
  const s = segmentsOf(key);
  if (slot === "usage" && s.length === 5) return JSON.stringify([s[0], s[1], s[2], s[4]]);
  if (slot === "prompts" && s.length === 4) return JSON.stringify([s[0], s[1], s[2]]);
  return null;
}

/**
 * A count that moved from one row to another of its group (`moveGroup`; for example `other` of a project list gets lower
 * and a listed project higher): the row may get lower in `fields` as long as it holds a number in each (a null never
 * replaces one) and its group's rows together lose none of them against every row the ledger holds for that group. A
 * count lost from the store still lowers the group's sum; a count never moves between hosts, tools or models.
 */
function moved(
  slot: TableSlot,
  row: PlannedRow,
  fields: readonly string[],
  planned: readonly PlannedRow[],
  ledger: ReadonlyMap<string, LedgerEntry>,
): boolean {
  const group = moveGroup(slot, row.row.key);
  if (group === null) return false;
  const missing = (column: string): boolean => {
    const field = FIELDS.find((f) => COLUMN_OF[f] === column);
    const value = field === undefined ? row.counts.extra?.[column] : row.counts[field];
    return value === null || value === undefined;
  };
  if (fields.some(missing)) return false;
  const have = sums(planned.filter((p) => moveGroup(slot, p.row.key) === group).map((p) => p.counts));
  const held = sums([...ledger].filter(([k]) => moveGroup(slot, k) === group).map(([, e]) => e.counts));
  const lost = new Set(lowered(have, held));
  return fields.every((f) => !lost.has(f));
}

export function planSlot(input: PlanInput): TablePlan {
  const { slot, ledger, covered, allowShrink } = input;
  const rebuilding = input.rebuilding === true;
  const command = input.command ?? ALLOW_SHRINK;
  const planned: PlannedRow[] = input.produced.map((row) => ({
    row,
    hash: hashValues(row.values),
    day: dayOf(slot, row.values),
    counts: countsOf(slot, row.values),
  }));
  const producedKeys = new Set(planned.map((p) => p.row.key));
  const stale = [...ledger].filter(([key, held]) => !producedKeys.has(key) && covered.has(held.day));

  // conservation, per date that has a stale key to delete
  const refusedDates = new Map<string, string>();
  if (!rebuilding && !allowShrink) {
    for (const date of new Set(stale.map(([, held]) => held.day))) {
      const have = sums(planned.filter((p) => p.day === date).map((p) => p.counts));
      const held = sums(stale.filter(([, e]) => e.day === date).map(([, e]) => e.counts));
      const fields = lowered(have, held);
      if (fields.length > 0) {
        refusedDates.set(
          date,
          `the rows now built for this date hold less than the table's (${named(fields)}); the table keeps its rows; run \`${command}\` to replace them`,
        );
      }
    }
  }

  const deferred = rebuilding ? new Set(stale.map(([, held]) => held.day)) : new Set<string>();
  const plan: TablePlan = {
    add: [],
    change: [],
    unchanged: [],
    remove: [],
    refused: [],
    deferred: [...deferred].sort(),
  };
  const floored = new Map<string, Set<string>>();
  for (const p of planned) {
    const held = ledger.get(p.row.key);
    if (held !== undefined && held.hash === p.hash) {
      plan.unchanged.push(p.row.key);
      continue;
    }
    if (refusedDates.has(p.day) || deferred.has(p.day)) continue;
    if (held === undefined) {
      plan.add.push(p);
      continue;
    }
    const fields =
      allowShrink || replied(slot, p.row.key, planned, ledger) ? [] : lowered(p.counts, held.counts);
    if (fields.length > 0 && !moved(slot, p, fields, planned, ledger)) {
      const seen = floored.get(p.day) ?? new Set<string>();
      for (const f of fields) seen.add(f);
      floored.set(p.day, seen);
      continue;
    }
    plan.change.push(p);
  }
  for (const [date, fields] of floored) {
    refusedDates.set(
      date,
      `a changed row would lower what the table holds (${named([...fields])}); the row is not sent; run \`${command}\` to overwrite`,
    );
  }
  plan.refused = [...refusedDates]
    .map(([date, reason]) => ({ date, reason }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!allowShrink && plan.refused.length > 0) {
    // a refusal holds the whole slot: a date that grows beside a date that is held would double-count what moved
    plan.add = [];
    plan.change = [];
    return plan;
  }
  if (!rebuilding) {
    plan.remove = stale
      .filter(([, held]) => !refusedDates.has(held.day))
      .map(([key]) => key)
      .sort();
  }
  return plan;
}
