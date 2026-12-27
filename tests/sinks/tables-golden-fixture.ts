import { ensurePricingVersion } from "../../src/pricing/version.js";
import { insertPrompts, openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import type { LedgerEntry } from "../../src/store/table-ledger.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { countsOf, hashValues, type PlanInput, planSlot } from "../../src/tables/table-plan.js";
import type { Cell, TableRow } from "../../src/tables/tables.js";
import { seedProject, tempEnv } from "../cli/rollup-helpers.js";

/** JSON with every Set as a sorted array (a bare JSON.stringify turns a Set into `{}` and pins nothing). */
export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (v instanceof Set ? [...v].sort() : v), 2);
}

const NOW = "2026-10-09T12:00:00.000Z";

export function goldenCollection() {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-01T22:30:00.000Z", input: 1000 });
  seedProject(env, "alpha", { tsUtc: "2026-10-06T08:15:00.000Z", input: 3000, model: "claude-sonnet-5-5" });
  seedProject(env, "beta", { tsUtc: "2026-10-05T10:00:00.000Z", input: 2000 });
  seedProject(env, "beta", { tsUtc: "2026-10-05T14:45:00.000Z", input: 500, model: "claude-sonnet-5-5" });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  insertPrompts(store, [
    {
      tsUtc: "2026-10-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "p1",
      projectRoot: "/work/alpha",
      chars: 12,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-05T09:30:00.000Z",
      tool: "claude_code",
      sessionId: "p2",
      projectRoot: "/work/beta",
      chars: 40,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-06T07:00:00.000Z",
      tool: "claude_code",
      sessionId: "p3",
      projectRoot: "/work/alpha",
      chars: 7,
      isSlashCommand: true,
    },
  ]);
  writeLimitSnapshot(store, "2026-10-02T10:00:00.000Z", [
    { window: "seven_day", utilization: 18, resetsAt: "2026-10-07T19:59:59.815Z" },
  ]);
  writeLimitSnapshot(store, "2026-10-09T10:00:00.000Z", [
    { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
    { window: "five_hour", utilization: 12, resetsAt: "2026-10-09T15:00:00.000Z" },
  ]);
  store.close();
  const reader = openReader(env.db);
  if (reader === null) throw new Error("no store");
  try {
    return collectTables(
      reader,
      {
        timezone: "Europe/Warsaw",
        hostLabel: "testhost",
        aliases: {},
        groups: {},
        limits: {
          enabled: true,
          publish: true,
          oauthUsage: true,
          plan: null,
          notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
        },
      },
      { projects: "all" },
      { now: NOW, home: "/home/x" },
    );
  } finally {
    reader.close();
  }
}

function usageRow(date: string, project: string, requests: number): TableRow {
  return {
    key: `${date}|testhost|claude_code|${project}|opus`,
    values: {
      date,
      host: "testhost",
      tool: "claude_code",
      project,
      model: "opus",
      requests,
      input: requests * 10,
      output: requests * 20,
      cache_read: 3,
      cache_write: 4,
      unpriced_tokens: 0,
      cost_usd: requests * 100,
      cost_logged_usd: null,
      cost_basis: "logged",
    },
  };
}

function held(slot: Parameters<typeof countsOf>[0], row: TableRow): [string, LedgerEntry] {
  const day = String(row.values.date);
  return [row.key, { day, hash: hashValues(row.values), counts: countsOf(slot, row.values) }];
}

function limitsRow(weekEnd: string, percent: number): TableRow {
  return {
    key: `${weekEnd}|testhost`,
    values: { week_end: weekEnd, host: "testhost", percent } as Record<string, Cell>,
  };
}

function nowRow(percent: number): TableRow {
  return {
    key: "current|seven_day",
    values: { fetched_at: "current", window: "seven_day", percent } as Record<string, Cell>,
  };
}

export function goldenPlans() {
  const days = new Set(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
  const unchangedRow = usageRow("2026-10-01", "alpha", 5);
  const changedBefore = usageRow("2026-10-02", "alpha", 5);
  const changedAfter = usageRow("2026-10-02", "alpha", 8);
  const addedRow = usageRow("2026-10-03", "alpha", 2);
  const removedRow = usageRow("2026-10-04", "gone", 1);
  const ledger = new Map<string, LedgerEntry>([
    held("usage", unchangedRow),
    held("usage", changedBefore),
    held("usage", removedRow),
  ]);
  const base: PlanInput = {
    slot: "usage",
    produced: [unchangedRow, changedAfter, addedRow, usageRow("2026-10-04", "alpha", 1)],
    ledger,
    covered: days,
    allowShrink: false,
  };
  const loweredRow = usageRow("2026-10-02", "alpha", 3);
  const limitsLedger = new Map<string, LedgerEntry>([
    ["2026-10-07|testhost", { day: "2026-10-07", hash: "stale", counts: countsOf("limits", {}) }],
  ]);
  return {
    mixed: planSlot(base),
    lowered: planSlot({ ...base, produced: [unchangedRow, loweredRow, addedRow] }),
    rebuilding: planSlot({ ...base, rebuilding: true }),
    limits: planSlot({
      slot: "limits",
      produced: [limitsRow("2026-10-07", 18), limitsRow("2026-10-14", 41)],
      ledger: limitsLedger,
      covered: new Set(["2026-10-07", "2026-10-14"]),
      allowShrink: false,
    }),
    limitsNow: planSlot({
      slot: "limitsNow",
      produced: [nowRow(41)],
      ledger: new Map(),
      covered: new Set(["current"]),
      allowShrink: false,
    }),
  };
}
