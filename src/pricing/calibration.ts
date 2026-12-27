import type { SessionModelTokens, StoredSession } from "../store/pricing.js";
import { costLogged, hasPrice, isPartialCostState } from "./cost.js";

/** What every window is calibrated from, read from the store once: a run asks for hundreds of windows. */
export interface CalibrationSource {
  /** every session, netted (`readSessionsForCost`) */
  sessions: readonly StoredSession[];
  tokens: ReadonlyMap<string, SessionModelTokens>;
}

const pairKey = (sessionId: string, model: string): string => JSON.stringify([sessionId, model]);

export function calibrationSource(
  sessions: readonly StoredSession[],
  tokens: readonly SessionModelTokens[],
): CalibrationSource {
  return { sessions, tokens: new Map(tokens.map((row) => [pairKey(row.sessionId, row.model), row])) };
}

export interface Calibration {
  /** [from, to): sessions whose last_ts falls inside; the caller anchors it, so a closed period is stable */
  window: { from: string; to: string };
  /** cost-weighted: sum of cost-state / sum of logged cost over the same (session, model) pairs; null if none */
  overall: number | null;
  /** per model: sum of cost-state / sum of logged cost; a model without a priced, non-zero logged cost is absent */
  byModel: Record<string, number>;
}

/**
 * How much more Claude Code's cost-state says than our logged tokens price to (it counts final output, thinking and
 * unlogged calls). Only sessions with cost-state in the window count; successors are netted of their predecessor
 * (readSessionsForCost). A (session, model) pair whose figure is partial (isPartialCostState) is left out: it would
 * pull the factor below 1. Used for sessions that have no cost-state.
 */
export function calibrationFactor(
  source: CalibrationSource,
  window: { from: string; to: string },
): Calibration {
  const sums = new Map<string, { ccUsd: number; loggedUsd: number }>();
  for (const session of source.sessions) {
    if (session.ccCostUsd === null || session.lastTs === null) continue;
    if (session.lastTs < window.from || session.lastTs >= window.to) continue;
    for (const [model, usage] of Object.entries(session.ccModelUsage)) {
      const used = source.tokens.get(pairKey(session.sessionId, model));
      if (used === undefined || !hasPrice(model)) continue;
      const loggedUsd = costLogged({ ...used, model }).costUsd;
      if (!(loggedUsd > 0) || isPartialCostState(usage.costUSD, loggedUsd)) continue;
      const sum = sums.get(model) ?? { ccUsd: 0, loggedUsd: 0 };
      sum.ccUsd += usage.costUSD;
      sum.loggedUsd += loggedUsd;
      sums.set(model, sum);
    }
  }
  let ccTotal = 0;
  let loggedTotal = 0;
  const byModel: [string, number][] = [];
  for (const [model, sum] of [...sums].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    byModel.push([model, sum.ccUsd / sum.loggedUsd]);
    ccTotal += sum.ccUsd;
    loggedTotal += sum.loggedUsd;
  }
  return {
    window: { from: window.from, to: window.to },
    overall: loggedTotal > 0 ? ccTotal / loggedTotal : null,
    byModel: Object.fromEntries(byModel),
  };
}
