import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { type Config, ConfigError, type PublishTarget } from "../config/index.js";
import { mapTargets } from "../config/schema.js";
import { nowIso } from "../rollup/clock.js";
import { KeyError, readKey, storeKeyCommand } from "../secrets/index.js";
import { createClient, type FetchLike, type McpClient, SinkRefusal } from "../sinks/corlecti-map/client.js";
import { collectPeriods } from "../sinks/corlecti-map/collect.js";
import { createMapTargetSink } from "../sinks/corlecti-map/sink.js";
import { createFileSink } from "../sinks/file/index.js";
import type { Sink, SinkInput, SinkResult, SlotReport, TablesReport } from "../sinks/types.js";
import {
  assertNotGone,
  type CopySeams,
  isOldStore,
  type MadeCopy,
  removeLeftovers,
  sizeText,
} from "../store/backup.js";
import { openStore, type Store } from "../store/index.js";
import type { RunOutcome } from "../store/last-run.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import { hasIngestedFiles, openReader, type Reader } from "../store/sources.js";
import { readRepublishPending } from "../store/sync-state.js";
import { collectTables, namesOneHost } from "../tables/table-collect.js";
import { shrinkCommand } from "../tables/table-plan.js";
import type { Command, Io } from "./index.js";
import { whileUpdating } from "./older-store.js";
import { listedSharedNames, type SharedName } from "./projects.js";

/** What the sink commands need from the outside; tests inject both, production leaves them out. */
export interface SinkDeps {
  fetch?: FetchLike;
  /** the key of one publish target (`account` = the target's name); production reads the Keychain item `-a account` */
  readKey?: (env: Record<string, string | undefined>, account: string) => Promise<string | null>;
  /** the data-table client's waits and jitter, injected by tests */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** the copies of the history: the free space, the copying step */
  backup?: CopySeams;
}

export interface PublishRun {
  force: boolean;
  dryRun: boolean;
  /** the data tables: let a settings change lower what the tables hold (`publish --allow-shrink`) */
  allowShrink?: boolean;
  /** dry runs only: plan the publish at the embedded prices although the store has not been repriced yet */
  assumeEmbeddedPrices?: boolean;
}

/**
 * What one target's run did: the sink's result (`report`, `tables`: null when the table path did not run, `calls` made
 * against the map), plus what the CLI reads from the store around it.
 */
export type PublishResult = SinkResult & {
  /** meta.republish_pending was set when the run ended (a Map target only: a `file` target holds no history to rewrite) */
  republishPending: boolean;
  /** the display names this target lists that more than one project root carries: published summed (it is by name) */
  sharedRoots: SharedName[];
};

/** `--from` is gone with the month blocks: said once, with the way out, before any request. */
export const FROM_REFUSAL =
  "--from is no longer used: the current and the previous month are written on every publish and the data tables always hold every day; drop the flag (a zone change needs `meter publish --allow-shrink`)";

/** Refuses a `--from` of any value (a ConfigError, exit 2) so a script that still passes it does not believe it did something. */
export function refuseFrom(value: string | boolean | undefined): void {
  if (value !== undefined) throw new ConfigError(FROM_REFUSAL);
}

/** Said when the store holds no ingested transcript: running `meter ingest` again does not change it. */
export const NO_TRANSCRIPTS_MESSAGE =
  "no transcripts ingested yet (is the projects folder empty, missing or unreadable?)";

/** Said by a run that went on without a key of the config it does not know: the key may be there to hold something back. */
export const WITHHELD =
  "nothing is published while the settings file has a key this copy of Meter does not know. After an update run `meter install`; if it is a typing error, correct config.json";

/** The store file is missing or no ingest ever recorded a file in it. A dry `sync` reads this as "the ingest would come first". */
export class NoIngestedStoreError extends SinkRefusal {}

/** What a Map publish needs before it may touch anything: the board and a client holding the key. */
export interface PreparedPublish {
  boardId: string;
  client: McpClient;
}

/** What any target needs before it may touch anything: a Map target's board and client; nothing more for a `file` target. */
export type PreparedTarget = ({ kind: "corlecti-map" } & PreparedPublish) | { kind: "file" };

/** The key of one target: from the test seam when it is injected, else `CORLECTI_MAP_KEY` / the Keychain item of the target. */
function readTargetKey(
  ctx: { config: Config; io: Io; target: PublishTarget },
  deps: SinkDeps,
): Promise<string | null> {
  const { config, io, target } = ctx;
  const read =
    deps.readKey ?? ((env, account) => readKey({ env, account, targetCount: mapTargets(config).length }));
  return read(io.env, target.name);
}

