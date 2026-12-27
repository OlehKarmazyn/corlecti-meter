import { homedir } from "node:os";
import type { Config } from "../config/index.js";
import { WAITING_SCHEMA, type WaitingObject } from "../contract/waiting.js";
import { nowIso } from "../rollup/clock.js";
import { projectNames } from "../rollup/names.js";
import { oneLine } from "../rollup/notices.js";
import {
  type Look,
  type SessionFacts,
  WAIT_AFTER_MIN,
  type Wait,
  waitedMin,
  waitsOf,
} from "../rollup/waiting.js";
import { localDay } from "../rules/day.js";
import type { Exec } from "../secrets/index.js";
import { lookAtSessions } from "../sources/claude-code/live.js";
import { readWorkBelow } from "../store/families.js";
import { readProjectCwds } from "../store/rollup.js";
import { lookAt, type Reader } from "../store/sources.js";
import { StoreTooOldError } from "../store/summary.js";
import { readSessionHeads } from "../store/window.js";
import type { Command, Io } from "./index.js";
import { resolveTimezone } from "./timezone.js";

// The one look at the sessions that wait: `meter waiting`, the menu's file and the notice all take it from here.

/** A wait with the display name of its project; null: the history does not know the session. */
export interface NamedWait extends Wait {
  project: string | null;
}

export type Waiting =
  | {
      told: true;
      /** sessions that live, waiting or not */
      live: number;
      notTold: number;
      wokeAt: string | null;
      /** the live sessions as they were seen, for the notice about their caches */
      sessions: SessionFacts[];
      waits: NamedWait[];
    }
  | Extract<Look, { told: false }>;

export type ReadHistory = <T>(use: (reader: Reader | null) => T) => T;

export interface WaitingLook {
  config: Config;
  io: Pick<Io, "env">;
  exec: Exec;
  /** opens the history for one short reading; null: there is none here */
  read: ReadHistory;
  now: string;
  afterMin: number;
}

/** A history of an older format has no totals yet: a root that is no path then keeps the name it gives by itself. */
function cwdsOf(reader: Reader): ReturnType<typeof readProjectCwds> {
  try {
    return readProjectCwds(reader);
  } catch (error) {
    if (error instanceof StoreTooOldError) return [];
    throw error;
  }
}

/** The display name of the project of each session the history knows. */
export function namesOf(
  reader: Reader,
  waits: readonly Pick<Wait, "sessionId">[],
  config: Config,
  home: string,
): Map<string, string> {
  const heads = readSessionHeads(
    reader,
    waits.map((wait) => wait.sessionId),
  );
  const roots = new Set([...heads.values()].map((head) => head.projectRoot));
  // The folders of the requests name only a root that is no path, and finding them reads all the totals.
  const cwds = [...roots].some((root) => root !== null && !root.startsWith("/")) ? cwdsOf(reader) : [];
  const names = projectNames(roots, cwds, config, home);
  return new Map([...heads].map(([id, head]) => [id, names.get(head.projectRoot) ?? "unknown"]));
}

/** Looks which sessions wait now. Starts `ps` and `sysctl`, reads, and writes nothing. */
export async function lookForWaits(asked: WaitingLook): Promise<Waiting> {
  const { config, io, exec, read, now, afterMin } = asked;
  const look = await lookAtSessions({ claudeDir: config.claudeDir, exec, now });
  if (!look.told) return look;
  const waits = read((reader): NamedWait[] => {
    const workBelow = (since: string) => (reader === null ? new Map() : readWorkBelow(reader, since));
    const found = waitsOf(look, { now, afterMin, workBelow });
    if (found.length === 0) return [];
    const names = reader === null ? null : namesOf(reader, found, config, io.env.HOME || homedir());
    return found.map((wait) => ({ ...wait, project: names?.get(wait.sessionId) ?? null }));
  });
  const { sessions, notTold, wokeAt } = look;
  return { told: true, live: sessions.length, notTold, wokeAt, sessions, waits };
}

/** From how many minutes on a session counts as waiting: the number set for the notice, else 45. */
export const waitAfter = (config: Config): number => config.notify.asleepMinutes ?? WAIT_AFTER_MIN;

