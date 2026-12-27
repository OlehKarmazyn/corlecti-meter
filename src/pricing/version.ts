import type { Store } from "../store/index.js";
import { readStoredPrices, readStoredPricingVersion, writePricing } from "../store/pricing.js";
import { hasRequestSince } from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import { type DatedPrice, hasPrice, pricingTable } from "./cost.js";

/** Thrown by every cost read while the store's price version differs from the one this build embeds. */
export class PricingVersionMismatchError extends Error {
  constructor(
    readonly embedded: string,
    readonly stored: string | null,
    /** the new table changes no figure, so the next ingest moves the store by itself */
    readonly movesByItself = false,
  ) {
    // An unstamped store (`meter limits` alone made it) is stamped by the first ingest, which flags no republish; `reprice` is
    // for a store stamped with an older table, and it does flag one.
    super(
      `store prices are version ${stored ?? "(none)"} but this build embeds ${embedded}; ` +
        (stored === null
          ? "run `meter ingest` to stamp the store with the current prices"
          : movesByItself
            ? "run `meter sync` to take them (no price you had changes)"
            : "run `meter reprice` to move the store to the new prices (history is never recosted silently)"),
    );
    this.name = "PricingVersionMismatchError";
  }
}

export interface PricingState {
  embedded: string;
  /** null while the store has never been stamped */
  stored: string | null;
}

export function pricingState(reader: Reader): PricingState {
  return { embedded: pricingTable().version, stored: readStoredPricingVersion(reader) };
}

/**
 * Whether moving the store to the embedded table changes no figure: every stored price is in it unchanged, and no price it adds
 * to a model the store knows holds for a request of that model that the store already has. A new model and a price from a later time do not.
 */
function recostsNothing(reader: Reader): boolean {
  const stored = Object.entries(readStoredPrices(reader));
  if (stored.length === 0) return false;
  for (const [model, prices] of stored) {
    const now = hasPrice(model) ? (pricingTable().models[model] ?? []) : [];
    const unchanged = prices.every((was) => now.some((price) => samePrice(price, was)));
    if (!unchanged) return false;
    // as `priceOf` compares: a price holds for a request whose time does not lie before it
    const added = now.filter((price) => prices.every((was) => was.from !== price.from));
    if (added.some(({ from }) => hasRequestSince(reader, model, from))) return false;
  }
  return true;
}

const samePrice = (a: DatedPrice, b: DatedPrice): boolean =>
  a.from === b.from &&
  a.input === b.input &&
  a.output === b.output &&
  a.cacheRead === b.cacheRead &&
  a.cacheW5m === b.cacheW5m &&
  a.cacheW1h === b.cacheW1h;

/**
 * Run by every ingest. An unstamped store gets the embedded version. A store stamped with an older table moves by itself
 * only when that changes no figure (`recostsNothing`): tokens that had no price get one, or a price holds from a time after the
 * newest request of its model (a session that mixes a new model with a known one may be split between the two again). A changed or missing
 * price, or one added from a time the store has requests of that model from, leaves the store alone: that recosts history, so it takes
 * `meter reprice`.
 */
export function ensurePricingVersion(store: Store): void {
  const { embedded, stored } = pricingState(store);
  if (stored === embedded) return;
  if (stored !== null && !recostsNothing(store)) return;
  writePricing(store, pricingTable(), { republish: false });
}

/** Whether the next ingest will move the store to the embedded prices by itself (see `ensurePricingVersion`). */
export function pricingMovesByItself(reader: Reader): boolean {
  const { embedded, stored } = pricingState(reader);
  return stored !== embedded && stored !== null && recostsNothing(reader);
}

/** Whether only `meter reprice` moves the store to the embedded prices; until then no cost can be read. */
export function pricesWaitForReprice(reader: Reader): boolean {
  const { embedded, stored } = pricingState(reader);
  return stored !== embedded && stored !== null && !recostsNothing(reader);
}

/** Call before any cost read (rollup, publish, status): refuses while stored differs from embedded. */
export function assertPricingCurrent(reader: Reader): void {
  const { embedded, stored } = pricingState(reader);
  if (stored !== embedded) {
    throw new PricingVersionMismatchError(embedded, stored, stored !== null && recostsNothing(reader));
  }
}

export interface RepriceResult {
  fromVersion: string;
  models: number;
  toVersion: string;
  wouldWrite: boolean;
}

/** What `reprice` would do; reads only. `reader` null is "no store yet". */
export function planReprice(reader: Reader | null): RepriceResult {
  const table = pricingTable();
  const stored = reader === null ? null : readStoredPricingVersion(reader);
  return {
    fromVersion: stored ?? "",
    models: Object.keys(table.models).length,
    toVersion: table.version,
    wouldWrite: stored !== table.version,
  };
}

/** Moves the store to the embedded prices and flags a republish. Persists no cost; a no-op when already current. */
export function applyReprice(store: Store): RepriceResult {
  const plan = planReprice(store);
  if (plan.wouldWrite) writePricing(store, pricingTable(), { republish: true });
  return plan;
}
