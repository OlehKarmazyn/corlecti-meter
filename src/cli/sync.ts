import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, uptime } from "node:os";
import { join, resolve } from "node:path";
import { ensurePricingVersion, pricingMovesByItself } from "../pricing/version.js";
import { nowIso } from "../rollup/clock.js";
import type { Exec } from "../secrets/index.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { gitGate } from "../sources/git-tools.js";
import { leftUnread, runIngest, settleNotUnderstood } from "../sources/ingest.js";
import { countSpool, spoolDir } from "../sources/limits/spool.js";
import {
  assertNotGone,
  isOldStore,
  noteDamage,
  refusedLately,
  saysDamaged,
  weeklyCopy,
  wouldCopyFirst,
} from "../store/backup.js";
import { compactStore } from "../store/compact.js";
import { openStore, pinTimezone, setMeta } from "../store/index.js";
import { type RunOutcome, writeLastRun } from "../store/last-run.js";
import { INSTANCE_LOCK, LockHeldError, lockState, withLock } from "../store/lock.js";
import {
  LAST_PUBLISH_ROUND_KEY,
  LAST_SYNC_KEY,
  readLastPublishRoundAt,
  readLastSyncAt,
} from "../store/rollup.js";
import { lookAt, openReader, writeBlockedFiles } from "../store/sources.js";
import { weeklySummaryCheck } from "../store/summary-check.js";
import { READ_BUSY } from "./dashboard.js";
import type { Command, CommandContext, Io } from "./index.js";
import { blockedWarning, nothingToRead } from "./ingest.js";
import { endpointDue, type LimitsDeps, limitsDryRunLine, limitsStage, recordStageFailure } from "./limits.js";
import { noLogsLine, wrongRootLine } from "./logs.js";
import { backNotices, cacheNotices, notifyStage, rememberTrouble, waitNotices } from "./notify.js";
import { pagePath, writePage } from "./page.js";
import {
  bringUpToDate,
  copySeams,
  disabledLine,
  fail,
  NO_TRANSCRIPTS_MESSAGE,
  NoIngestedStoreError,
  type PublishRun,
  printReport,
  publishInner,
  REPUBLISH_NOTICE,
  refuseFrom,
  type SinkDeps,
  sayCopy,
  selectTargets,
  tablesVerdict,
  targetIo,
  WITHHELD,
} from "./publish.js";
import { addResults, ingestRemotes, pullRemotes, type RemoteDeps } from "./remotes.js";
import { refreshLimits, statusCommand } from "./status.js";
import { type NamedWait, tryLookForWaits, type Waiting } from "./waiting.js";

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

interface IngestOutcome {
  ok: boolean;
  /** transcript files the ingest read; null when no ingest ran (source disabled, root not a directory) */
  files: number | null;
  /** the stage was refused before any work (bad root): exit 2 like `meter ingest`, not 1 */
  refused?: boolean;
}

/**
 * The price half of an ingest, for a run with nothing to read. On a Mac without Claude Code yet it makes the store too, so the
 * status stage can write the menu bar's file instead of refusing an unstamped store.
 */
function stampStore(config: CommandContext["config"]): void {
  const store = openStore(config.dbPath);
  try {
    ensurePricingVersion(store);
  } finally {
    store.close();
  }
}

