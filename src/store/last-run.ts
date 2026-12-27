import { type Store, setMeta } from "./index.js";
import type { Reader } from "./sources.js";

export type RunOutcome = "ok" | "refused" | "failed";

/** What the newest real `meter sync` did for one publish target. */
export interface LastRun {
  at: string;
  outcome: RunOutcome;
}

const OUTCOMES: readonly string[] = ["ok", "refused", "failed"];

/** `meta` key of a target's last run; a renamed target starts without one (the views list the config's targets). */
const keyOf = (target: string): string => `last_run:${target}`;

/**
 * The stored run of one target. No row is null ("no sync yet"). A row that is not exactly `{at: a time, outcome: a known
 * outcome}` (a hand edit, another build) is a run that cannot be trusted, so it reads as `failed` and the menu shows red
 * (Fail-Closed); its `at` is kept when it is a valid time and is "" (an unknown time) otherwise.
 */
export function readLastRun(reader: Reader, target: string): LastRun | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(keyOf(target));
  if (row === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(String(row.value));
  } catch {
    return { at: "", outcome: "failed" };
  }
  const stored = typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
  const { at, outcome } = stored as Record<string, unknown>;
  const time = typeof at === "string" && !Number.isNaN(new Date(at).getTime()) ? at : "";
  if (time !== "" && typeof outcome === "string" && OUTCOMES.includes(outcome)) {
    return { at: time, outcome: outcome as RunOutcome };
  }
  return { at: time, outcome: "failed" };
}

export function writeLastRun(store: Store, target: string, run: LastRun): void {
  setMeta(store, keyOf(target), JSON.stringify({ at: run.at, outcome: run.outcome }));
}
