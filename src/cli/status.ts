import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { type Config, configPathOf, type PublishTarget } from "../config/index.js";
import { publishLateAfter, readLateAfter, resolvePath } from "../config/schema.js";
import { type BoardView, boardViews } from "../config/settings.js";
import type { PeriodObject } from "../contract/period.js";
import {
  buildStatus,
  latestRateLimit,
  STATUS_SCHEMA,
  type StatusGroups,
  type StatusItem,
  type StatusLimits,
  type StatusNotify,
  type StatusObject,
  type StatusWaiting,
} from "../contract/status.js";
import { pricingTable } from "../pricing/cost.js";
import { nowIso } from "../rollup/clock.js";
import { readLimitsPriced, readLimitWeekReadings, withIdle } from "../rollup/limits.js";
import { planShownName } from "../rollup/plan-name.js";
import {
  type CostSnapshot,
  readCostSnapshot,
  readSnapshot,
  rollupInputs,
  type Snapshot,
} from "../rollup/read.js";
import { type RollupInputs, rollup } from "../rollup/rollup.js";
import { periodWindow } from "../rollup/time.js";
import { groupRows } from "../rollup/view.js";
import { localDay } from "../rules/day.js";
import { forecastWords, type WeekForecast } from "../rules/forecast.js";
import { type RuleWeek, weekForecast, weeklyNow } from "../rules/week.js";
import type { Exec } from "../secrets/index.js";
import { hooksState } from "../service/hooks.js";
import { programVersion } from "../service/version.js";
import { sinkIdFor } from "../sinks/corlecti-map/publish.js";
import { readLastRun } from "../store/last-run.js";
import { runningWeekOf } from "../store/limits.js";
import { readNoticeProblems } from "../store/notices.js";
import { readStoredPricingVersion } from "../store/pricing.js";
import { readRemoteFailures } from "../store/remotes.js";
import {
  readBlockedFiles,
  readLastIngestAt,
  readLastPublishAt,
  readNewestRequestAt,
} from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import { openReader, readNotUnderstood } from "../store/sources.js";
import { noticeProblem, partlyReadLine } from "./checks.js";
import type { Command, CommandContext, Io } from "./index.js";
import { figuresOf, neverHadLogs } from "./logs.js";
import { projectChoices, targetViews } from "./projects.js";
import { type NamedWait, tryLookForWaits, waitAfter } from "./waiting.js";

/** Atomic replace: write a temp file next to the target, then rename it over, for the owner alone. Creates the directory. */
export function writeStatus(path: string, status: StatusObject): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

const TOP = 5;

/**
 * What may be said of the running week at `now`: the page's own forecast (`weeklyNow` and `weekForecast` of `src/rules/week.ts`, the one
 * rule) over the week of `readLimitWeekReadings` as the page sees it. Null while the page gives no verdict either.
 */
export function forecastNow(
  reader: Reader,
  tz: string,
  limits: StatusLimits,
  now: string,
): { forecast: WeekForecast; resetsAt: string } | null {
  const weeks = readLimitWeekReadings(reader, tz, now, { split: false });
  const week = runningWeekOf(weeks, now);
  if (week === undefined) return null;
  const view: RuleWeek = {
    weekEnd: localDay(week.resetsAt, tz),
    peakPct: week.peakPct,
    levelPct: week.levelPct ?? null,
    grantedPct: week.grantedPct ?? null,
    complete: week.complete,
    // to the minute, as the page gets it
    firstReadingAt: new Date(Math.round(Date.parse(week.firstReadingAt) / 60_000) * 60_000).toISOString(),
    lastReadingAt: week.lastReadingAt,
    curve: week.curve ?? [],
    startsAt: week.startsAt,
  };
  const weekly = weeklyNow(limits, [view], tz);
  const forecast = weekly === null ? null : weekForecast(weekly);
  return forecast === null || Date.parse(now) >= forecast.until
    ? null
    : { forecast, resetsAt: week.resetsAt };
}

/** The forecast as `status.json` has it: the sentence, which names no more than can be known. */
function forecastField(
  { forecast, resetsAt }: NonNullable<ReturnType<typeof forecastNow>>,
  tz: string,
  now: string,
): Pick<StatusLimits, "forecast"> {
  const text = forecastWords(forecast, tz, localDay(now, tz)).join(" ");
  return { forecast: { verdict: forecast.verdict, text, resetsAt } };
}

