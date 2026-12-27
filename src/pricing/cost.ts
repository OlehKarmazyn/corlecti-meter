import { type DatedPrice, type ModelPrice, PRICING_TABLE, type PricingTable } from "./table.js";

export type { DatedPrice, ModelPrice, PricingTable };

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheW5m: number;
  cacheW1h: number;
}

/** Tokens with a time that says which price holds for them: the time of a request, or any time up to the next change. */
export interface PricedTokens extends TokenCounts {
  at: string;
}

/**
 * What a logged cost is counted from: the tokens of one model and when they were used. A row whose tokens lie on both sides of
 * a price change has them apart in `byPrice` too, and then those count.
 */
export interface PricedRow extends PricedTokens {
  model: string;
  byPrice?: readonly PricedTokens[];
}

export interface LoggedCost {
  costUsd: number;
  /** all five token counts of a row whose model has no price; the cost of such a row is 0, never a guess */
  unpricedTokens: number;
  warnings: string[];
}

const PER_MILLION = 1_000_000;

let inForce: PricingTable = PRICING_TABLE;

/** The price table in force: the embedded one (the SSOT is pricing/anthropic.json; table.ts is generated from it). */
export function pricingTable(): PricingTable {
  return inForce;
}

/**
 * For tests alone: puts another table in the place of the embedded one, until the function it returns is called. No code of the
 * program calls it, and no command, setting or variable reaches it.
 */
export function usePricingTable(other: PricingTable): () => void {
  const before = inForce;
  inForce = other;
  return () => {
    inForce = before;
  };
}

/** The prices of a model, oldest first. Model ids come from log data: own keys only, so "__proto__" is a plain unknown model. */
function pricesOf(model: string): readonly DatedPrice[] {
  return Object.hasOwn(inForce.models, model) ? (inForce.models[model] ?? []) : [];
}

/** Whether a (normalised) model id has a documented price at all. */
export function hasPrice(model: string): boolean {
  return pricesOf(model).length > 0;
}

/** The times at which a price of any model changes, oldest first; none while no price has a date. */
export function priceChanges(): string[] {
  const froms = Object.values(inForce.models).flatMap((prices) => prices.map((price) => price.from));
  return [...new Set(froms)].filter((from) => from !== "").sort();
}

/**
 * The price row of a model at a time (ISO UTC, or the start of a quarter hour or a minute of it; "" is the beginning): the
 * last one that does not begin after it. Null when the model has no documented price. Only the embedded version can be priced
 * from: any other version throws, because a silent fallback would recost history.
 */
export function priceOf(model: string, at: string, version: string = inForce.version): ModelPrice | null {
  if (version !== inForce.version) {
    throw new Error(`pricing version ${version} is not available; this build embeds ${inForce.version}`);
  }
  let found: ModelPrice | null = null;
  for (const price of pricesOf(model)) {
    if (price.from > at) break;
    found = price;
  }
  return found;
}

/** The table as pricing/anthropic.json writes it: a model with one price has that price; a dated one a list, the first without a time. */
export function tableAsWritten(table: PricingTable): {
  version: string;
  source: string;
  models: Record<string, ModelPrice | (ModelPrice & { from?: string })[]>;
} {
  const written = Object.entries(table.models).map(([model, prices]) => {
    const list = prices.map(({ from, ...price }) => (from === "" ? price : { from, ...price }));
    return [model, list.length === 1 ? (list[0] as ModelPrice) : list] as const;
  });
  return { version: table.version, source: table.source, models: Object.fromEntries(written) };
}

export function totalTokens(row: TokenCounts): number {
  return row.input + row.output + row.cacheRead + row.cacheW5m + row.cacheW1h;
}

/** List price x logged tokens (cost_logged_usd). An unknown model costs 0 and reports its tokens as unpriced. */
export function costLogged(row: PricedRow): LoggedCost {
  let costUsd = 0;
  for (const part of row.byPrice ?? [row]) {
    const price = priceOf(row.model, part.at);
    if (price === null) {
      const unpricedTokens = totalTokens(row);
      return {
        costUsd: 0,
        unpricedTokens,
        warnings: [`unpriced model "${row.model}": ${unpricedTokens} tokens carry no cost`],
      };
    }
    costUsd +=
      (part.input * price.input +
        part.output * price.output +
        part.cacheRead * price.cacheRead +
        part.cacheW5m * price.cacheW5m +
        part.cacheW1h * price.cacheW1h) /
      PER_MILLION;
  }
  return { costUsd, unpricedTokens: 0, warnings: [] };
}

/** A cost-state below this share of the logged cost is not a complete figure. */
const PARTIAL_COST_STATE_SHARE = 0.5;

/**
 * Logged tokens x list price is a floor: Claude Code's own figure is normally above it (0.8x at the lowest among real
 * sessions). A figure below half of the floor covers only part of the session (a run of sub-agents it never saw) or
 * Claude Code did not price the model; either way the logged cost is the better number. Fail-Closed: never trust
 * a figure that is smaller than what the tokens plainly cost.
 */
export function isPartialCostState(ccCostUsd: number, loggedCostUsd: number): boolean {
  return loggedCostUsd > 0 && ccCostUsd < loggedCostUsd * PARTIAL_COST_STATE_SHARE;
}

/** API-equivalent spend as a multiple of the plan price; null when no plan price is configured. */
export function valueMultiple(apiEquivalentUsd: number, planPriceUsd: number | null): number | null {
  if (planPriceUsd === null || !(planPriceUsd > 0)) return null;
  return apiEquivalentUsd / planPriceUsd;
}
