import { localDay } from "../rules/day.js";
import type { ModelUsage, SessionRow } from "../store/pricing.js";
import type { Calibration } from "./calibration.js";
import { costLogged, isPartialCostState, totalTokens } from "./cost.js";

export type CostBasis = "cc_allocated" | "logged_calibrated" | "logged";

export interface CostSession {
  sessionId: string;
  /** the remote label of a pulled host's session; absent for this computer's */
  remote?: string;
  /** Claude Code's own cost-state figure (already netted of a predecessor); null when the session has none */
  ccCostUsd: number | null;
  ccModelUsage: ModelUsage;
  lastTs: string | null;
  projectRoot: string | null;
}

export interface AllocatedRow extends SessionRow {
  costUsd: number;
  costBasis: CostBasis;
  /** tokens of a model without a price (cost 0 unless cost-state carries a share for it) */
  unpricedTokens: number;
}

export interface Allocation {
  rows: AllocatedRow[];
  warnings: string[];
}

/** Proportional split of `total` over `weights`; all-zero weights split equally; the last share takes the remainder. */
function spread(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const shares = weights.map((w) => (sum > 0 ? (total * w) / sum : total / weights.length));
  if (shares.length > 0) {
    shares[shares.length - 1] = total - shares.slice(0, -1).reduce((a, b) => a + b, 0);
  }
  return shares;
}

/** The session rule: logged cost, then request count (then equal, by spread). */
function sessionWeights(rows: SessionRow[]): number[] {
  const logged = rows.map((row) => costLogged(row).costUsd);
  return logged.some((w) => w > 0) ? logged : rows.map((row) => row.requests);
}

/** Inside one model: logged cost, or tokens when the model is unpriced, then request count. */
function modelWeights(rows: SessionRow[]): number[] {
  const weights = rows.map((row) => {
    const logged = costLogged(row);
    return logged.unpricedTokens > 0 ? totalTokens(row) : logged.costUsd;
  });
  return weights.some((w) => w > 0) ? weights : rows.map((row) => row.requests);
}

const EPSILON = 1e-9;

/** cost-state spread over rows; sum is exactly `total` (unrounded floats). */
function allocateCostState(total: number, usage: ModelUsage, rows: SessionRow[]): number[] {
  const costs = rows.map(() => 0);
  let assigned = 0;
  for (const [model, { costUSD }] of Object.entries(usage)) {
    if (!(Number.isFinite(costUSD) && costUSD >= 0)) continue;
    const indices = rows.flatMap((row, i) => (row.model === model ? [i] : []));
    if (indices.length === 0) continue;
    const shares = spread(costUSD, modelWeights(indices.map((i) => rows[i] as SessionRow)));
    indices.forEach((rowIndex, k) => {
      costs[rowIndex] = (costs[rowIndex] ?? 0) + (shares[k] ?? 0);
    });
    assigned += costUSD;
  }
  // Keys without rows and rows without a key: the remainder goes by the session rule. Model costs above the session
  // figure would need negative shares; the session figure is the one the whole app agrees on, so it wins instead.
  let remainder = total - assigned;
  if (remainder < -EPSILON) {
    costs.fill(0);
    remainder = total;
  }
  const rest = spread(remainder, sessionWeights(rows));
  const result = costs.map((cost, i) => cost + (rest[i] ?? 0));
  const last = result.length - 1;
  result[last] = total - result.slice(0, last).reduce((a, b) => a + b, 0);
  return result;
}

/**
 * Cost of one session's rows (all of them). With cost-state the figure is allocated, per model first, so
 * sum of rows = ccCostUsd; basis `cc_allocated`. A partial cost-state (isPartialCostState) counts as none. Without
 * cost-state each row is its logged cost x the model's
 * calibration factor: `logged_calibrated` when the factor exists, else `logged` at x1. Never `cc_allocated` without
 * cost-state. An unknown model is unpriced: 0 logged cost, its tokens in `unpricedTokens`, a warning.
 */
export function allocateSessionCost(
  session: CostSession,
  rows: SessionRow[],
  options: { timezone: string; calibration?: Pick<Calibration, "byModel"> | null },
): Allocation {
  const warnings: string[] = [];
  const unpriced = rows.map((row) => costLogged(row).unpricedTokens);
  const unpricedByModel = new Map<string, number>();
  rows.forEach((row, i) => {
    if ((unpriced[i] ?? 0) > 0)
      unpricedByModel.set(row.model, (unpricedByModel.get(row.model) ?? 0) + (unpriced[i] ?? 0));
  });
  for (const [model, tokens] of unpricedByModel) {
    warnings.push(
      `session ${session.sessionId}: unpriced model "${model}": ${tokens} tokens carry no logged cost`,
    );
  }
  const loggedUsd = rows.reduce((total, row) => total + costLogged(row).costUsd, 0);
  const partial = session.ccCostUsd !== null && isPartialCostState(session.ccCostUsd, loggedUsd);
  if (partial) {
    warnings.push(
      `session ${session.sessionId}: cost-state ${session.ccCostUsd} is below half of the logged cost ${loggedUsd}; priced from logged tokens`,
    );
  }
  const ccCostUsd = partial ? null : session.ccCostUsd;
  if (ccCostUsd === null) {
    const byModel = options.calibration?.byModel ?? {};
    const out = rows.map((row, i): AllocatedRow => {
      const factor = Object.hasOwn(byModel, row.model) ? (byModel[row.model] ?? null) : null;
      return {
        ...row,
        costUsd: costLogged(row).costUsd * (factor ?? 1),
        costBasis: factor === null ? "logged" : "logged_calibrated",
        unpricedTokens: unpriced[i] ?? 0,
      };
    });
    return { rows: out, warnings };
  }
  if (rows.length === 0) {
    if (session.lastTs === null) {
      warnings.push(
        `session ${session.sessionId}: cost-state without requests or a last timestamp; cost not placed`,
      );
      return { rows: [], warnings };
    }
    const other: AllocatedRow = {
      sessionId: session.sessionId,
      ...(session.remote === undefined ? {} : { remote: session.remote }),
      day: localDay(session.lastTs, options.timezone),
      projectRoot: session.projectRoot,
      model: "unplaced",
      at: "",
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheW5m: 0,
      cacheW1h: 0,
      costUsd: ccCostUsd,
      costBasis: "cc_allocated",
      unpricedTokens: 0,
    };
    return { rows: [other], warnings: [] };
  }
  const costs = allocateCostState(ccCostUsd, session.ccModelUsage, rows);
  const out = rows.map(
    (row, i): AllocatedRow => ({
      ...row,
      costUsd: costs[i] ?? 0,
      costBasis: "cc_allocated",
      unpricedTokens: unpriced[i] ?? 0,
    }),
  );
  return { rows: out, warnings };
}