/** The switches of one board, as the menu clicks them: every item that has a key. */
function switchItems(view: BoardView): StatusItem[] {
  return view.items.flatMap((item) =>
    item.key === null || item.on === null
      ? []
      : [{ key: item.key, label: item.label, on: item.on, sent: item.sent }],
  );
}

/**
 * The limits of `status.json`, with what may be said of the week. `costs` null: no split by product.
 */
function limitsWithForecast(
  reader: Reader,
  tz: string,
  costs: CostSnapshot | null,
  now: string,
): StatusLimits {
  const known = withIdle(readLimitsPriced(reader, tz, { costs, now }), reader, tz, {
    now,
    oauthUsage: costs !== null,
  });
  const found = forecastNow(reader, tz, known, now);
  return {
    ...known,
    ...(known.plan === undefined ? {} : { plan: planShownName(known.plan) }),
    ...(found === null ? {} : forecastField(found, tz, now)),
  };
}

/** The config's part of the limits: what the switches of the menu show. */
function limitSwitches({ limits }: Config): Pick<StatusLimits, "publish" | "notify"> {
  const { fiveHour, week, speed, back } = limits.notify;
  return { publish: limits.publish, notify: { fiveHour, week, speed, back } };
}

/**
 * What the figures of `status.json` are counted from, all but the clock: this program, the config, the prices, the newest read
 * of the logs with what it left unread, and what each target last got. Any other value of it means that the file has to be written whole.
 */
