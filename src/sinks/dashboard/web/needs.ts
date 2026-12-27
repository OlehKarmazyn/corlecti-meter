import type { ColumnType, Slot } from "../../../contract/dashboard.js";

export interface Need {
  id: string;
  type: ColumnType;
}

/**
 * What a slot's table must carry (`required`) and may lack (`optional`: a column appended after the table first shipped, so an
 * older board's table has none). `tests/sinks/web-pins.test.ts` pins every entry to the frozen specs of `tables.ts`.
 */
export const NEEDS: Record<Slot, { required: Need[]; optional: Need[] }> = {
  usage: {
    required: [
      { id: "date", type: "date" },
      { id: "host", type: "text" },
      { id: "tool", type: "text" },
      { id: "project", type: "text" },
      { id: "model", type: "text" },
      { id: "requests", type: "integer" },
      { id: "input", type: "integer" },
      { id: "output", type: "integer" },
      { id: "cache_read", type: "integer" },
      { id: "cache_write", type: "integer" },
      { id: "unpriced_tokens", type: "integer" },
      { id: "cost_usd", type: "money" },
      { id: "cost_logged_usd", type: "money" },
      { id: "cost_basis", type: "text" },
    ],
    optional: [],
  },
  activity: {
    required: [
      { id: "date", type: "date" },
      { id: "host", type: "text" },
      { id: "prompts", type: "integer" },
      { id: "requests", type: "integer" },
    ],
    optional: [{ id: "sessions", type: "integer" }],
  },
  prompts: {
    required: [
      { id: "date", type: "date" },
      { id: "host", type: "text" },
      { id: "kind", type: "text" },
      { id: "name", type: "text" },
      { id: "prompts", type: "integer" },
    ],
    optional: [],
  },
  hours: {
    required: [
      { id: "date", type: "date" },
      { id: "host", type: "text" },
      ...Array.from(
        { length: 24 },
        (_, h): Need => ({ id: `h${String(h).padStart(2, "0")}`, type: "integer" }),
      ),
    ],
    optional: [],
  },
  limits: {
    required: [
      { id: "week_end", type: "date" },
      { id: "week_start", type: "date" },
      { id: "used_pct", type: "number" },
      { id: "cost_usd", type: "money" },
      { id: "usd_per_pct", type: "money" },
      { id: "claude_code_pct", type: "number" },
      { id: "cowork_pct", type: "number" },
      { id: "chat_pct", type: "number" },
      { id: "other_pct", type: "number" },
      { id: "complete", type: "boolean" },
      { id: "readings", type: "integer" },
      { id: "last_reading_at", type: "datetime" },
    ],
    optional: [
      { id: "plan", type: "text" },
      { id: "delta_pct", type: "number" },
      { id: "pace_pct", type: "number" },
      { id: "staleness_h", type: "number" },
      { id: "first_reading_at", type: "datetime" },
      { id: "plan_origin", type: "text" },
      { id: "level_pct", type: "number" },
      { id: "granted_pct", type: "number" },
    ],
  },
  limitsNow: {
    required: [
      { id: "window", type: "text" },
      { id: "used_pct", type: "number" },
      { id: "resets_at", type: "datetime" },
      { id: "fetched_at", type: "datetime" },
      { id: "plan", type: "text" },
      { id: "problem", type: "text" },
      { id: "problem_since", type: "datetime" },
      { id: "claude_code_pct", type: "number" },
      { id: "cowork_pct", type: "number" },
      { id: "chat_pct", type: "number" },
      { id: "other_pct", type: "number" },
      { id: "usd_per_pct", type: "money" },
      { id: "usd_withheld", type: "text" },
      { id: "split_from", type: "datetime" },
      { id: "split_to", type: "datetime" },
      { id: "claude_code_usd", type: "money" },
    ],
    optional: [{ id: "plan_origin", type: "text" }],
  },
  limitCurve: {
    required: [
      { id: "week_end", type: "date" },
      { id: "hour", type: "integer" },
      { id: "at", type: "datetime" },
      { id: "used_pct", type: "number" },
    ],
    optional: [{ id: "granted_pct", type: "number" }],
  },
};