/**
 * Refuses (SinkRefusal, no request made) without a board id, a key, an https URL (a Map target), with a `dir` that is not a
 * folder (a `file` target), without a store file, or with a store that was never ingested (no source file recorded):
 * publishing an empty store would zero the live board. `reprice --publish` calls it before it moves any price, so a refusal
 * changes nothing (and creates no store).
 */
export async function prepareTarget(
  ctx: { config: Config; io: Io; target: PublishTarget },
  deps: SinkDeps,
): Promise<PreparedTarget> {
  if (ctx.config.unknownSettings !== undefined) throw new ConfigError(WITHHELD);
  const prepared = ctx.target.kind === "file" ? prepareFile(ctx.target) : await prepareMap(ctx, deps);
  const { config } = ctx;
  const reader = openReader(config.dbPath);
  if (reader === null)
    throw new NoIngestedStoreError(`no store at ${config.dbPath}; run \`meter ingest\` first`);
  try {
    if (!hasIngestedFiles(reader)) {
      throw new NoIngestedStoreError(NO_TRANSCRIPTS_MESSAGE);
    }
  } finally {
    reader.close();
  }
  return prepared;
}

/** `prepareTarget` of a Map target, typed as one (a `file` target is refused: it has no board). */
export async function preparePublish(
  ctx: { config: Config; io: Io; target: PublishTarget },
  deps: SinkDeps,
): Promise<PreparedPublish> {
  const prepared = await prepareTarget(ctx, deps);
  if (prepared.kind !== "corlecti-map")
    throw new SinkRefusal(`target ${ctx.target.name} is a file target: it has no board`);
  return prepared;
}

/** A `file` target: its `dir` is a folder, or missing (the sink creates it). */
function prepareFile(target: PublishTarget): PreparedTarget {
  const dir = target.dir;
  if (dir === null) throw new SinkRefusal("no dir: a file target needs publish dir in config.json");
  if (existsSync(dir) && !statSync(dir).isDirectory()) {
    throw new SinkRefusal(`${dir} is not a folder: a file target writes its tables into a folder`);
  }
  return { kind: "file" };
}

/** A Map target: the board, the key, and a client bound to that board (an https URL). */
async function prepareMap(
  ctx: { config: Config; io: Io; target: PublishTarget },
  deps: SinkDeps,
): Promise<PreparedTarget> {
  const { target } = ctx;
  const boardId = target.boardId;
  if (boardId === null) {
    throw new SinkRefusal(
      "no board id: put publish.boardId in config.json (`meter map init` prints the line)",
    );
  }
  const key = await readTargetKey(ctx, deps);
  if (key === null) {
    throw new SinkRefusal(
      `no Map key: set CORLECTI_MAP_KEY, or seat it in the Keychain with: ${storeKeyCommand(target.name)}`,
    );
  }
  const client = createClient({
    url: target.url,
    key,
    allowedBoards: [boardId],
    fetch: deps.fetch,
  });
  return { kind: "corlecti-map", boardId, client };
}

/**
 * The one place a target meets its sink: one `case` per kind of target. A new kind is a new value in `TARGET_KINDS`
 * (`config/schema.ts`) and a `case` here; `never` makes the compiler list a kind without one.
 */
export function sinkFor(
  target: PublishTarget,
  prepared: PreparedTarget,
  ctx: { config: Config; reader: Reader; store: Store | null; now: string },
  deps: SinkDeps,
): Sink {
  const { config, reader, store, now } = ctx;
  switch (target.kind) {
    case "corlecti-map": {
      if (prepared.kind !== "corlecti-map")
        throw new Error(`target ${target.name}: prepared for another kind`);
      return createMapTargetSink({
        client: prepared.client,
        boardId: prepared.boardId,
        reader,
        store,
        timezone: config.timezone,
        now,
        shrinkCommand: shrinkCommand(config.targets.length > 1 ? target.name : null),
        sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
        random: deps.random ?? Math.random,
      });
    }
    case "file":
      return createFileSink({ dir: target.dir as string, timezone: config.timezone, now });
    default: {
      const unknown: never = target.kind;
      throw new Error(`no sink for target kind ${String(unknown)}`);
    }
  }
}

/**
 * Publish once: refuse (before any request) without a board id, a key or an https URL; roll the store up; publish.
 * Lock-free: `publish` and `sync` hold the instance lock around it. A dry run reads the store and the board and sends
 * no write. `prepared` is a preflight the caller already did.
 */
