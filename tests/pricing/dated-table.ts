import { type PricingTable, pricingTable } from "../../src/pricing/cost.js";

// A table with one dated change, for tests alone: the embedded one, with claude-opus-5-5 at twice its price from CHANGE on.
// 1 000 000 input tokens of it cost $4.00 before and $8.00 from then on. No dated price is in the real table.

export const CHANGE = "2026-10-15T12:00";

export const DOUBLED = { from: CHANGE, input: 8, output: 40, cacheRead: 0.4, cacheW5m: 10, cacheW1h: 16 };

export function datedTable(change: string = CHANGE, version = "2026-12-21-dated"): PricingTable {
  const table = pricingTable();
  return {
    ...table,
    version,
    models: {
      ...table.models,
      "claude-opus-5-5": [...(table.models["claude-opus-5-5"] ?? []), { ...DOUBLED, from: change }],
    },
  };
}
