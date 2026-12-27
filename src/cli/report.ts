import { homedir } from "node:os";
import type { ActivityObject, PeriodObject } from "../contract/period.js";
import { nowIso } from "../rollup/clock.js";
import { periodObject, resolvePeriod } from "../rollup/read.js";
import { PeriodError } from "../rollup/time.js";
import { groupRows, heading, markdownTable, money } from "../rollup/view.js";
import { openReader } from "../store/sources.js";
import type { Command } from "./index.js";
import { neverHadLogs, noLogsLine, notReadLine } from "./logs.js";

function usageReport(period: PeriodObject): string {
  const t = period.totals;
  const parts = [
    `# Corlecti Meter — ${heading(period)}`,
    `API-equivalent cost: **${money(t.cost_usd)}** (cost basis ${t.cost_basis}, prices ${period.pricing_version}). ` +
      `${t.requests} requests, ${t.prompts} prompts, ${t.sessions} sessions, ${t.projects} projects. ` +
      `This is what the same tokens would cost at API list prices, not what was charged. Generated ${period.generated_at}.`,
    "## Days",
    markdownTable(
      [
        ["Day", "Cost", "Requests", "Prompts"],
        ...period.days.map((d) => [d.date, money(d.cost_usd), String(d.requests), String(d.prompts)]),
      ],
      [1, 2, 3],
    ),
    "## Projects",
    markdownTable(
      [
        ["Project", "Cost", "Requests"],
        ...groupRows(period, "project").map((g) => [g.name, money(g.cost), String(g.requests)]),
      ],
      [1, 2],
    ),
    "## Models",
    markdownTable(
      [
        ["Model", "Cost", "Requests"],
        ...groupRows(period, "model").map((g) => [g.name, money(g.cost), String(g.requests)]),
      ],
      [1, 2],
    ),
  ];
  if (period.warnings !== undefined)
    parts.push("## Warnings", period.warnings.map((w) => `- ${w}`).join("\n"));
  return `${parts.join("\n\n")}\n`;
}

function activityReport(activity: ActivityObject): string {
  return `${[
    `# Corlecti Meter — ${heading(activity)}`,
    markdownTable(
      [
        ["Day", "Prompts", "Requests"],
        ...activity.days.map((d) => [d.date, String(d.prompts), String(d.requests)]),
      ],
      [1, 2],
    ),
  ].join("\n\n")}\n`;
}

// Prints one period as Markdown (default: the current month), for people and for pasting into notes. Read-only.
export const report: Command = {
  name: ["report"],
  flags: { period: "string" },
  run({ flags, config, io }) {
    const now = nowIso(io.env);
    const arg = typeof flags.period === "string" ? flags.period : undefined;
    try {
      resolvePeriod(arg, config.timezone, now);
    } catch (error) {
      if (error instanceof PeriodError) {
        io.err(`report: ${error.message}\n`);
        return 2;
      }
      throw error;
    }
    // a missing store is a refusal before any work (exit 2), like publish and sync; a failure while working is 1
    const reader = openReader(config.dbPath);
    if (neverHadLogs(reader, config)) {
      reader?.close();
      io.err(noLogsLine(config.claudeDir));
      return 2;
    }
    const notRead = notReadLine(reader, config);
    if (notRead !== null) {
      reader?.close();
      io.err(notRead);
      return 2;
    }
    if (reader === null) {
      io.err(`report: no store at ${config.dbPath}; run \`meter ingest\` first\n`);
      return 2;
    }
    try {
      const result = periodObject(reader, config, arg, { now, home: io.env.HOME || homedir() });
      io.out(result.kind === "activity" ? activityReport(result) : usageReport(result));
    } finally {
      reader.close();
    }
    return 0;
  },
};