// The ingest stage of `sync`. It is the body of `meter ingest` without its lock (the lock is not re-entrant and `sync`
// holds it around all three stages); the two are kept in step by the tests of both.
function ingestStage(
  { flags, config, io }: CommandContext,
  dryRun: boolean,
  deps: RemoteDeps,
): IngestOutcome {
  const startedAt = nowIso(io.env);
  const root = resolve(typeof flags.root === "string" ? flags.root : config.claudeDir);
  if (!config.sources.claudeCode.enabled && flags.root === undefined) {
    // the prices are the ingest's to take: a scheduled run would ask for a full sync at every tick until they are taken
    if (!dryRun && existsSync(config.dbPath)) stampStore(config);
    io.out("ingest: source disabled, nothing to read\n");
    return { ok: true, files: null };
  }
  if (!isDirectory(root)) {
    if (flags.root === undefined) {
      io.err(noLogsLine(config.claudeDir));
      if (!dryRun) stampStore(config);
    } else io.err(`ingest: ${root} is not a directory\n`);
    return { ok: false, files: null, refused: true };
  }
  const wrongRoot = flags.root === undefined ? null : wrongRootLine(root);
  if (wrongRoot !== null) {
    io.err(wrongRoot);
    return { ok: false, files: null, refused: true };
  }
  const mayRunGit = gitGate(io.gitTools);
  const source = createClaudeCodeSource({ mayRunGit });
  let summary: ReturnType<typeof runIngest>;
  let pulled = true;
  if (dryRun) {
    const reader = openReader(config.dbPath);
    try {
      summary = addResults(
        runIngest(source, root, { reader, writer: null }),
        ingestRemotes(config, { reader, writer: null }, mayRunGit),
      );
    } finally {
      reader?.close();
    }
  } else {
    const store = openStore(config.dbPath);
    try {
      ensurePricingVersion(store);
      pinTimezone(store, config.timezone);
      if (flags["no-remotes"] !== true) pulled = pullRemotes(config, store, io, startedAt, deps.pull);
      // this computer first: a request seen on both hosts keeps the host of its first writer
      const local = runIngest(source, root, { reader: store, writer: store });
      const remotes = ingestRemotes(config, { reader: store, writer: store }, mayRunGit);
      summary = addResults(local, remotes);
      if (remotes.length > 0) writeBlockedFiles(store, leftUnread(summary));
      settleNotUnderstood(store, source, summary, startedAt);
      if (leftUnread(summary) === 0) {
        setMeta(store, "last_ingest_at", startedAt);
      }
      const mended = weeklySummaryCheck(store, startedAt);
      if (mended !== 0) {
        io.out(
          `summary: ${mended} rows of the totals did not agree with the requests and were made again; please report it\n`,
        );
      }
    } finally {
      store.close();
    }
  }
  if (nothingToRead(root, config, summary)) io.out(noLogsLine(root));
  else
    io.out(
      `ingest: ${dryRun ? "dry run: " : ""}${summary.files} files read, requests inserted ${summary.inserted}, updated ${summary.updated}, ${summary.skippedLines} lines skipped\n`,
    );
  for (const path of summary.unreadable)
    io.err(`ingest: could not read ${path}; it will be tried again next run\n`);
  if (summary.blocked > 0) io.err(blockedWarning(summary.blocked));
  return { ok: leftUnread(summary) === 0 && pulled, files: summary.files };
}

/**
 * The outcome of one target goes into the store (`status` reads it from there), inside the lock and before the status stage.
 * Without a store file there is no row: a refusal must not create a store. Returns the exit code of the write itself.
 */
function recordRun(config: CommandContext["config"], io: Io, target: string, outcome: RunOutcome): number {
  if (!existsSync(config.dbPath)) return 0;
  try {
    const store = openStore(config.dbPath);
    try {
      writeLastRun(store, target, { at: nowIso(io.env), outcome });
    } finally {
      store.close();
    }
    return 0;
  } catch (error) {
    return fail(io, "last run", error);
  }
}

/** A full sync counts as due this much before a whole interval has passed, so a tick a little early does not wait a tick more. */
export const DUE_SLACK_MS = 60 * 1000;

/** The file "Sync now" in the menu bar leaves beside the lock before it starts the job: the next run is the full sync. */
export const SYNC_REQUEST_FILE = "sync-now";

/**
 * Seconds after boot during which the scheduled job does not start a full sync on its own: at login it would run beside every
 * other app starting up. The next tick (five minutes on) does it; "Sync now" and the first read of all are never held back.
 */
export const BOOT_SETTLE_S = 180;

/** What the scheduled job asks the machine, injectable for tests. */
export interface SyncDeps {
  /** seconds since boot; `os.uptime` by default */
  uptimeSeconds?: () => number;
  /** shows the notices and asks which sessions run; absent (a test): no notice is given and nobody looks */
  exec?: Exec;
}

/**
 * Whether the scheduled job runs the full sync now: asked for from the menu bar, or no store yet; else not in the first
 * `BOOT_SETTLE_S` after boot; else prices the next ingest takes by itself, no full sync yet, the newest one an interval old, or a store that cannot be read (the full sync then
 * names the error).
 */
export function fullSyncDue(
  config: CommandContext["config"],
  now: string,
  uptimeS: number = uptime(),
): boolean {
  if (existsSync(join(config.lockDir, SYNC_REQUEST_FILE))) return true;
  const settling = uptimeS < BOOT_SETTLE_S;
  let last: string | null;
  try {
    const reader = openReader(config.dbPath);
    // the first read of all is not held back: `setup` has just promised it, on a Mac that may be fresh from a restart
    if (reader === null) return true;
    if (settling) {
      reader.close();
      return false;
    }
    try {
      // an updated meter with new models in its price table: until an ingest takes them, no cost can be read
      if (pricingMovesByItself(reader)) return true;
      last = readLastSyncAt(reader);
    } finally {
      reader.close();
    }
  } catch {
    return !settling;
  }
  return elapsed(last, now, config.service.intervalSeconds);
}

