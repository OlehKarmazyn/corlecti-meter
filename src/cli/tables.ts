import { NEEDS } from "../sinks/dashboard/web/needs.js";
import { sourceLabel, TABLE_SLOTS, TABLE_SPECS, TABLES_VERSION, type TableSlot } from "../tables/tables.js";
import type { Command } from "./index.js";

// `meter tables --schema`: the table contract of the Map board as one JSON document (the artifact kit). It reads
// no store, no key and no config key, and makes no request: the output is a function of the frozen specs alone.

/**
 * The columns whose cells, escaped and joined by `|`, make a row's key, read off the row builders of `src/tables/tables.ts`
 * (`keyOf([...])` calls, `limitsRows`, `limitsNowRows`, `limitCurveRows`). `tests/cli/tables-schema.test.ts` pins them to
 * the golden rows.
 */
export const TABLE_KEYS: Record<TableSlot, readonly string[]> = {
  usage: ["date", "host", "tool", "project", "model"],
  activity: ["date", "host"],
  prompts: ["date", "host", "kind", "name"],
  hours: ["date", "host"],
  limits: ["week_end"],
  limitsNow: ["window"],
  limitCurve: ["week_end", "hour"],
};

/** The one key column that may be empty: a prompts row of kind `model` has no name (the key segment is empty). */
const EMPTY_KEY_COLUMN = { slot: "prompts", id: "name" } as const;

export interface SchemaColumn {
  id: string;
  name: string;
  type: string;
  currency?: string;
  nullable: boolean;
  required: boolean;
}

export interface SchemaTable {
  slot: TableSlot;
  title: string;
  source: string;
  key: string[];
  columns: SchemaColumn[];
}

export interface TablesSchema {
  schema: "corlecti-meter/tables@1";
  tablesVersion: string;
  tables: SchemaTable[];
}

export function tablesSchema(): TablesSchema {
  return {
    schema: "corlecti-meter/tables@1",
    tablesVersion: TABLES_VERSION,
    tables: TABLE_SLOTS.map((slot) => {
      const key = [...TABLE_KEYS[slot]];
      const required = new Set(NEEDS[slot].required.map((need) => need.id));
      return {
        slot,
        title: TABLE_SPECS[slot].title,
        source: sourceLabel(slot),
        key,
        columns: TABLE_SPECS[slot].columns.map((column) => {
          const never =
            key.includes(column.id) && !(slot === EMPTY_KEY_COLUMN.slot && column.id === EMPTY_KEY_COLUMN.id);
          return {
            id: column.id,
            name: column.name,
            type: column.type,
            ...(column.type === "money" ? { currency: column.currency } : {}),
            nullable: !never,
            required: required.has(column.id),
          };
        }),
      };
    }),
  };
}

export const tablesCommand: Command = {
  name: ["tables"],
  flags: { schema: "boolean" },
  zone: false,
  config: false,
  run({ flags, io }) {
    if (flags.schema !== true) {
      io.err("meter tables takes --schema\n");
      return 2;
    }
    io.out(`${JSON.stringify(tablesSchema(), null, 2)}\n`);
    return 0;
  },
};
