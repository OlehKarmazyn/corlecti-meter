import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { Config } from "../config/index.js";
import { dueCache } from "../rollup/cache.js";
import { nowIso } from "../rollup/clock.js";
import { readDatedLimitsNow, readLimitsNow } from "../rollup/limits.js";
import { endedFiveHours, endedWeek } from "../rollup/limits-back.js";
import {
  cacheNotice,
  dueBack,
  dueNotices,
  type Notice,
  type NoticeWindow,
  waitNotice,
} from "../rollup/notices.js";
import { dueWaits, type SessionFacts } from "../rollup/waiting.js";
import type { Exec } from "../secrets/index.js";
import { checkedTarget, OPEN, openArgs } from "../service/click.js";
import { hostOf } from "../service/host-app.js";
import {
  CLICK_NOTE,
  type NotifyRun,
  type NotifyWay,
  notifyWay,
  SAMPLE,
  SENDER,
  sendNotice,
} from "../service/notify.js";
import { readCacheUse } from "../store/cache.js";
import { openStore, type Store } from "../store/index.js";
import type { DatedLimits } from "../store/limits.js";
import {
  type ClickTarget,
  type NoticeTrouble,
  readClickTarget,
  readNoticeProblems,
  readSaidCache,
  readSaidNotices,
  readSaidWaits,
  writeNoticeProblems,
  writeSaidCache,
  writeSaidNotices,
  writeSaidWaits,
} from "../store/notices.js";
import { readLastIngestAt } from "../store/rollup.js";
import { lookAt } from "../store/sources.js";
import { noticesOn } from "./checks.js";
import type { Command, CommandContext, Io } from "./index.js";
import { forecastNow } from "./status.js";
import { type NamedWait, namesOf } from "./waiting.js";

// The notices of `meter sync` (the full one and the tick in between), before a plan limit runs out and after a used-up one has
// reset, about a session that waits and about a cache that expires, and `meter notify test`. What is due is decided in
// `rollup/notices.ts`, `rollup/waiting.ts` and `rollup/cache.ts`; the limits come from this Mac's readings alone.

const WAY_WORDS: Record<NotifyWay, string> = {
  app: "Meter's own app",
  swiftbar: "SwiftBar",
  macos: "macOS itself",
};