/** Whether `seconds` have passed since `last`; an unreadable time or one from the future (the clock was set back) counts as passed, so the job cannot stall on it. */
function elapsed(last: string | null, now: string, seconds: number): boolean {
  if (last === null) return true;
  const age = Date.parse(now) - Date.parse(last);
  return !Number.isFinite(age) || age < 0 || age >= seconds * 1000 - DUE_SLACK_MS;
}

/** Whether a scheduled full sync publishes too: once per `service.publishSeconds`, a store that cannot be read included. */
function publishDue(config: CommandContext["config"], now: string): boolean {
  try {
    const reader = openReader(config.dbPath);
    try {
      return reader === null || elapsed(readLastPublishRoundAt(reader), now, config.service.publishSeconds);
    } finally {
      reader?.close();
    }
  } catch {
    return true;
  }
}

/** `--config` for the status stage: the file names the config it was made from. */
const configFlag = ({ flags }: CommandContext): CommandContext["flags"] =>
  flags.config === undefined ? {} : { config: flags.config };

/** One time into the store's `meta`, when there is a store; the exit code of the write. */
function stampTime(config: CommandContext["config"], io: Io, key: string, at: string): number {
  if (!existsSync(config.dbPath)) return 0;
  try {
    const store = openStore(config.dbPath);
    try {
      setMeta(store, key, at);
    } finally {
      store.close();
    }
    return 0;
  } catch (error) {
    return fail(io, "sync", error);
  }
}

/**
 * Why a notice about a waiting session would not come, for the person who asked for one; null: it would. At least as many
 * sessions that cannot be read as ones that can is a format this version does not know; fewer may be files left behind.
 */
function untoldReason(seen: Waiting): string | null {
  if (!seen.told) return seen.reason;
  if (seen.notTold === 0 || seen.notTold < seen.live) return null;
  return `This version of Meter cannot read ${seen.notTold} of ${seen.live + seen.notTold} running sessions of Claude Code.`;
}

/**
 * Which sessions wait now, and the notices that are due about them. The list is empty when nobody waits or it cannot be told;
 * `problem` then says why (a Mac without Claude Code's folder is none). A look that fails is no failure of the run.
 */
async function waitsStage(
  { config, io }: CommandContext,
  exec: Exec | undefined,
): Promise<{ waits: NamedWait[]; told: boolean; problem: string | null }> {
  const seen = await tryLookForWaits({
    config,
    io,
    exec,
    read: (use) => lookAt(config.dbPath, use),
    now: nowIso(io.env),
  });
  if (seen === null || exec === undefined) return { waits: [], told: false, problem: null };
  const { asleepMinutes, cacheExpires } = config.notify;
  const untold = asleepMinutes === null && !cacheExpires ? null : untoldReason(seen);
  rememberTrouble(config.dbPath, "look", untold, nowIso(io.env));
  if (!seen.told) return { waits: [], told: false, problem: seen.noFolder ? null : seen.reason };
  await waitNotices(config, io, exec, seen.waits);
  await cacheNotices(config, io, exec, seen.sessions);
  return { waits: seen.waits, told: true, problem: null };
}

/** Whether the menu's file has these waits already; one that is missing or cannot be read has none. */
function menuHas(statusPath: string, waits: readonly NamedWait[]): boolean {
  const print = (list: readonly { project: unknown; kind: unknown; since: unknown }[]): string =>
    JSON.stringify(list.map(({ project, kind, since }) => [project, kind, since]));
  let before = "[]";
  try {
    before = print(JSON.parse(readFileSync(statusPath, "utf8")).waiting?.sessions ?? []);
  } catch {
    // none
  }
  return before === print(waits);
}

/** Whether there are limits to read between two full syncs: a status-line reading in the spool, or an endpoint no longer throttled. */
function limitsDue(config: CommandContext["config"], now: string): boolean {
  if (!config.limits.enabled) return false;
  if (countSpool(spoolDir(config.dbPath), now).readings > 0) return true;
  if (!config.limits.oauthUsage) return false;
  const reader = openReader(config.dbPath);
  try {
    return endpointDue(reader, now);
  } finally {
    reader?.close();
  }
}

