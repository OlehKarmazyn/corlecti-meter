import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/index.js";
import { ConfigError } from "../config/schema.js";
import { nowIso } from "../rollup/clock.js";
import { readLimitsNow, withIdle } from "../rollup/limits.js";
import { planShownName } from "../rollup/plan-name.js";
import { localTime } from "../rules/date-text.js";
import { scopeName } from "../rules/model-limit.js";
import { readClaudeCodeToken } from "../secrets/index.js";
import { mendSpool } from "../service/statusline.js";
import { fetchLimits, limitsLine, TOKEN_EXPIRED, type TokenRead } from "../sources/limits/index.js";
import { readPlanTier } from "../sources/limits/plan.js";
import { countSpool, ingestSpool, spoolDir } from "../sources/limits/spool.js";
import { assertNotGone } from "../store/backup.js";
import { openStore, type Store } from "../store/index.js";
import {
  type LimitsState,
  lastLimitsAskedAt,
  lastLimitsFetchAt,
  type PlanProfile,
  type PlanStamp,
  readNextReset,
  recordLimitsAsked,
  recordLimitsProblem,
  writeLimitReadings,
  writeLimitSnapshot,
} from "../store/limits.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import { openReader, type Reader } from "../store/sources.js";
import { ago } from "./checks.js";
import type { Command, Io } from "./index.js";

// The limits module (config `limits`): the stage of `meter sync`, the command `meter limits` and `meter limits record`.
// `limits.enabled` off: nothing here runs, reads a file, the Keychain or the network, or prints. On (the default): the
// status-line spool is read into the store. Only with `limits.oauthUsage` as well, the endpoint: at most one ask per run (sent again when unanswered),
// none when its last success is under ten minutes old; a failure is one line, exit 1, and is recorded so status.json and the
// menu show it until a newer reading. Every row is stamped with the plan and where it came from.

/** The injection seam: tests pass a fake endpoint and a fake token reader. */
export interface LimitsDeps {
  limitsFetch?: typeof fetch;
  readClaudeToken?: () => Promise<TokenRead>;
  /** the wait before an unanswered request is sent once more */
  limitsPause?: () => Promise<void>;
  /** the profile file the plan fields are read from; default `$HOME/.claude.json` of the run's environment */
  claudeJsonPath?: string;
  /** replaces the read of the plan fields altogether (a test counts reads with it) */
  readPlanTier?: () => PlanProfile;
  /** the wait between renaming the spool files and reading them */
  spoolSettle?: () => Promise<void>;
}

/** The last success must be at least this old before the endpoint is asked again (its rate limit is low). */
export const LIMITS_THROTTLE_MS = 10 * 60 * 1000;

/** The last quarter hour before the week's reset: the week's final figure is read there, so the wait is shorter. */
export const LIMITS_FINAL_WINDOW_MS = 15 * 60 * 1000;

/** The wait between two asks inside the final window: about three readings in the week's last quarter hour. */
export const LIMITS_FINAL_THROTTLE_MS = 4 * 60 * 1000;

/** A run counts as due this much before the wait has passed: the stage stamps a reading a little after the job's tick
 * began (after the ingest, in a full sync), so without it the tick ten minutes later would still find it too recent. */
export const LIMITS_THROTTLE_SLACK_MS = 30 * 1000;

/** The wait before the endpoint may be asked again at `now`: shorter in the last quarter hour before the 7-day reset. */
export function limitsThrottleMs(reader: Reader | null, now: string): number {
  const reset = reader === null ? null : readNextReset(reader, "seven_day", now);
  if (reset === null) return LIMITS_THROTTLE_MS;
  const left = Date.parse(reset) - Date.parse(now);
  return left > 0 && left <= LIMITS_FINAL_WINDOW_MS ? LIMITS_FINAL_THROTTLE_MS : LIMITS_THROTTLE_MS;
}

/** Minutes since the endpoint's last success (status-line and manual readings do not count) when it is too recent to ask
 * again; null when a run may ask. */
export function throttled(reader: Reader | null, now: string): number | null {
  const last = reader === null ? null : lastLimitsFetchAt(reader);
  if (last === null) return null;
  const age = Date.parse(now) - Date.parse(last);
  return age >= 0 && age < limitsThrottleMs(reader, now) - LIMITS_THROTTLE_SLACK_MS
    ? Math.floor(age / 60_000)
    : null;
}

