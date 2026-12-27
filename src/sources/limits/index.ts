import type { LimitBreakdown, LimitBreakdownRow, LimitWindow } from "../../store/limits.js";

// The subscription's limit use (config `limits`): one GET of the usage endpoint Claude Code's own `/usage` reads, with
// Claude Code's OAuth access token. Unofficial and undocumented, so its answer is checked hard (Fail-Closed) and every
// failure is a short fixed reason. The fetch and the token reader are injected: this module never touches the Keychain
// itself, and the token goes nowhere but the Authorization header (no reason, log or error carries it).

export const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

/** The beta header the endpoint requires for an OAuth token. */
const OAUTH_BETA = "oauth-2025-04-20";

/** The windows the meter knows, in the order it shows them; any other top-level key of the answer is counted and dropped. */
export const KNOWN_WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"] as const;

/**
 * The week's split by product, beside `seven_day`: unofficial, so it is read softly. A breakdown this build cannot read is
 * skipped and counted (never a failure of the answer: the 7-day figure is the module's contract); so is one bad row.
 */
const BREAKDOWN = "seven_day_breakdown";

/**
 * The list of limits beside the windows: read softly like the breakdown, and only its scoped weekly entries (a model's own
 * weekly limit), each as the window `seven_day_<scope_key>`. A bad entry is skipped and counted.
 */
const LIMITS_LIST = "limits";

/** A scope key that may name a window: short, lower-case, no punctuation. */
const SCOPE_KEY = /^[a-z0-9_]{1,24}$/;

/** At least one of these must be an object with a numeric utilization, and both keys must be present. */
const REQUIRED = ["five_hour", "seven_day"] as const;

/** The reason shown when the token's `expiresAt` has passed: Claude Code refreshes it when it runs; the meter never does. */
export const TOKEN_EXPIRED = "token expired — open Claude Code";

const TIMEOUT_MS = 15_000;

/** How long a request that got no answer waits before it is sent once more. */
const RETRY_PAUSE_MS = 2_000;

/** The answer is not the shape this build knows. */
export class LimitsShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LimitsShapeError";
  }
}