/**
 * The scheduled job between two full syncs: the limits stage when there is something to read, then the look at the sessions
 * that wait. The status stage runs when limits were read or that list is another than the menu's file has. Else it prints and
 * writes nothing, so a tick every few minutes leaves the job log as it was.
 */
async function betweenSyncs(
  ctx: CommandContext,
  deps: LimitsDeps & SyncDeps,
  status: Command,
): Promise<number> {
  const { config, io } = ctx;
  const startedAt = nowIso(io.env);
  const runStart = Date.now();
  let code = 0;
  const readsLimits = limitsDue(config, startedAt);
  if (readsLimits) {
    try {
      const store = openStore(config.dbPath);
      try {
        code = await limitsStage(config, store, io, deps);
        await notifyStage(config, store, io, deps.exec);
      } finally {
        store.close();
      }
    } catch (error) {
      code = Math.max(code, fail(io, "limits", error));
      recordStageFailure(config, io);
    }
  }
  await backNotices(config, io, deps.exec);
  const { waits, told } = await waitsStage(ctx, deps.exec);
  if (!readsLimits && (deps.exec === undefined || menuHas(config.statusPath, waits))) return 0;
  try {
    const statusCode = refreshLimits(ctx, told ? waits : null)
      ? 0
      : await status.run({ ...ctx, flags: { ...configFlag(ctx), "dry-run": false } });
    if (statusCode !== undefined && statusCode !== 0) code = Math.max(code, statusCode);
  } catch (error) {
    code = Math.max(code, fail(io, "status", error));
  }
  io.out(
    `sync: ${readsLimits ? "limits" : "sessions"} only, started ${startedAt}, took ${((Date.now() - runStart) / 1000).toFixed(1)} s\n`,
  );
  return code;
}

/** The last stage of a full sync: the weekly copy of the history, when one is due. The exit code of the stage. */
function copyStage(
  { config, io }: CommandContext,
  run: { dryRun: boolean; patient: boolean },
  deps: SinkDeps,
): number {
  const result = weeklyCopy(config.dbPath, run, copySeams(io, deps));
  if (result.state === "made") sayCopy(io, result.copy);
  if (result.state === "would copy") io.out(`would copy the history to ${result.path}\n`);
  if (result.state !== "failed") return 0;
  const stays =
    result.copyStays === null
      ? "whether a good copy is there cannot be told"
      : result.copyStays
        ? "the last good copy stays"
        : "there is no copy yet";
  io.err(`copy of the history: ${result.reason}; ${stays}\n`);
  return 1;
}