function originOf(reader: Reader | null, config: Config, configPath: string): string {
  const parts = [
    programVersion(),
    config,
    existsSync(configPath),
    reader === null
      ? null
      : [
          readStoredPricingVersion(reader),
          readLastIngestAt(reader),
          // a run that left a folder unread stores what it did read and does not move the time above
          readNewestRequestAt(reader),
          readBlockedFiles(reader),
          readNotUnderstood(reader),
          config.targets.map((target) => [
            target.boardId === null ? null : readLastPublishAt(reader, sinkIdFor(target.boardId)),
            readLastRun(reader, target.name),
          ]),
        ],
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** The status file a run may write only the limits of; null when there is none it can read. */
function writtenStatus(path: string): StatusObject | null {
  try {
    const status = JSON.parse(readFileSync(path, "utf8")) as StatusObject | null;
    return status?.schema === STATUS_SCHEMA ? status : null;
  } catch {
    return null;
  }
}

/**
 * `meter status` for a run that read the plan limits and no log: it writes `limits` and `waiting` anew, by the code of the full
 * run (`waits`: what that run saw; null: it cannot be told), and leaves the figures, which neither can change. False, with nothing written, when they have to be counted again:
 * another local day, another origin (`originOf`), older than a full sync should be, or no log yet, so that the first may have
 * come. The caller then runs `status`.
 */
export function refreshLimits(
  { flags, config, io }: CommandContext,
  waits: readonly NamedWait[] | null,
): boolean {
  const now = nowIso(io.env);
  const tz = config.timezone;
  const written = writtenStatus(config.statusPath);
  if (written === null || written.figures === undefined || written.noLogs === true) return false;
  const age = Date.parse(now) - Date.parse(written.figures.at);
  if (!(age >= 0 && age < config.service.intervalSeconds * 1000)) return false;
  if (localDay(written.figures.at, tz) !== localDay(now, tz)) return false;
  const opened = openReader(config.dbPath);
  try {
    const reader = figuresOf(opened);
    if (reader === null) return false;
    const configPath = configPathOf({ path: flags.config as string | undefined, env: io.env });
    if (written.figures.of !== originOf(reader, config, configPath)) return false;
    const { limits: _, waiting: __, ...kept } = written;
    const costs = config.limits.oauthUsage ? readCostSnapshot(reader, tz) : null;
    const waiting = waitingView(config, waits);
    writeStatus(config.statusPath, {
      ...kept,
      generatedAt: now,
      ...(config.limits.enabled
        ? { limits: { ...limitsWithForecast(reader, tz, costs, now), ...limitSwitches(config) } }
        : {}),
      notify: notifyView(config, reader, io.env),
      ...(waiting === null ? {} : { waiting }),
    });
  } finally {
    opened?.close();
  }
  io.out(`wrote ${config.statusPath}\n`);
  return true;
}

/** The 5 most expensive projects and models of a window; the numbers are `groupRows`, the one grouping (SSOT). */
function topGroups(period: PeriodObject): StatusGroups {
  return {
    projects: groupRows(period, "project").slice(0, TOP),
    models: groupRows(period, "model").slice(0, TOP),
  };
}

/** The sessions that wait now; null: nobody looked, or it cannot be told. */
async function waitsNow(
  config: Config,
  io: Pick<Io, "env">,
  exec: Exec | undefined,
  reader: Reader | null,
  now: string,
): Promise<readonly NamedWait[] | null> {
  const seen = await tryLookForWaits({ config, io, exec, read: (use) => use(reader), now });
  return seen === null || !seen.told ? null : seen.waits;
}

/** The waiting sessions as the file has them, without their ids. */
function waitingView(config: Config, waits: readonly NamedWait[] | null): StatusWaiting | null {
  if (waits === null) return null;
  return {
    afterMinutes: waitAfter(config),
    sessions: waits.map(({ project, kind, inSubAgent, openedAt, since, certainty, until }) => ({
      project,
      kind,
      inSubAgent,
      openedAt,
      since,
      certainty,
      until,
    })),
  };
}

/** The config's `notify`, the hooks two of them need, and why no notice comes while one is switched on. */
function notifyView(config: Config, reader: Reader | null, env: Io["env"]): StatusNotify {
  const { asleepMinutes, sessionDone, sessionAsks, cacheExpires } = config.notify;
  const problem = reader === null ? null : noticeProblem(config, readNoticeProblems(reader));
  return {
    asleepMinutes,
    sessionDone,
    sessionAsks,
    cacheExpires,
    hooks: hooksState(config, env),
    ...(problem === null ? {} : { problem: { reason: problem.reason, since: problem.since } }),
  };
}

const EMPTY: RollupInputs = {
  rows: [],
  requestMinutes: [],
  promptMinutes: [],
  rateLimitHits: [],
  projectCwds: [],
  calibration: { overall: null, window: { from: "", to: "" }, byModel: {} },
  pricingVersion: pricingTable().version,
  firstDay: null,
};

// Writes the file the menu bar reads (`statusPath`, or --out): the three windows, the last ingest and publish times,
// the latest rate limit, the value multiple and the map link. --dry-run prints the same JSON and writes nothing,
// creating no directory. Without a store it still writes zeros and the warning "no store", so the menu bar does not go
// blank. A store with another price version refuses (exit 1) and leaves the old file as it was. Which sessions wait it looks up
// itself, with `exec`; when that cannot be told the file only says nothing of it.
export function statusCommand(deps: { exec?: Exec } = {}): Command {
  return {
    name: ["status"],
    flags: { out: "string" },
    async run({ flags, config, io }) {
      const now = nowIso(io.env);
      const home = io.env.HOME || homedir();
      const first = config.targets[0] as PublishTarget;
      const out = typeof flags.out === "string" ? resolvePath(flags.out, home, "--out") : config.statusPath;
      const configPath = configPathOf({ path: flags.config as string | undefined, env: io.env });
      const tz = config.timezone;
      const dims = { tz, host: config.hostLabel, aliases: config.aliases, groups: config.groups, home };
      const at = (kind: "today" | "last7" | "last30") => periodWindow({ kind, tz }, now);
      const opened = openReader(config.dbPath);
      const reader = figuresOf(opened);
      let status: StatusObject;
      try {
        const waiting = waitingView(config, await waitsNow(config, io, deps.exec, opened, now));
        let inputs = EMPTY;
        let monthInputs = EMPTY;
        let hits = EMPTY.rateLimitHits;
        let lastIngestAt: string | null = null;
        let lastPublishAt: string | null = null;
        let snapshot: Snapshot | null = null;
        const warnings: string[] = [];
        const month = localDay(now, tz).slice(0, 7);
        if (reader === null) {
          warnings.push("no store");
        } else {
          snapshot = readSnapshot(reader, tz);
          inputs = rollupInputs(snapshot, at("today"), at("last30").previous.start);
          monthInputs = rollupInputs(snapshot, periodWindow({ kind: "month", period: month, tz }, now));
          hits = snapshot.rateLimitHits;
          lastIngestAt = readLastIngestAt(reader);
          // the requests of files the last ingest left unread are in no total: say so, with no path
          const unread = readBlockedFiles(reader);
          if (unread > 0) {
            warnings.push(
              `${unread} source ${unread === 1 ? "file or folder was" : "files or folders were"} left unread (no access); usage totals may be incomplete — see troubleshooting`,
            );
          }
          const partly = partlyReadLine(readNotUnderstood(reader), now);
          if (partly !== null) warnings.push(partly);
          // only the configured board counts: another board's publish time says nothing about this one
          lastPublishAt = first.boardId === null ? null : readLastPublishAt(reader, sinkIdFor(first.boardId));
        }
        const today = rollup(inputs, { ...dims, kind: "today" }, { now });
        const last7 = rollup(inputs, { ...dims, kind: "last7" }, { now });
        const last30 = rollup(inputs, { ...dims, kind: "last30" }, { now });
        const current = rollup(monthInputs, { ...dims, kind: "month", period: month }, { now });
        const week = at("last7");
        status = buildStatus({
          now,
          today,
          last7,
          last30,
          tops: { today: topGroups(today), last7: topGroups(last7), last30: topGroups(last30) },
          lastIngestAt,
          lastPublishAt,
          rateLimit: latestRateLimit(hits, { fromUtc: week.startUtc, toUtc: week.endUtc }),
          planPriceUsd: config.planPriceUsd,
          display: config.menuBar,
          timezone: config.timezone,
          rhythm: {
            readSeconds: config.service.intervalSeconds,
            publishSeconds: config.service.publishSeconds,
            readLateSeconds: readLateAfter(config.service),
            publishLateSeconds: publishLateAfter(config.service),
          },
          remotes:
            reader === null
              ? []
              : readRemoteFailures(
                  reader,
                  config.remotes.filter((r) => r.enabled).map((r) => r.label),
                ),
          // the module off: no `limits` in the file, so it reads as it did before the module existed
          ...(config.limits.enabled
            ? {
                limits: {
                  ...(reader === null || snapshot === null
                    ? { fetchedAt: null, windows: [], problem: null }
                    : limitsWithForecast(reader, tz, config.limits.oauthUsage ? snapshot : null, now)),
                  ...limitSwitches(config),
                },
              }
            : {}),
          notify: notifyView(config, reader, io.env),
          ...(waiting === null ? {} : { waiting }),
          publish: { url: first.url, boardId: first.boardId },
          // `lastRun` is read from the store here and nowhere else: `meter projects --json` shares the builder and stays as it was
          targets: targetViews(
            config,
            reader === null ? [] : projectChoices(reader, config, last30, home),
            (sink) => (reader === null ? null : readLastPublishAt(reader, sink)),
          ).map((view, i) => ({
            ...view,
            items: switchItems(boardViews(config)[i] as BoardView),
            // a disabled target is not run: its stored last run (perhaps an old red one) is not its state
            lastRun:
              reader === null || config.targets[i]?.enabled === false ? null : readLastRun(reader, view.name),
            // the menu's `Publish to this board` (`Write to this folder`) reads it; said only when off, so a file of targets that are on reads as before
            ...(config.targets[i]?.enabled === false ? { enabled: false as const } : {}),
          })),
          ...(existsSync(configPath) ? { configPath } : {}),
          figures: { at: now, of: originOf(reader, config, configPath) },
          ...(config.unknownSettings === undefined ? {} : { unknownSettings: config.unknownSettings }),
          // only for Claude Code's own folder: a `claudeDir` the config names and that is not there is an error, not a fresh Mac
          ...(config.claudeDir === `${home}/.claude` && neverHadLogs(opened, config)
            ? { noLogs: true as const }
            : {}),
          warnings: [
            ...warnings,
            ...(today.warnings ?? []),
            ...(last7.warnings ?? []),
            ...(last30.warnings ?? []),
            ...(current.warnings ?? []),
          ],
        });
      } finally {
        opened?.close();
      }
      const dryRun = flags["dry-run"] === true;
      if (dryRun) {
        io.out(`${JSON.stringify(status, null, 2)}\n`);
        return 0;
      }
      writeStatus(out, status);
      io.out(flags.json === true ? `${JSON.stringify(status)}\n` : `wrote ${out}\n`);
      return 0;
    },
  };
}

/** Without `exec` nobody looks which sessions wait. */
export const status: Command = statusCommand();