export async function publishInner(
  ctx: { config: Config; io: Io; target: PublishTarget },
  deps: SinkDeps,
  run: PublishRun,
  prepared?: PreparedTarget,
): Promise<PublishResult> {
  const { config, io, target } = ctx;
  const ready = prepared ?? (await prepareTarget(ctx, deps));

  const now = nowIso(io.env);
  const home = io.env.HOME || homedir();
  const store = run.dryRun ? null : openStore(config.dbPath);
  const reader = store ?? openReader(config.dbPath);
  if (reader === null) throw new SinkRefusal(`no store at ${config.dbPath}; run \`meter ingest\` first`);
  try {
    // The host label of this target (else the global one) is what its rows and sources say
    const labelled = { ...config, hostLabel: target.hostLabel ?? config.hostLabel };
    const read = { now, home, assumeEmbeddedPrices: run.dryRun && run.assumeEmbeddedPrices === true };
    // one input for every kind: the same rows reach a Map board and a folder (the tables' gates live in `collectTables`)
    const input: SinkInput = {
      target,
      records: () => collectPeriods(reader, labelled, { ...read, oneHost: namesOneHost(target) }),
      tables: () => collectTables(reader, labelled, target, read),
    };
    const sink = sinkFor(target, ready, { config, reader, store, now }, deps);
    const result = await sink.publish(input, {
      dryRun: run.dryRun,
      force: run.force,
      allowShrink: run.allowShrink === true,
    });
    return {
      ...result,
      republishPending: target.kind === "corlecti-map" && readRepublishPending(reader) !== null,
      sharedRoots: listedSharedNames(
        reader,
        { aliases: config.aliases, groups: config.groups },
        target.projects,
        home,
      ),
    };
  } finally {
    reader.close();
  }
}

/**
 * The machine-readable form of a run, the same keys for a plan and a result. With several targets configured it starts with
 * `target` (the name); with one it is exactly what it always was.
 */
export function reportObject(
  result: PublishResult,
  dryRun: boolean,
  target: string | null = null,
): Record<string, unknown> {
  const { report, calls } = result;
  return {
    ...(target === null ? {} : { target }),
    calls,
    dryRun,
    unchanged: report.unchanged,
    warnings: report.warnings,
    refused: report.refused.map((r) => ({ title: r.title, reason: r.reason })),
    writes: report.writes.map((w) => ({ action: w.action, title: w.title })),
    ...(result.tables === null
      ? {}
      : {
          tables: result.tables.slots.map((slot) => ({
            slot: slot.slot,
            title: slot.title,
            added: slot.added,
            changed: slot.changed,
            unchanged: slot.unchanged,
            deleted: slot.deleted,
            refused: slot.refusals.length,
            wouldCreate: slot.wouldCreate,
            ...(slot.columnsAdded.length > 0 ? { columnsAdded: slot.columnsAdded } : {}),
            ...(slot.wouldAddColumns.length > 0 ? { wouldAddColumns: slot.wouldAddColumns } : {}),
            ...(slot.unknownProducts > 0 ? { unknownProducts: slot.unknownProducts } : {}),
            ...(slot.view === null ? {} : { view: slot.view }),
            warnings: slot.warnings,
            ...(slot.keys === null ? {} : { keys: slot.keys }),
          })),
          ...(result.tables.failure === null ? {} : { tablesError: result.tables.failure.text }),
        }),
  };
}

/** The most keys per verb a dry run prints in text (`--json` lists all). */
const KEYS_SHOWN = 20;

function printKeys(io: Io, slot: SlotReport): void {
  if (slot.keys === null) return;
  for (const verb of ["add", "change", "delete"] as const) {
    const keys = slot.keys[verb];
    for (const key of keys.slice(0, KEYS_SHOWN)) io.out(`would ${verb} ${slot.slot} ${key}\n`);
    if (keys.length > KEYS_SHOWN) io.out(`... and ${keys.length - KEYS_SHOWN} more\n`);
  }
}

/** The table path's lines on stdout: one count line per table (and the keys of a dry run). */
export function printTables(io: Io, tables: TablesReport, dryRun: boolean): void {
  for (const slot of tables.slots) {
    if (slot.wouldCreate) io.out(`would create ${slot.title}\n`);
    for (const id of slot.columnsAdded) io.out(`added column ${id} to ${slot.title}\n`);
    for (const id of slot.wouldAddColumns) io.out(`would add column ${id} to ${slot.title}\n`);
    io.out(
      `${slot.title}${dryRun ? " (dry run)" : ""}: rows added ${slot.added}, changed ${slot.changed}, unchanged ${slot.unchanged}, deleted ${slot.deleted}, refused ${slot.refusals.length}${slot.unknownProducts > 0 ? `, unknown products added into other_pct ${slot.unknownProducts}` : ""}\n`,
    );
    if (slot.view !== null) io.out(`${slot.view} view ${slot.title}\n`);
    printKeys(io, slot);
  }
}