/**
 * Whether the scheduled job may ask the endpoint at `now`: the wait has passed since the last success and since the last
 * ask of any outcome, so a failing endpoint (a 429, a refused Keychain) is not asked again on every tick.
 */
export function endpointDue(reader: Reader | null, now: string): boolean {
  if (throttled(reader, now) !== null) return false;
  const asked = reader === null ? null : lastLimitsAskedAt(reader);
  if (asked === null) return true;
  const age = Date.parse(now) - Date.parse(asked);
  return !(age >= 0 && age < limitsThrottleMs(reader, now) - LIMITS_THROTTLE_SLACK_MS);
}

function wired(io: Io, now: string, deps: LimitsDeps) {
  return {
    fetch: deps.limitsFetch ?? fetch,
    readToken: deps.readClaudeToken ?? (() => readClaudeCodeToken({ env: io.env, now: Date.parse(now) })),
    ...(deps.limitsPause === undefined ? {} : { pause: deps.limitsPause }),
  };
}

/** The two plan fields of the profile file (or the injected reader); both null when there are none. */
function planTier(io: Io, deps: LimitsDeps): PlanProfile {
  if (deps.readPlanTier !== undefined) return deps.readPlanTier();
  return readPlanTier(deps.claudeJsonPath ?? join(io.env.HOME ?? homedir(), ".claude.json"));
}

/**
 * The plan stamped on a reading: a typed `limits.plan` is the name, origin `user`, and the profile file is not opened;
 * else the profile's two fields, origin `claude_code` when they name anything.
 */
export function planStamp(config: Config, io: Io, deps: LimitsDeps): PlanStamp {
  if (config.limits.plan !== null) return { tier: null, name: config.limits.plan, origin: "user" };
  const profile = planTier(io, deps);
  return { ...profile, origin: profile.tier === null && profile.name === null ? null : "claude_code" };
}

/** `plan: <name> (from Claude Code|set by you)`: the plan a reading would be stamped with now; "" when there is none. */
function planLine(stamp: PlanStamp): string {
  const name = stamp.name ?? stamp.tier;
  if (name === null) return "";
  return `plan: ${planShownName(name)} (${stamp.origin === "user" ? "set by you" : "from Claude Code"})\n`;
}

