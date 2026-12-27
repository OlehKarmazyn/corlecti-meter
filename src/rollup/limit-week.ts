import type { Config } from "../config/index.js";
import type { PeriodObject } from "../contract/period.js";
import { pricingTable } from "../pricing/cost.js";
import { localDay } from "../rules/day.js";
import { readPromptModelMinutes, readRequestQuarters } from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import { runningLimitWeek } from "./limits.js";
import { projectNames, publishedModel } from "./names.js";
import { rollupInputs, type Snapshot, windowCost, windowMinutes, windowRows } from "./read.js";
import { NO_REPLY, rollup } from "./rollup.js";
import { localHour, periodWindow } from "./time.js";

// The usage of the running week of the weekly limit, counted from the reset it started at to the minute. The reset falls
// inside a day, so no sum of day rows can say it: the rows come from `windowRows`, the path of the week's own
// `\u2248 API $`, so the two agree. For the local page only: the board carries whole days.

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface LimitWeekUsage {
  /** the reset the week started at, and the one it ends at */
  startsAt: string;
  resetsAt: string;
  /** the usage since `startsAt` as one `day` object (its one day holds every project and model, with `cost_basis`) */
  period: PeriodObject;
  prompts: number;
  byProject: Map<string, number>;
  /** prompts by the model that answered; `NO_REPLY` for those none did */
  byModel: Map<string, number>;
  /** requests per local clock hour, 24 counts */
  hours: number[];
  /** sessions whose first request is in the week */
  sessions: number;
  /** what the week before cost up to the same hour, unrounded; null when the store does not cover it or cannot price it */
  previousUsd: number | null;
}

/** Null when no reading names a week that `now` falls in (the limits are off, never read, or the reset has passed). */
export function limitWeekUsage(
  reader: Reader,
  snapshot: Snapshot,
  config: Pick<Config, "timezone" | "hostLabel" | "aliases" | "groups">,
  context: { now: string; home: string },
): LimitWeekUsage | null {
  const tz = config.timezone;
  const week = runningLimitWeek(reader, tz, context.now);
  if (week === null) return null;
  const window = { from: week.startsAt, to: new Date(Date.parse(context.now) - 1).toISOString() };
  const day = localDay(week.startsAt, tz);
  const all = windowRows(reader, snapshot, window);
  const inside = all.filter((r) => r.part === "in");
  const period = rollup(
    {
      rows: inside.map(({ part: _part, ...row }) => ({ ...row, day })),
      requestMinutes: [],
      promptMinutes: [],
      rateLimitHits: [],
      projectCwds: snapshot.projectCwds,
      calibration: { overall: null, window: { from: "", to: "" }, byModel: {} },
      pricingVersion: pricingTable().version,
      firstDay: null, // the week before is compared below, up to the same hour
    },
    {
      kind: "day",
      period: day,
      tz,
      host: config.hostLabel,
      aliases: config.aliases,
      groups: config.groups,
      home: context.home,
      tableDays: true,
    },
    { now: context.now },
  );

  const { lo, hi } = windowMinutes(window);
  const within = ({ minute }: { minute: string }): boolean =>
    minute >= lo.slice(0, 16) && minute < hi.slice(0, 16);
  // like a rolling window: no prompt from before the first day with usage, of the whole store as `status.json` has it
  const { firstDay } = rollupInputs(snapshot, periodWindow({ kind: "last7", tz }, context.now));
  const counted = (p: { minute: string }): boolean =>
    within(p) && (firstDay === null || localDay(`${p.minute}:00.000Z`, tz) >= firstDay);
  const roots = (snapshot.promptRootMinutes ?? []).filter(counted);
  const names = projectNames(
    new Set(roots.map((r) => r.root)),
    snapshot.projectCwds,
    { aliases: config.aliases, groups: config.groups },
    context.home,
  );
  const byProject = new Map<string, number>();
  for (const p of roots) {
    const name = names.get(p.root) ?? "unknown";
    byProject.set(name, (byProject.get(name) ?? 0) + p.prompts);
  }
  const byModel = new Map<string, number>();
  for (const p of readPromptModelMinutes(reader).filter(counted)) {
    const name = p.model === null ? NO_REPLY : publishedModel(p.model);
    byModel.set(name, (byModel.get(name) ?? 0) + p.prompts);
  }
  const hours = new Array<number>(24).fill(0);
  for (const m of readRequestQuarters(reader, { from: lo, to: hi })) {
    const hour = localHour(`${m.minute}:00.000Z`, tz);
    hours[hour] = (hours[hour] ?? 0) + m.requests;
  }
  const older = new Set(all.filter((r) => r.part === "before").map((r) => r.sessionId));
  const before = windowCost(reader, snapshot, {
    from: new Date(Date.parse(window.from) - WEEK_MS).toISOString(),
    to: new Date(Date.parse(window.to) - WEEK_MS).toISOString(),
  });
  const covered =
    before.firstRequestAt !== null &&
    Date.parse(before.firstRequestAt) <= Date.parse(window.from) - WEEK_MS &&
    before.unpricedTokens === 0;
  return {
    ...week,
    period,
    prompts: snapshot.promptMinutes.filter(counted).reduce((a, p) => a + p.prompts, 0),
    byProject,
    byModel,
    hours,
    sessions: new Set(inside.map((r) => r.sessionId).filter((id) => !older.has(id))).size,
    previousUsd: covered ? before.costUsd : null,
  };
}