/** The table path's stderr lines: warnings, one line per refused row, then the failure that stopped the step. */
function printTableProblems(io: Io, tables: TablesReport): void {
  for (const slot of tables.slots) {
    for (const warning of slot.warnings) io.err(`warning: ${warning}\n`);
    for (const r of slot.refusals) {
      io.err(`refused: ${slot.title}: ${r.date === "" ? "" : `${r.date}: `}${r.reason}\n`);
    }
  }
  if (tables.failure !== null) io.err(`${tables.failure.text}\n`);
}

/**
 * What the table path adds to a target's exit and its `lastRun`: a failure carries its own exit (2 for 401/402, else 1);
 * refused rows are exit 1 and `refused`. Null when the tables did not run or ran clean.
 */
export function tablesVerdict(result: PublishResult): { code: 1 | 2; outcome: RunOutcome } | null {
  const { tables } = result;
  if (tables === null) return null;
  if (tables.failure !== null) return { code: tables.failure.exit, outcome: tables.failure.outcome };
  return tables.slots.some((slot) => slot.refusals.length > 0) ? { code: 1, outcome: "refused" } : null;
}

/**
 * What a target says goes through here: with one target configured the text is exactly today's, with several every line
 * starts with `[<name>] ` (stdout and stderr), so a log of one hourly run says which board each line is about.
 */
export function targetIo(io: Io, config: Pick<Config, "targets">, target: PublishTarget): Io {
  if (config.targets.length === 1) return io;
  const prefix = `[${target.name}] `;
  const marked = (text: string): string => text.replace(/^(?=.)/gm, prefix);
  return { env: io.env, out: (text) => io.out(marked(text)), err: (text) => io.err(marked(text)) };
}

/** Said once per run for a target with `enabled: false`: it is skipped before anything is read or asked. */
export function disabledLine(target: PublishTarget): string {
  return `publish skipped: target ${target.name} is disabled\n`;
}

/** The targets a command works on: every one in config order, or the one `--target` names (a ConfigError, exit 2, for another). */
export function selectTargets(
  config: Pick<Config, "targets">,
  flag: string | boolean | undefined,
): PublishTarget[] {
  if (typeof flag !== "string") return config.targets;
  const found = config.targets.find((target) => target.name === flag);
  if (found === undefined) {
    throw new ConfigError(
      `--target: no target "${flag}" (targets: ${config.targets.map((target) => target.name).join(", ")})`,
    );
  }
  return [found];
}

/** The plan or the result of one target, one line per block, then the count (lines prefixed with several targets, see `targetIo`). */
export function printReport(
  io: Io,
  result: PublishResult,
  options: { dryRun: boolean; json: boolean; config: Pick<Config, "targets">; target: PublishTarget },
): void {
  const { report, calls } = result;
  const { config, target } = options;
  const say = targetIo(io, config, target);
  if (options.json) {
    const named = config.targets.length > 1 ? target.name : null;
    io.out(`${JSON.stringify(reportObject(result, options.dryRun, named))}\n`);
    printRefused(say, result);
    if (result.tables !== null) printTableProblems(say, result.tables);
    printSharedRoots(say, result);
    return;
  }
  for (const w of report.writes) {
    const verb = options.dryRun ? `would ${w.action}` : w.action === "create" ? "created" : "updated";
    say.out(`${verb} ${w.title}\n`);
  }
  say.out(
    `${report.writes.length} writes${options.dryRun ? " (dry run)" : ""}, ${report.unchanged} unchanged, ${calls} calls\n`,
  );
  if (result.tables !== null) printTables(say, result.tables, options.dryRun);
  for (const warning of report.warnings) say.err(`warning: ${warning}\n`);
  printRefused(say, result);
  if (result.tables !== null) printTableProblems(say, result.tables);
  printSharedRoots(say, result);
}

/**
 * One stderr line per listed display name that more than one project root carries. The allowlist is by name, so a new
 * private directory with that name is published under it without a `projects add`; it is said every run. The line
 * names the display name and the count, never a path, and only names the target lists.
 */