/**
 * The look of a program that does something else as well (`status`, `sync`): null without `exec` (a test) or with the source
 * off, when nobody looks; and whatever fails is a reason, never an error of the run.
 */
export async function tryLookForWaits(
  asked: Omit<WaitingLook, "exec" | "afterMin"> & { exec: Exec | undefined },
): Promise<Waiting | null> {
  const { config, exec } = asked;
  if (exec === undefined || !config.sources.claudeCode.enabled) return null;
  try {
    return await lookForWaits({ ...asked, exec, afterMin: waitAfter(config) });
  } catch (error) {
    return { told: false, reason: error instanceof Error ? error.message : String(error), noFolder: false };
  }
}

const WHAT: Record<Exclude<Wait["kind"], "wakeup">, string> = {
  command: "a command",
  tool: "a tool",
  background_command: "a background command still runs",
};

/** One wait in the words of the menu (`src/menu/waits.ts`). */
function waitLine(wait: NamedWait, now: string, timezone: string): string {
  const clock = (iso: string): string =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      ...(localDay(iso, timezone) === localDay(now, timezone) || iso > now
        ? {}
        : { day: "numeric", month: "short" }),
      hour: "2-digit",
      minute: "2-digit",
    })
      .format(new Date(iso))
      .replace(",", "");
  const name = oneLine(wait.project ?? "") || "A session";
  if (wait.kind === "wakeup") return `Waiting until ${clock(wait.until as string)}: ${name}`;
  const word = wait.certainty === "runs" ? "Quiet" : "Waiting";
  return `${word} since ${clock(wait.since)}: ${name}, ${WHAT[wait.kind]}`;
}

/** `--after`: whole minutes from 1 to 1440; null when it is none. */
function minutesOf(typed: string): number | null {
  const minutes = /^\d{1,4}$/.test(typed) ? Number(typed) : 0;
  return minutes >= 1 && minutes <= 1440 ? minutes : null;
}

// `meter waiting`: the sessions that have waited for long, and what for. It writes nothing, takes no lock and needs no history:
// without one a session only has no project.
export function waitingCommand(deps: { exec: Exec }): Command {
  return {
    name: ["waiting"],
    flags: { after: "string" },
    zone: false, // looked up below, by a look that leaves no file beside the history
    async run({ flags, config: loaded, io }) {
      const config = resolveTimezone(loaded, { look: true });
      const now = nowIso(io.env);
      const refuse = (sentence: string): number => {
        io.err(`${sentence}\n`);
        return 2;
      };
      const typed = typeof flags.after === "string" ? flags.after : null;
      const afterMin = typed === null ? waitAfter(config) : minutesOf(typed);
      if (afterMin === null)
        return refuse(`waiting: --after takes whole minutes from 1 to 1440, got "${typed}"`);
      if (!config.sources.claudeCode.enabled) return refuse("The Claude Code source is switched off.");
      const seen = await lookForWaits({
        config,
        io,
        exec: deps.exec,
        read: (use) => lookAt(config.dbPath, use),
        now,
        afterMin,
      });
      if (!seen.told) return refuse(seen.reason);
      if (flags.json === true) {
        const object: WaitingObject = {
          schema: WAITING_SCHEMA,
          generated_at: now,
          timezone: config.timezone,
          after_min: afterMin,
          woke_at: seen.wokeAt,
          live: seen.live,
          not_told: seen.notTold,
          sessions: seen.waits.map((wait) => ({
            session_id: wait.sessionId,
            project: wait.project,
            kind: wait.kind,
            in_sub_agent: wait.inSubAgent,
            opened_at: wait.openedAt,
            since: wait.since,
            waited_min: waitedMin(wait, now),
            certainty: wait.certainty,
            until: wait.until,
          })),
        };
        io.out(`${JSON.stringify(object)}\n`);
        return 0;
      }
      const lines = seen.waits.map((wait) => waitLine(wait, now, config.timezone));
      if (lines.length === 0) lines.push("No session is waiting.");
      if (seen.notTold > 0)
        lines.push(
          `Nothing can be said of ${seen.notTold} more: this version of Meter does not know what Claude Code writes about ${seen.notTold === 1 ? "it" : "them"}.`,
        );
      io.out(`${lines.join("\n")}\n`);
      return 0;
    },
  };
}
