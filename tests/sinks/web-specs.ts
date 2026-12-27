import {
  ACTIVITY_COLUMNS,
  type ColumnSpec,
  HOURS_COLUMNS,
  LIMIT_CURVE_COLUMNS,
  LIMITS_COLUMNS,
  LIMITS_NOW_COLUMNS,
  PROMPTS_COLUMNS,
  type TableSlot,
  USAGE_COLUMNS,
} from "../../src/tables/tables.js";

export type { ColumnSpec, TableSlot };

/** The frozen specs of the six tables by slot, as the publisher sends them. */
export const TABLE_SPECS_FOR_TEST: Record<TableSlot, readonly ColumnSpec[]> = {
  usage: USAGE_COLUMNS,
  activity: ACTIVITY_COLUMNS,
  prompts: PROMPTS_COLUMNS,
  hours: HOURS_COLUMNS,
  limits: LIMITS_COLUMNS,
  limitsNow: LIMITS_NOW_COLUMNS,
  limitCurve: LIMIT_CURVE_COLUMNS,
};