export interface ParsedUsage {
  windows: LimitWindow[];
  /** top-level keys of the answer the meter does not know (not stored) */
  ignored: number;
  /** the week's split by product; null when the answer has none or it could not be read */
  breakdown: LimitBreakdown | null;
  /** the breakdown (1) or its rows that could not be read and were dropped */
  breakdownSkipped: number;
  /** the `limits` list (1) or its scoped weekly entries that could not be read and were dropped */
  scopedSkipped: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isoTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function percentOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function breakdownRow(value: unknown): LimitBreakdownRow | null {
  if (!isObject(value)) return null;
  const { key, display_name: name, percent, percent_of_limit: ofLimit } = value;
  if (typeof key !== "string" || key === "") return null;
  const share = percentOf(percent);
  const points = percentOf(ofLimit);
  if (share === null || points === null) return null;
  // an unknown product is shown, never dropped: by its own name, or by its key when it has none
  const displayName = typeof name === "string" && name !== "" ? name : key;
  return { key, displayName, percent: share, percentOfLimit: points };
}

/** The breakdown of one answer and what of it was skipped; absent or null is no breakdown and nothing skipped. */
function parseBreakdown(value: unknown): { breakdown: LimitBreakdown | null; skipped: number } {
  if (value === null || value === undefined) return { breakdown: null, skipped: 0 };
  if (!isObject(value)) return { breakdown: null, skipped: 1 };
  const windowStartedAt = isoTime(value.window_started_at);
  const asOf = isoTime(value.as_of);
  if (windowStartedAt === null || asOf === null || !Array.isArray(value.rows))
    return { breakdown: null, skipped: 1 };
  const rows: LimitBreakdownRow[] = [];
  let skipped = 0;
  for (const raw of value.rows) {
    const row = breakdownRow(raw);
    if (row === null) skipped++;
    else rows.push(row);
  }
  return { breakdown: { windowStartedAt, asOf, rows }, skipped };
}

/** A scoped weekly entry as a window, or null when it is one but cannot be read; undefined when it is no scoped weekly entry. */
function scopedWindow(value: unknown): LimitWindow | null | undefined {
  if (!isObject(value)) return null;
  if (value.group !== "weekly" || value.kind !== "weekly_scoped") return undefined;
  const { scope_key: key, percent_precise: precise, percent, resets_at: resetsAt } = value;
  if (typeof key !== "string" || !SCOPE_KEY.test(key)) return null;
  const pct = typeof precise === "number" ? precise : percent;
  if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  const resets = isoTime(resetsAt);
  if (resets === null) return null;
  return { window: `seven_day_${key}`, utilization: pct, resetsAt: resets };
}

/**
 * The scoped weekly windows of the `limits` list: absent or null is none and nothing skipped; a window the answer already
 * names at the top level (non-null), or a second entry of one scope, is not added (the second is counted).
 */
function parseScoped(
  value: unknown,
  body: Record<string, unknown>,
): { windows: LimitWindow[]; skipped: number } {
  if (value === null || value === undefined) return { windows: [], skipped: 0 };
  if (!Array.isArray(value)) return { windows: [], skipped: 1 };
  const windows: LimitWindow[] = [];
  let skipped = 0;
  for (const raw of value) {
    const window = scopedWindow(raw);
    if (window === undefined) continue;
    if (window === null || windows.some((w) => w.window === window.window)) {
      skipped++;
      continue;
    }
    const twin = body[window.window];
    if (twin !== null && twin !== undefined) continue;
    windows.push(window);
  }
  return { windows, skipped };
}

/** The known windows of one answer; a missing main window, a non-numeric utilization or an unreadable reset time throws. */
export function parseUsage(body: unknown): ParsedUsage {
  if (!isObject(body)) throw new LimitsShapeError("the answer is not an object");
  for (const key of REQUIRED) {
    if (!(key in body)) throw new LimitsShapeError(`the answer has no ${key}`);
  }
  const windows: LimitWindow[] = [];
  for (const key of KNOWN_WINDOWS) {
    const value = body[key];
    if (value === null || value === undefined) continue;
    if (!isObject(value)) throw new LimitsShapeError(`${key} is not an object`);
    const { utilization, resets_at: resetsAt } = value;
    if (typeof utilization !== "number" || !Number.isFinite(utilization) || utilization < 0) {
      throw new LimitsShapeError(`${key}.utilization is not a number`);
    }
    let resets: string | null = null;
    if (resetsAt !== null && resetsAt !== undefined) {
      const time = typeof resetsAt === "string" ? new Date(resetsAt).getTime() : Number.NaN;
      if (Number.isNaN(time)) throw new LimitsShapeError(`${key}.resets_at is not a time`);
      resets = new Date(time).toISOString();
    }
    windows.push({ window: key, utilization, resetsAt: resets });
  }
  if (!windows.some((w) => (REQUIRED as readonly string[]).includes(w.window))) {
    throw new LimitsShapeError("neither five_hour nor seven_day has a figure");
  }
  const known: readonly string[] = [...KNOWN_WINDOWS, BREAKDOWN, LIMITS_LIST];
  const { breakdown, skipped } = parseBreakdown(body[BREAKDOWN]);
  const scoped = parseScoped(body[LIMITS_LIST], body);
  return {
    windows: [...windows, ...scoped.windows],
    ignored: Object.keys(body).filter((key) => !known.includes(key)).length,
    breakdown,
    breakdownSkipped: skipped,
    scopedSkipped: scoped.skipped,
  };
}

export type TokenRead = { state: "ok"; token: string } | { state: "expired" };

export type LimitsOutcome =
  | {
      kind: "ok";
      windows: LimitWindow[];
      ignored: number;
      breakdown: LimitBreakdown | null;
      breakdownSkipped: number;
      scopedSkipped: number;
    }
  | { kind: "expired" }
  /** `code`: the system's name of a failure without an answer (`ECONNRESET`), for the run's own line only */
  | { kind: "failed"; reason: string; code?: string };

const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

/** The system's name of the failure under a fetch error, when it has the shape of one; no other text of it is read. */
function errorCode(error: unknown): string | null {
  const cause = isObject(error) || error instanceof Error ? (error as { cause?: unknown }).cause : null;
  const code = isObject(cause) || cause instanceof Error ? (cause as { code?: unknown }).code : null;
  return typeof code === "string" && ERROR_CODE.test(code) ? code : null;
}

/** A request without an answer: the fixed reason and, when the failure names one, its code. */
function unreachable(error: unknown): LimitsOutcome {
  const code = errorCode(error);
  return { kind: "failed", reason: "endpoint unreachable", ...(code === null ? {} : { code }) };
}

/**
 * Whether no answer came at all, so asking again is right: a failure the system names (a reset, refused or never made
 * connection). A redirect and a header that cannot be sent name none; `HPE_` is an answer that is not HTTP.
 */
function unanswered(error: unknown): boolean {
  const code = errorCode(error);
  return code !== null && !code.startsWith("HPE_");
}

/**
 * Reads the token (never refreshes it), then asks the endpoint. A request that got no answer (a reset or refused
 * connection) is sent once more after a short pause; one that waited its whole time limit is not, and any HTTP answer is
 * final. Never throws: every failure is a short reason.
 */
export async function fetchLimits(deps: {
  fetch: typeof fetch;
  readToken: () => Promise<TokenRead>;
  /** the wait before the second request; a test passes its own */
  pause?: () => Promise<void>;
}): Promise<LimitsOutcome> {
  let read: TokenRead;
  try {
    read = await deps.readToken();
  } catch (error) {
    // the reader's own errors are fixed phrases that never carry the item; anything else is not repeated
    const named = error instanceof Error && error.name === "ClaudeCodeTokenError";
    return { kind: "failed", reason: named ? (error as Error).message : "sign-in not read" };
  }
  if (read.state === "expired") return { kind: "expired" };
  const ask = (): Promise<Response> =>
    deps.fetch(USAGE_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${read.token}`,
        "anthropic-beta": OAUTH_BETA,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  const pause = deps.pause ?? (() => new Promise<void>((done) => setTimeout(done, RETRY_PAUSE_MS)));
  let response: Response;
  try {
    response = await ask();
  } catch (first) {
    if (!unanswered(first)) return unreachable(first);
    await pause();
    try {
      response = await ask();
    } catch (second) {
      return unreachable(second);
    }
  }
  if (response.status !== 200) return { kind: "failed", reason: `HTTP ${response.status}` };
  try {
    const parsed = parseUsage(await response.json());
    return { kind: "ok", ...parsed };
  } catch {
    return { kind: "failed", reason: "unexpected answer" };
  }
}

/** The short figure of a set of windows: `7d 63% · 5h 12%` (the main two, rounded; a missing one left out). */
export function limitsLine(windows: readonly LimitWindow[]): string {
  const parts: string[] = [];
  for (const [key, label] of [
    ["seven_day", "7d"],
    ["five_hour", "5h"],
  ] as const) {
    const w = windows.find((x) => x.window === key);
    if (w !== undefined) parts.push(`${label} ${Math.round(w.utilization)}%`);
  }
  return parts.join(" · ");
}

/**
 * What `limits.oauthUsage` does, in the words every surface shows ; `docs/configuration.md` holds it
 * verbatim, and a later `meter config set` reuses it.
 */
export const OAUTH_USAGE_WORDING =
  "Experimental, off by default: reads the Claude Code sign-in token from your Keychain (read-only) to call an undocumented Anthropic endpoint that returns your plan-limit usage by product. Anthropic's terms restrict third-party use of subscription credentials; this may stop working or be considered outside those terms. Your account, your decision.";