const SENT_WORDS: Record<NotifyWay, string> = {
  app: "Sent by Meter's own app. A click on it opens your page.",
  swiftbar: `Sent through SwiftBar. A click on it opens your page. ${CLICK_NOTE}`,
  macos:
    "Sent through macOS itself: Meter has no app of its own here (meter install makes it), and SwiftBar does not run or does not show Meter. A click on it opens nothing of Meter.",
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function windowOf(state: DatedLimits, key: string): NoticeWindow | null {
  const found = state.windows.find(({ window }) => window === key);
  if (found === undefined) return null;
  const grants = (state.grants ?? []).filter(({ window }) => window === key);
  return {
    usedPct: found.utilization,
    readAt: found.at,
    resetsAt: found.resetsAt,
    grants: grants.map(({ at, beforePct, afterPct }) => ({ at, points: beforePct - afterPct })),
    readings: found.readings,
  };
}

/** Whether the page and the menu say that the week may not last. It rests on the readings alone, so the usage is not read for it. */
function weekMayNotLast(store: Store, config: Config, now: string): boolean {
  const limits = readLimitsNow(store, config.timezone, { now, oauthUsage: config.limits.oauthUsage });
  return forecastNow(store, config.timezone, limits, now)?.forecast.verdict === "short";
}

/**
 * Gives the notices that are due, each once. The memory is written first: a notice that fails, or a run that dies on it, is not
 * tried again every five minutes. A failure is one line of the log and no exit code. Without `exec` (a test) nothing happens.
 */
export async function notifyStage(
  config: Config,
  store: Store,
  io: Io,
  exec: Exec | undefined,
): Promise<void> {
  const wants = config.limits.notify;
  if (exec === undefined || !config.limits.enabled || !(wants.fiveHour || wants.week || wants.speed)) return;
  try {
    const now = nowIso(io.env);
    const state = readDatedLimitsNow(store, config.timezone, { now, oauthUsage: config.limits.oauthUsage });
    const { notices, said } = dueNotices({
      now,
      timezone: config.timezone,
      wants,
      fiveHour: windowOf(state, "five_hour"),
      week: windowOf(state, "seven_day"),
      weekMayNotLast: () => weekMayNotLast(store, config, now),
      said: readSaidNotices(store),
    });
    if (notices.length === 0) return;
    writeSaidNotices(store, said);
    await showAll(
      { config, env: io.env, exec },
      io,
      notices.map((notice) => ({ notice })),
    );
  } catch (error) {
    io.err(`notify: ${message(error)}\n`);
  }
}

/**
 * Says that a used-up limit is back, when `limits.notify.back` is on. Every run asks, also one that read no limit: none
 * comes from a limit that is used up. It writes only when there is something to say, and the memory first.
 */
export async function backNotices(config: Config, io: Io, exec: Exec | undefined): Promise<void> {
  const { enabled, notify } = config.limits;
  if (exec === undefined || !enabled || !notify.back || !existsSync(config.dbPath)) return;
  try {
    const now = nowIso(io.env);
    const found = lookAt(config.dbPath, (reader) =>
      reader === null
        ? null
        : dueBack({
            now,
            fiveHour: endedFiveHours(reader, now),
            week: endedWeek(reader, now),
            said: readSaidNotices(reader),
          }),
    );
    if (found === null || found.notices.length === 0) return;
    remember(config.dbPath, (store) => writeSaidNotices(store, found.said));
    await showAll(
      { config, env: io.env, exec },
      io,
      found.notices.map((notice) => ({ notice })),
    );
  } catch (error) {
    io.err(`notify: ${message(error)}\n`);
  }
}

/**
 * One notice about the sessions whose one-hour cache is about to expire, when `notify.cacheExpires` is on. `sessions`: what
 * the look of this run saw.
 */
export async function cacheNotices(
  config: Config,
  io: Io,
  exec: Exec,
  sessions: readonly SessionFacts[],
): Promise<void> {
  if (!config.notify.cacheExpires || sessions.length === 0 || !existsSync(config.dbPath)) return;
  try {
    const now = nowIso(io.env);
    const found = lookAt(config.dbPath, (reader) => {
      if (reader === null) return null;
      const uses = sessions.flatMap(({ sessionId }) => {
        const use = readCacheUse(reader, sessionId);
        return use === null ? [] : [[sessionId, use] as const];
      });
      const { due, said } = dueCache({
        now,
        readAt: readLastIngestAt(reader),
        sessions,
        uses: new Map(uses),
        said: readSaidCache(reader),
      });
      const names = namesOf(reader, due, config, io.env.HOME || homedir());
      return { due: due.map((one) => ({ ...one, project: names.get(one.sessionId) ?? null })), said };
    });
    if (found === null || found.due.length === 0) return;
    remember(config.dbPath, (store) => writeSaidCache(store, found.said));
    // a click goes to the session's app only when the notice is about one session
    const [only, ...others] = found.due;
    const notice = cacheNotice(found.due, config.timezone);
    await showAll({ config, env: io.env, exec }, io, [
      { notice, pid: others.length === 0 ? only?.pid : undefined },
    ]);
  } catch (error) {
    io.err(`notify: ${message(error)}\n`);
  }
}

function remember(dbPath: string, write: (store: Store) => void): void {
  const store = openStore(dbPath);
  try {
    write(store);
  } finally {
    store.close();
  }
}

/**
 * Remembers that the notices stopped, and why (`reason`), or that they work again (null), for `meter doctor` and the menu. It
 * writes only when that changed, so a job that runs every five minutes leaves the history as it was. A failure of its own is
 * nothing: the log has the line about the notice.
 */
export function rememberTrouble(
  dbPath: string,
  kind: NoticeTrouble,
  reason: string | null,
  now: string,
): void {
  if (!existsSync(dbPath)) return;
  try {
    const before = lookAt(dbPath, (reader) => (reader === null ? [] : readNoticeProblems(reader)));
    if ((before.find((problem) => problem.kind === kind)?.reason ?? null) === reason) return;
    const others = before.filter((problem) => problem.kind !== kind);
    const store = openStore(dbPath);
    try {
      writeNoticeProblems(store, reason === null ? others : [...others, { kind, reason, since: now }]);
    } finally {
      store.close();
    }
  } catch {
    // a history that is held or cannot be opened: its own check says so
  }
}

export const NOT_SHOWN = "the last one could not be shown";

/** A notice to show and, when it is about a session, the process of that session: a click then goes to its app. */
interface Shown {
  notice: Notice;
  pid?: number | undefined;
}

/** Shows each notice and says so in the log; one that fails does not stop the next. */
async function showAll(run: NotifyRun, io: Io, notices: readonly Shown[]): Promise<void> {
  const way = await notifyWay(run);
  let failed = false;
  for (const { notice, pid } of notices) {
    failed = false;
    try {
      // the job does not know the session's own environment, so the click reaches the app, not one of its windows
      const host = way === "app" && pid !== undefined ? await hostOf(run.exec, pid, {}) : null;
      await sendNotice(run, way, notice, host?.target);
      io.out(`notify: "${notice.title}" through ${WAY_WORDS[way]}\n`);
    } catch (error) {
      failed = true;
      io.err(`notify: "${notice.title}" was not shown: ${message(error)}\n`);
    }
  }
  rememberTrouble(run.config.dbPath, "show", failed ? NOT_SHOWN : null, nowIso(io.env));
}

/**
 * Gives a notice for each session that waits for something not spoken of yet, when `notify.asleepMinutes` is set. As above the
 * memory is written first. It is read by a short look, so a run with nothing to say leaves the history as it was.
 */
export async function waitNotices(
  config: Config,
  io: Io,
  exec: Exec,
  waits: readonly NamedWait[],
): Promise<void> {
  if (config.notify.asleepMinutes === null || waits.length === 0 || !existsSync(config.dbPath)) return;
  try {
    const now = nowIso(io.env);
    const before = lookAt(config.dbPath, (reader) => (reader === null ? [] : readSaidWaits(reader)));
    const { due, said } = dueWaits(waits, before, now);
    if (due.length === 0) return;
    remember(config.dbPath, (store) => writeSaidWaits(store, said));
    const notices = due.map((wait) => ({
      notice: waitNotice(wait, { now, timezone: config.timezone }),
      pid: wait.pid,
    }));
    await showAll({ config, env: io.env, exec }, io, notices);
  } catch (error) {
    io.err(`notify: ${message(error)}\n`);
  }
}

// `meter notify test [--dry-run]`: one sample now, whatever the switches say, and where macOS keeps the permission. It reads no
// figure and takes no lock; the history keeps only whether it worked (`rememberTrouble`).
export function notifyTestCommand(deps: { exec: Exec }): Command {
  return {
    name: ["notify", "test"],
    flags: {},
    zone: false,
    async run({ flags, config, io }) {
      const run: NotifyRun = { config, env: io.env, exec: deps.exec };
      const way = await notifyWay(run);
      const { enabled } = config.limits;
      if (flags["dry-run"] === true) {
        io.out(
          `would send one notification through ${WAY_WORDS[way]}: "${SAMPLE.title}", "${SAMPLE.body}"\n`,
        );
        return 0;
      }
      try {
        await sendNotice(run, way, SAMPLE);
      } catch (error) {
        io.err(`notify test: ${message(error)}\n`);
        rememberTrouble(config.dbPath, "show", NOT_SHOWN, nowIso(io.env));
        return 1;
      }
      rememberTrouble(config.dbPath, "show", null, nowIso(io.env));
      io.out(`${SENT_WORDS[way]}\n`);
      io.out(
        `The first time macOS asks whether ${SENDER[way]} may notify you: choose Options › Allow, then run this again.\nNothing came? Allow it in System Settings › Notifications › ${SENDER[way]}, and look whether a Focus is on.\n`,
      );
      const { asleepMinutes, sessionDone, sessionAsks, cacheExpires } = config.notify;
      if (asleepMinutes !== null || sessionDone || sessionAsks || cacheExpires) return 0;
      if (!enabled) {
        io.out("Plan limits are not read, so no notice will come: meter config set limits.enabled true\n");
      } else if (!noticesOn(config).show) {
        io.out(
          "The notices themselves are off: meter config set limits.notify.fiveHour true, limits.notify.week true, limits.notify.speed true, notify.asleepMinutes 45\n",
        );
      }
      return 0;
    },
  };
}

/** The target kept under `key`, checked again; null for a key it does not know and for a history that cannot be read. */
function clickedTarget(dbPath: string, key: string, now: string): ClickTarget | null {
  try {
    const kept = lookAt(dbPath, (reader) => (reader === null ? null : readClickTarget(reader, key, now)));
    return kept === null ? null : checkedTarget(kept);
  } catch {
    return null;
  }
}

// `meter notify open <key> [--dry-run]`: what a click on a notification of Meter's app runs. It goes back to where the notice
// came from; a key it does not know, or an app that cannot be opened, gets the page. Nobody types it, so no list names it.
export function notifyOpenCommand(deps: {
  exec: Exec;
  page: (ctx: CommandContext) => number | undefined | Promise<number | undefined>;
}): Command {
  return {
    name: ["notify", "open"],
    flags: {},
    hidden: true,
    positionals: 1,
    lenient: () => true,
    async run(ctx) {
      const { flags, args, config, io } = ctx;
      const dryRun = flags["dry-run"] === true;
      const key = args[0];
      if (key !== undefined && !/^[0-9a-f]{16}$/.test(key)) {
        io.err(`notify open: unexpected argument ${JSON.stringify(key)}: not the key of a notification\n`);
        return 2;
      }
      const target = key === undefined ? null : clickedTarget(config.dbPath, key, nowIso(io.env));
      if (target !== null) {
        const words = openArgs(target);
        if (dryRun) {
          io.out(`would run: ${OPEN} ${words.join(" ")}\n`);
          return 0;
        }
        try {
          await deps.exec(OPEN, words);
          return 0;
        } catch (error) {
          io.err(`notify open: ${message(error)}\n`);
        }
      }
      if (dryRun) {
        io.out("would open the page\n");
        return 0;
      }
      return deps.page(ctx);
    },
  };
}