/** A window as `meter limits` names it: `5-hour`, `week`, `week · Fable`; an unknown key as it is. */
export function windowName(window: string): string {
  if (window === "five_hour") return "5-hour";
  if (window === "seven_day") return "week";
  // the scope is taken at any length here, unlike `modelScope`
  const scope = /^seven_day_([a-z0-9_]+)$/.exec(window)?.[1];
  return scope === undefined ? window : `week · ${scopeName(scope)}`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One run of the spool: prints a line only when it stored or skipped something. */
async function spoolStage(
  config: Config,
  store: Store,
  io: Io,
  deps: LimitsDeps,
  now: string,
): Promise<void> {
  let stamp: PlanStamp | undefined;
  const run = await ingestSpool(
    store,
    spoolDir(config.dbPath),
    () => {
      stamp ??= planStamp(config, io, deps);
      return stamp;
    },
    { now, ...(deps.spoolSettle === undefined ? {} : { settle: deps.spoolSettle }) },
  );
  if (run.stored === 0 && run.skipped === 0) return;
  io.out(
    `limits: status line: ${run.stored} stored${
      run.skipped === 0
        ? ""
        : `, ${plural(run.skipped, "line", "lines")} skipped (not the status line's shape)`
    }\n`,
  );
}

/** The system's error code after a reason, or nothing. */
const codeText = (code: string | undefined): string => (code === undefined ? "" : ` (${code})`);

/** One real run of the module against an open store. Returns the exit code of the stage (0, or 1 on a failure). */
export async function limitsStage(config: Config, store: Store, io: Io, deps: LimitsDeps): Promise<number> {
  if (!config.limits.enabled) return 0;
  const now = nowIso(io.env);
  mendSpool(config, io.env);
  await spoolStage(config, store, io, deps, now);
  if (!config.limits.oauthUsage) return 0;
  const minutes = throttled(store, now);
  if (minutes !== null) {
    io.out(`limits: fetched ${minutes} min ago, not asked again\n`);
    return 0;
  }
  recordLimitsAsked(store, now);
  const outcome = await fetchLimits(wired(io, now, deps));
  if (outcome.kind === "ok") {
    writeLimitSnapshot(store, now, outcome.windows, outcome.breakdown, planStamp(config, io, deps));
    io.out(`limits: ${limitsLine(outcome.windows)}\n`);
    if (outcome.breakdownSkipped > 0) {
      io.out(`limits: by product: ${outcome.breakdownSkipped} skipped (unexpected shape)\n`);
    }
    if (outcome.scopedSkipped > 0) {
      io.out(`limits: scoped limits: ${outcome.scopedSkipped} skipped (unexpected shape)\n`);
    }
    return 0;
  }
  if (outcome.kind === "expired") {
    recordLimitsProblem(store, TOKEN_EXPIRED, now);
    io.out(`limits: skipped: ${TOKEN_EXPIRED}\n`);
    return 0;
  }
  recordLimitsProblem(store, outcome.reason, now);
  io.err(`limits: ${outcome.reason}${codeText(outcome.code)}; the last figures are kept\n`);
  return 1;
}

/** The reason recorded when the stage itself threw (a store error, an answer object that broke): a fixed phrase, no error text. */
export const STAGE_FAILED = "stage failed";

/**
 * Records `stage failed` after the stage threw, so status.json and the menu show it like any other failure. Best effort: when
 * the store cannot be opened either, the run's own error line is all there is.
 */
export function recordStageFailure(config: Config, io: Io): void {
  try {
    const store = openStore(config.dbPath);
    try {
      recordLimitsProblem(store, STAGE_FAILED, nowIso(io.env));
    } finally {
      store.close();
    }
  } catch {
    // nothing more to record
  }
}

/** The spool a real run would read, for a dry run: nothing is renamed and no store is opened; nothing printed when empty. */
function spoolDryRunLine(config: Config, io: Io): void {
  const count = countSpool(spoolDir(config.dbPath), nowIso(io.env));
  if (count.readings === 0 && count.skipped === 0) return;
  io.out(
    `limits: would store ${plural(count.readings, "status-line reading", "status-line readings")}${
      count.skipped === 0 ? "" : ` (${plural(count.skipped, "line", "lines")} skipped)`
    }\n`,
  );
}

/** What a real run would do, for `sync --dry-run`: no Keychain read, no fetch. Prints nothing when the module is off. */
export function limitsDryRunLine(config: Config, io: Io): void {
  if (!config.limits.enabled) return;
  spoolDryRunLine(config, io);
  if (!config.limits.oauthUsage) return;
  const reader = openReader(config.dbPath);
  try {
    const minutes = throttled(reader, nowIso(io.env));
    io.out(
      minutes === null
        ? "limits: would ask the usage endpoint\n"
        : `limits: fetched ${minutes} min ago, would not ask again\n`,
    );
  } finally {
    reader?.close();
  }
}

const NOTHING_READ: LimitsState = { fetchedAt: null, windows: [], problem: null };

/**
 * The readings of the running windows: one line per window, one per grant (`given back: seven_day 66% → 19% at <local time>
 * (+47 pts)`), and how old the newest is. With `--json` the same as one object, the names of `limits` in status.json.
 */
function sayReadings(config: Config, reader: Reader | null, io: Io, json: boolean): void {
  const now = nowIso(io.env);
  const asked = { now, oauthUsage: config.limits.oauthUsage };
  const state =
    reader === null
      ? NOTHING_READ
      : withIdle(readLimitsNow(reader, config.timezone, asked), reader, config.timezone, asked);
  if (json) {
    io.out(`${JSON.stringify(state)}\n`);
    return;
  }
  if (state.fetchedAt === null) {
    io.out(
      "No current reading of your plan limits. Readings come from the status line of Claude Code (meter statusline install), or type one: meter limits record <percent> --resets <time>\n",
    );
    return;
  }
  // one decimal, so a fractional figure and the points given back agree (12.5% → 0%, +12.5 pts)
  const tenth = (n: number): number => Math.round(n * 10) / 10;
  const local = (iso: string): string => localTime(iso, config.timezone);
  for (const w of state.windows) {
    const reset = w.resetsAt === null ? "no reset time" : `resets ${local(w.resetsAt)}`;
    io.out(`${windowName(w.window)} ${tenth(w.utilization)}% used, ${reset}\n`);
  }
  for (const g of state.grants ?? []) {
    io.out(
      `given back: ${windowName(g.window)} ${tenth(g.beforePct)}% → ${tenth(g.afterPct)}% at ${local(g.at)} (+${tenth(g.beforePct - g.afterPct)} pts)\n`,
    );
  }
  io.out(`newest reading: ${ago(state.fetchedAt, now)}\n`);
}

// `meter limits`: one run of the module now (under the instance lock), the same as the stage of `meter sync`. `--dry-run`
// counts the spool, names the plan a reading would carry and, with `limits.oauthUsage`, asks the endpoint (the same throttle
// applies) and prints every parsed window; it stores nothing and creates no store. Both end with the readings there are;
// `--json` prints those alone, and its dry run asks nobody. Refused (exit 2) while `limits.enabled`
// is off; the Keychain is never read without `limits.oauthUsage`.
export function limitsCommand(deps: LimitsDeps = {}): Command {
  return {
    name: ["limits"],
    flags: {},
    zone: false,
    async run({ flags, config, io }) {
      if (!config.limits.enabled) {
        throw new ConfigError('limits: off; set "limits": {"enabled": true} in the config to use it');
      }
      const json = flags.json === true;
      const readings = (): void => {
        const reader = openReader(config.dbPath);
        try {
          sayReadings(config, reader, io, json);
        } finally {
          reader?.close();
        }
      };
      if (flags["dry-run"] === true) {
        if (json) {
          readings();
          return 0;
        }
        spoolDryRunLine(config, io);
        io.out(planLine(planStamp(config, io, deps)));
        if (!config.limits.oauthUsage) {
          readings();
          io.out("limits: dry run, nothing stored\n");
          return 0;
        }
        const now = nowIso(io.env);
        const reader = openReader(config.dbPath);
        let minutes: number | null;
        try {
          minutes = throttled(reader, now);
        } finally {
          reader?.close();
        }
        if (minutes !== null) {
          io.out(`limits: fetched ${minutes} min ago; a real run would not ask again\n`);
          return 0;
        }
        const outcome = await fetchLimits(wired(io, now, deps));
        if (outcome.kind === "expired") {
          io.out(`limits: skipped: ${TOKEN_EXPIRED}\n`);
          return 0;
        }
        if (outcome.kind === "failed") {
          io.err(`limits: ${outcome.reason}${codeText(outcome.code)}\n`);
          return 1;
        }
        for (const w of outcome.windows) {
          io.out(
            `${windowName(w.window)} ${Math.round(w.utilization)}% ${w.resetsAt === null ? "no reset time" : `resets ${w.resetsAt}`}\n`,
          );
        }
        if (outcome.breakdown !== null) {
          const { windowStartedAt, asOf, rows } = outcome.breakdown;
          io.out(`this week by product (since ${windowStartedAt}, as of ${asOf}):\n`);
          for (const r of rows) {
            io.out(
              `  ${r.displayName} ${Math.round(r.percent)}% of the week, ${Math.round(r.percentOfLimit)}% of the limit\n`,
            );
          }
        }
        if (outcome.breakdownSkipped > 0) {
          io.out(`by product: ${outcome.breakdownSkipped} skipped (unexpected shape)\n`);
        }
        if (outcome.scopedSkipped > 0) {
          io.out(`scoped limits: ${outcome.scopedSkipped} skipped (unexpected shape)\n`);
        }
        if (outcome.ignored > 0) {
          io.out(`${outcome.ignored} unknown ${outcome.ignored === 1 ? "key" : "keys"} ignored\n`);
        }
        io.out("limits: dry run, nothing stored\n");
        return 0;
      }
      try {
        return await withLock(
          INSTANCE_LOCK,
          async () => {
            const store = openStore(config.dbPath);
            try {
              const stage = json ? { ...io, out: () => {} } : io;
              const code = await limitsStage(config, store, stage, deps);
              sayReadings(config, store, io, json);
              return code;
            } finally {
              store.close();
            }
          },
          { dir: config.lockDir },
        );
      } catch (error) {
        if (error instanceof LockHeldError) {
          io.err(`limits: ${error.message}; another meter run is in progress\n`);
          return 1;
        }
        throw error;
      }
    },
  };
}

export const limits: Command = limitsCommand();

/** The windows a typed reading may name: the two main ones, or a scoped weekly one (`seven_day_<scope>`, as the parser makes). */
const RECORD_WINDOW = /^(seven_day|five_hour|seven_day_[a-z0-9_]{1,24})$/;

/** How far back `--at` may go: a week, the longest window. */
const RECORD_AT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** `limits record: <message>` on stderr, exit 2. */
function refuse(io: Io, message: string): number {
  io.err(`limits record: ${message}\n`);
  return 2;
}

// `meter limits record <pct> [--window seven_day|five_hour|seven_day_<scope>] [--at <ISO>] [--resets <ISO>] [--dry-run]`:
// a reading typed by hand, the last fallback of the source chain, source `manual`, at `--at` (default now; never in the
// future, at most 7 days back). Without `--resets` it takes the reset of the newest reading of its window whose reset is
// still ahead of the reading's time (a closed week must not swallow a new reading), else exit 2. Under the instance lock;
// `--dry-run` prints the reading and opens no store for writing (a missing store is not created).
export function limitsRecordCommand(deps: LimitsDeps = {}): Command {
  return {
    name: ["limits", "record"],
    flags: { window: "string", resets: "string", at: "string" },
    positionals: 1,
    zone: false,
    async run({ flags, args, config, io }) {
      if (!config.limits.enabled) {
        throw new ConfigError('limits record: off; set "limits": {"enabled": true} in the config to use it');
      }
      const given = args[0];
      if (given === undefined) return refuse(io, "give the percentage used, 0 to 100");
      const pct = /^\d+(\.\d+)?$/.test(given) ? Number(given) : Number.NaN;
      if (!(pct >= 0 && pct <= 100))
        return refuse(io, `unexpected argument "${given}": not a percentage from 0 to 100`);
      const window = typeof flags.window === "string" ? flags.window : "seven_day";
      if (!RECORD_WINDOW.test(window)) {
        return refuse(io, `--window must be seven_day, five_hour or seven_day_<scope>, got "${window}"`);
      }
      let typed: string | null = null;
      if (typeof flags.resets === "string") {
        const at = Date.parse(flags.resets);
        if (!Number.isFinite(at)) return refuse(io, `--resets "${flags.resets}" is not an ISO time`);
        typed = new Date(at).toISOString();
      }
      const now = nowIso(io.env);
      let at = now;
      if (typeof flags.at === "string") {
        const time = Date.parse(flags.at);
        if (!Number.isFinite(time)) return refuse(io, `--at "${flags.at}" is not an ISO time`);
        if (time > Date.parse(now)) return refuse(io, `--at "${flags.at}" is in the future`);
        if (Date.parse(now) - time > RECORD_AT_MAX_AGE_MS)
          return refuse(io, `--at "${flags.at}" is more than 7 days back`);
        at = new Date(time).toISOString();
      }
      const resetOf = (reader: Reader | null): string | null =>
        typed ?? (reader === null ? null : readNextReset(reader, window, at));
      const noReset = `no ${window} reading with a reset still ahead; pass --resets <ISO time>`;
      const say = (verb: string, resetsAt: string): void =>
        io.out(`limits: ${verb} ${window} ${pct}% (resets ${resetsAt})\n`);
      if (flags["dry-run"] === true) {
        const reader = typed === null ? openReader(config.dbPath) : null;
        let resetsAt: string | null;
        try {
          resetsAt = resetOf(reader);
        } finally {
          reader?.close();
        }
        if (resetsAt === null) return refuse(io, noReset);
        say("would record", resetsAt);
        return 0;
      }
      // no store and no reset given: nothing to read one from, and a refused command creates no store
      assertNotGone(config.dbPath);
      if (typed === null && !existsSync(config.dbPath)) return refuse(io, noReset);
      try {
        return await withLock(
          INSTANCE_LOCK,
          async () => {
            const store = openStore(config.dbPath);
            try {
              const resetsAt = resetOf(store);
              if (resetsAt === null) return refuse(io, noReset);
              writeLimitReadings(
                store,
                [{ at, window, utilization: pct, resetsAt, source: "manual" }],
                planStamp(config, io, deps),
              );
              say("recorded", resetsAt);
              return 0;
            } finally {
              store.close();
            }
          },
          { dir: config.lockDir },
        );
      } catch (error) {
        if (error instanceof LockHeldError) {
          io.err(`limits record: ${error.message}; another meter run is in progress\n`);
          return 1;
        }
        throw error;
      }
    },
  };
}

export const limitsRecord: Command = limitsRecordCommand();