function printSharedRoots(io: Io, result: PublishResult): void {
  for (const { name, roots } of result.sharedRoots) {
    io.err(
      `warning: display name "${name}" is shared by ${roots} roots; this target lists it, so their usage is published summed under it\n`,
    );
  }
}

/** One stderr line per block the sink refused; a run with any is a failed run (exit 1) though the rest was written. */
function printRefused(io: Io, result: PublishResult): void {
  for (const r of result.report.refused) io.err(`refused: ${r.title}: ${r.reason}\n`);
}

/** Maps a failure to an exit code and a message; the key is never in any of them. */
export function fail(io: Io, label: string, error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  io.err(
    `${label}: ${message}${error instanceof LockHeldError ? "; another meter run is in progress" : ""}\n`,
  );
  return error instanceof SinkRefusal || error instanceof KeyError || error instanceof ConfigError ? 2 : 1;
}

/** The copies of the history are made by the clock of the run. */
export const copySeams = (io: Io, deps: Pick<SinkDeps, "backup">): CopySeams => ({
  now: () => nowIso(io.env),
  ...deps.backup,
});

export function sayCopy(io: Io, made: MadeCopy): void {
  io.out(`copied the history: ${made.path} (${sizeText(made.bytes)}, ${(made.ms / 1000).toFixed(1)} s)\n`);
  if (made.odd) {
    io.err("copy of the history: an older copy holds more, or is of another history: run `meter doctor`\n");
  }
}

/**
 * The first step of a real `sync` or `publish`, under the lock: a store of an older format is copied and brought up to date
 * here, once, so that a refusal is one attempt and one line and not one per stage or target. Null: go on; else the exit code.
 */
export function bringUpToDate(
  { config, io }: { config: Config; io: Io },
  label: string,
  deps: Pick<SinkDeps, "backup">,
): number | null {
  if (!isOldStore(config.dbPath)) return null;
  try {
    // half a copy of a run that was killed takes the space the next one needs
    removeLeftovers(config.dbPath);
    openStore(config.dbPath, { ...copySeams(io, deps), onCopy: (made) => sayCopy(io, made) }).close();
    return null;
  } catch (error) {
    return fail(io, label, error);
  }
}

export const REPUBLISH_NOTICE =
  "notice: prices changed since history was last published; run `meter reprice --publish` to rewrite it\n";

// Publishes the text blocks (Today, 7 and 30 days, guide, prices, the current and previous month, Activity) and the data
// tables to the board of every target, in config order under ONE instance lock: each target has its own board, key, project list, host label and by_hour
// switch, and one target failing does not stop the next; the exit is the worst of them. `--target <name>` publishes one.
// `--from` is refused (older months are never rewritten). --dry-run reads the store and the boards, sends no write, takes no lock and prints
// `would create/update <title>` lines; a real run prints `created/updated <title>` lines and `0 writes` when nothing changed.
export function publishCommand(deps: SinkDeps = {}): Command {
  return {
    name: ["publish"],
    flags: { from: "string", "allow-shrink": "boolean", target: "string" },
    retired: ["from"],
    async run({ flags, config, io }) {
      refuseFrom(flags.from);
      const run: PublishRun = {
        force: false,
        dryRun: flags["dry-run"] === true,
        allowShrink: flags["allow-shrink"] === true,
      };
      const targets = selectTargets(config, flags.target);
      const everyTarget = async (): Promise<number> => {
        let code = 0;
        for (const target of targets) {
          const say = targetIo(io, config, target);
          if (!target.enabled) {
            say.out(disabledLine(target));
            continue;
          }
          try {
            const result = await publishInner({ config, io, target }, deps, run);
            printReport(io, result, { dryRun: run.dryRun, json: flags.json === true, config, target });
            if (result.republishPending) say.err(REPUBLISH_NOTICE);
            if (result.report.refused.length > 0) code = Math.max(code, 1);
            code = Math.max(code, tablesVerdict(result)?.code ?? 0);
          } catch (error) {
            code = Math.max(code, fail(say, "publish", whileUpdating(error, config.lockDir)));
          }
        }
        return code;
      };
      const quiet = flags.json === true ? { ...io, out: () => {} } : io;
      try {
        assertNotGone(config.dbPath);
        return run.dryRun
          ? await everyTarget()
          : await withLock(
              INSTANCE_LOCK,
              () => bringUpToDate({ config, io: quiet }, "publish", deps) ?? everyTarget(),
              { dir: config.lockDir },
            );
      } catch (error) {
        return fail(io, "publish", error);
      }
    },
  };
}

export const publish: Command = publishCommand();
