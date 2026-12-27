// Which sessions are about to lose their one-hour cache. Pure: the live look, what the store holds of each session's last
// request, when the logs were last read, what was said before and the clock go in.

import { priceOf } from "../pricing/cost.js";
import type { SaidWait } from "../store/notices.js";
import type { SessionFacts } from "./waiting.js";

const MINUTE_MS = 60_000;

/** The one-hour cache lives this long from the request that last wrote or read it. */
const TTL_MS = 60 * MINUTE_MS;
/** Said from this long after that request on: about ten minutes are left. */
const FROM_MS = 50 * MINUTE_MS;
/** A smaller cache is not worth an interruption. */
const TOKENS_FROM = 100_000;

/** The last request of a session's main thread, as the store has it. */
export interface CacheUse {
  at: string;
  model: string;
  /** the tokens it read from and wrote into the one-hour cache; 0 while the thread's cache is the five-minute one */
  hourTokens: number;
}

/** One session whose cache is about to expire. */
export interface Cooling {
  sessionId: string;
  pid?: number;
  expiresAt: string;
  tokens: number;
  /** what writing the tokens anew costs beyond reading them, at API prices; null: the model has no price */
  usd: number | null;
}

export interface CacheInput {
  now: string;
  /** when the logs were last read to the end: a session that was active later may have made a request the store lacks */
  readAt: string | null;
  sessions: readonly SessionFacts[];
  uses: ReadonlyMap<string, CacheUse>;
  /** `key`: a session id; `at`: when it was told of */
  said: readonly SaidWait[];
}

function extra(model: string, tokens: number, now: string): number | null {
  const price = priceOf(model, now);
  return price === null ? null : (tokens * (price.cacheW1h - price.cacheRead)) / 1_000_000;
}

/** Each idle stretch, from one request to the next, is told of once. */
export function dueCache({ now, readAt, sessions, uses, said }: CacheInput): {
  due: Cooling[];
  said: SaidWait[];
} {
  const time = Date.parse(now);
  // an entry older than the cache's life says nothing about any stretch that could still be told of
  const kept = said.filter(({ at }) => time - Date.parse(at) <= TTL_MS);
  const due: Cooling[] = [];
  for (const { sessionId, pid, status, activeAt, open } of sessions) {
    if ((status !== "idle" && status !== "waiting") || open.length > 0) continue;
    if (readAt === null || activeAt === null || Date.parse(activeAt) > Date.parse(readAt)) continue;
    const use = uses.get(sessionId);
    if (use === undefined || use.hourTokens < TOKENS_FROM) continue;
    const age = time - Date.parse(use.at);
    if (!(age >= FROM_MS && age < TTL_MS)) continue;
    if (kept.some(({ key, at }) => key === sessionId && at >= use.at)) continue;
    due.push({
      sessionId,
      ...(pid === undefined ? {} : { pid }),
      expiresAt: new Date(Date.parse(use.at) + TTL_MS).toISOString(),
      tokens: use.hourTokens,
      usd: extra(use.model, use.hourTokens, now),
    });
  }
  const told = new Set(due.map(({ sessionId }) => sessionId));
  return {
    due,
    said: [
      ...kept.filter(({ key }) => !told.has(key)),
      ...due.map(({ sessionId }) => ({ key: sessionId, at: now })),
    ],
  };
}