// `meter sync` = ingest + limits (when `limits.enabled`) + the local page + publish + status + the weekly copy of the history, in that order, under ONE instance lock (a dry run takes none and writes
// nothing). The limits stage ends with the notices that are due (`limits.notify`), and after it a real run says that a used-up
// limit is back, looks which sessions have waited for long (`notify.asleepMinutes`) and whose cache expires
// (`notify.cacheExpires`), and gives those notices. The ingest runs once; the publish stage goes to every target in config order (`--target <name>`: one), and
// one target failing does not stop the next. A failing stage does not stop the next: the menu bar's status.json is
// refreshed even when the map is unreachable. Without a board id (a single `publish` object that names none) the publish
// stage is skipped with one notice (local-only use); `--no-publish` skips it, and so does `--scheduled` until
// `service.publishSeconds` have passed since the last round. Before any stage: a store that is gone while copies of it are there
// ends the run, and a store of an older format is copied and brought up to date (`bringUpToDate`), or ends it too. Exit 0 only when every stage that ran succeeded.
export function syncCommand(deps: SinkDeps & RemoteDeps & LimitsDeps & SyncDeps = {}): Command {
  const status = statusCommand(deps);
  return {
    name: ["sync"],
    flags: {
      root: "string",
      from: "string",
      target: "string",
      "no-remotes": "boolean",
      "no-publish": "boolean",
      scheduled: "boolean",
    },
    retired: ["from"],
    // the background job: after an update it may be the older copy for a while
    lenient: (flags) => flags.scheduled === true,
    async run(ctx) {
      const { flags, config, io } = ctx;
      const dryRun = flags["dry-run"] === true;
      refuseFrom(flags.from);
      const publishRun: PublishRun = { force: false, dryRun };
      const targets = selectTargets(config, flags.target);
      assertNotGone(config.dbPath);
      // The job log has no clock of its own: the last line says when the run started and where its time went.
      const startedAt = nowIso(io.env);
      const took: string[] = [];
      const timed = (label: string, since: number): void => {
        took.push(`${label} ${((Date.now() - since) / 1000).toFixed(1)} s`);
      };
      const runStart = Date.now();
      const asked = existsSync(join(config.lockDir, SYNC_REQUEST_FILE));
      const publishing =
        flags["no-publish"] !== true &&
        (flags.scheduled !== true || dryRun || asked || publishDue(config, startedAt));
      // the job itself, not a person who clicked "Sync now"
      const patient = flags.scheduled === true && !asked;
      const stages = async (): Promise<number> => {
        let code = 0;
        let damaged = false;
        const failed = (label: string, error: unknown): number => {
          damaged ||= saysDamaged(error);
          return fail(io, label, error);
        };
        const first = dryRun ? wouldCopyFirst(config.dbPath, copySeams(io, deps)) : null;
        if (first !== null) io.out(`would copy the history to ${first}\n`);
        // a request from the menu bar is answered by this run (a click from now on asks for the next one)
        if (!dryRun) rmSync(join(config.lockDir, SYNC_REQUEST_FILE), { force: true });
        // a dry run on a store the real run would fill first: there is nothing to publish or report yet
        let ingestPending = false;
        let ingest: IngestOutcome = { ok: false, files: null };
        const ingestStart = Date.now();
        try {
          ingest = ingestStage(ctx, dryRun, deps);
          if (!ingest.ok) code = ingest.refused === true ? 2 : 1;
        } catch (error) {
          code = Math.max(code, failed("ingest", error));
        }
        timed("ingest", ingestStart);
        // everything after the ingest reads the totals, which a history of an older format has only once a real run made them
        if (dryRun && isOldStore(config.dbPath)) {
          io.out("would bring the history to the new format first; what follows can be told after that\n");
          return code;
        }
        // the scheduled job's clock: a full sync started now (a refused ingest that made no store sets nothing)
        if (!dryRun) code = Math.max(code, stampTime(config, io, LAST_SYNC_KEY, startedAt));
        // the limits module (config `limits`): off, this prints nothing and adds no timing, so the run reads as before
        if (config.limits.enabled) {
          const limitsStart = Date.now();
          try {
            if (dryRun) limitsDryRunLine(config, io);
            else {
              const store = openStore(config.dbPath);
              try {
                code = Math.max(code, await limitsStage(config, store, io, deps));
                await notifyStage(config, store, io, deps.exec);
              } finally {
                store.close();
              }
            }
          } catch (error) {
            code = Math.max(code, failed("limits", error));
            if (!dryRun) recordStageFailure(config, io);
          }
          timed("limits", limitsStart);
        }
        if (!dryRun) {
          await backNotices(config, io, deps.exec);
          const { problem } = await waitsStage(ctx, deps.exec);
          if (problem !== null) io.err(`waiting: ${problem}\n`);
        }
        // the page before the boards: whoever waits for it does not wait for the network
        const out = pagePath(config);
        if (dryRun) io.out(`would write ${out}\n`);
        else {
          const pageStart = Date.now();
          try {
            writePage(config, io, io.env.HOME || homedir(), out, runStart);
          } catch (error) {
            code = Math.max(code, failed("dashboard", error));
          }
          timed("page", pageStart);
        }
        if (config.unknownSettings !== undefined) {
          // no round is counted: once the key is known or gone, the next full sync publishes
          for (const sentence of config.unknownSettings) io.err(`sync: ${sentence}\n`);
          io.err(`sync: ${WITHHELD}\n`);
        } else if (!publishing) {
          // the boards have their own, slower rhythm
        } else if (
          config.targets.length === 1 &&
          targets[0]?.kind === "corlecti-map" &&
          targets[0]?.boardId === null
        ) {
          // publishing is not configured: local-only use is legitimate, and a launchd job must not report failure
          io.out("publish skipped: no board configured\n");
        } else {
          // the round counts from its start, whatever comes of it: a board that refuses is not asked again at every reading
          if (!dryRun && flags.target === undefined) {
            code = Math.max(code, stampTime(config, io, LAST_PUBLISH_ROUND_KEY, startedAt));
          }
          for (const target of targets) {
            const publishStart = Date.now();
            const say = targetIo(io, config, target);
            if (!target.enabled) {
              // no lastRun: `meter status` writes null for a disabled target, so an old red run does not hold the menu red
              say.out(disabledLine(target));
              continue;
            }
            let outcome: RunOutcome = "ok";
            try {
              const result = await publishInner({ config, io, target }, deps, publishRun);
              printReport(io, result, { dryRun, json: false, config, target });
              if (result.republishPending) say.err(REPUBLISH_NOTICE);
              if (result.report.refused.length > 0) {
                code = Math.max(code, 1);
                outcome = "refused";
              }
              const tables = tablesVerdict(result);
              if (tables !== null) {
                code = Math.max(code, tables.code);
                if (tables.outcome === "failed" || outcome === "ok") outcome = tables.outcome;
              }
            } catch (error) {
              if (
                dryRun &&
                error instanceof NoIngestedStoreError &&
                ingest.files !== null &&
                ingest.files > 0
              ) {
                // the real run ingests first and then publishes: a dry run that would read transcripts must not refuse
                // what the real run would do. Whether the board is initialised cannot be told without a store; every
                // target would say the same, so it is said once.
                ingestPending = true;
                io.out("would ingest\n");
                io.out(
                  "publish not planned: no ingested store yet (dry run; whether the board is initialised is not checked)\n",
                );
                break;
              }
              // `fail` says 2 for a refusal (no key, no board, not https, a guard) and 1 for anything else: the menu shows the same
              const refusal =
                dryRun && error instanceof NoIngestedStoreError && ingest.files === 0
                  ? // the real ingest would create the store and read nothing: the real publish stage refuses it as empty
                    fail(say, "publish", new NoIngestedStoreError(NO_TRANSCRIPTS_MESSAGE))
                  : fail(say, "publish", error);
              code = Math.max(code, refusal);
              outcome = refusal === 2 ? "refused" : "failed";
            }
            if (!dryRun) code = Math.max(code, recordRun(config, io, target.name, outcome));
            timed(config.targets.length > 1 ? `publish ${target.name}` : "publish", publishStart);
          }
        }
        if (ingestPending) return code;
        const statusStart = Date.now();
        try {
          const statusCode = await status.run({ ...ctx, flags: { ...configFlag(ctx), "dry-run": dryRun } });
          if (statusCode !== undefined && statusCode !== 0) code = Math.max(code, statusCode);
        } catch (error) {
          code = Math.max(code, failed("status", error));
        }
        timed("status", statusStart);
        if (damaged && !dryRun) noteDamage(config.dbPath, startedAt);
        // before the copy, which would else carry the free pages
        if (!dryRun) compactStore(config.dbPath);
        code = Math.max(code, copyStage(ctx, { dryRun, patient }, deps));
        io.out(
          `sync: started ${startedAt}, took ${((Date.now() - runStart) / 1000).toFixed(1)} s: ${took.join(" · ")}\n`,
        );
        return code;
      };
      // `--scheduled` (the launchd job, every few minutes): the full sync once per `service.intervalSeconds`, else the limits
      // and the waiting sessions. A dry run is always the full one.
      const work =
        flags.scheduled === true &&
        !dryRun &&
        !fullSyncDue(config, startedAt, (deps.uptimeSeconds ?? uptime)())
          ? () => betweenSyncs(ctx, deps, status)
          : stages;
      // the change of format was refused within the hour: that line stays the last one of the log, where the menu reads it
      if (patient && !dryRun && refusedLately(config.dbPath, startedAt)) return 1;
      const upToDateFirst = async (): Promise<number> => {
        const refused = bringUpToDate(ctx, "sync", deps);
        if (refused === null) return work();
        // "Sync now" has its answer: one attempt, not one at every tick
        rmSync(join(config.lockDir, SYNC_REQUEST_FILE), { force: true });
        return refused;
      };
      try {
        return dryRun
          ? await stages()
          : await withLock(INSTANCE_LOCK, upToDateFirst, { dir: config.lockDir });
      } catch (error) {
        if (error instanceof LockHeldError) {
          io.err(`sync: ${error.message}; another meter run is in progress\n`);
          return 1;
        }
        throw error;
      }
    },
  };
}

export const sync: Command = syncCommand();

/** The reading behind `Open dashboard`: a sync of this Mac's logs that publishes nothing and copies no other computer. */
export async function readForPage(ctx: CommandContext, command: Command = sync): Promise<number> {
  if (lockState(ctx.config.lockDir, INSTANCE_LOCK) === "held") return READ_BUSY;
  const code = await command.run({
    ...ctx,
    flags: { "no-publish": true, "no-remotes": true, "dry-run": false },
  });
  return code ?? 0;
}
