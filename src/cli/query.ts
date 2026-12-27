import { homedir } from "node:os";
import type { ActivityObject, PeriodObject } from "../contract/period.js";
import type { ListedFamily, SessionsObject } from "../contract/sessions.js";
import { nowIso } from "../rollup/clock.js";
import type { ProjectFolders } from "../rollup/folders.js";
import { periodFolders, periodObject, resolvePeriod } from "../rollup/read.js";
import { periodSessions } from "../rollup/session-list.js";
import { PeriodError } from "../rollup/time.js";
import { groupRows, heading, money, summaryLine, textTable } from "../rollup/view.js";
import { localTime } from "../rules/date-text.js";
import { win5Share } from "../rules/win5.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { readSessionTitle } from "../sources/claude-code/title.js";
import { isParserBehind, openReader } from "../store/sources.js";
import type { Command } from "./index.js";
import { neverHadLogs, noLogsLine, notReadLine } from "./logs.js";

const BY = ["project", "model", "day", "folder", "session"];
/** Sessions the terminal lists; `--json` has them all. */
const LISTED = 20;
const TITLE_CHARS = 48;

type TitleOf = (session: { session_id: string; host: string | null }) => string | null;

function table(period: PeriodObject, by: string): string {
  const lines = [`${heading(period)} · host ${period.sources[0]?.host ?? ""}`, summaryLine(period), ""];
  if (by === "day") {
    lines.push(
      textTable([
        ["day", "cost", "requests", "prompts"],
        ...period.days.map((d) => [d.date, money(d.cost_usd), String(d.requests), String(d.prompts)]),
      ]),
    );
  } else {
    lines.push(
      textTable([
        [by, "cost", "requests"],
        ...groupRows(period, by as "project" | "model").map((g) => [
          g.name,
          money(g.cost),
          String(g.requests),
        ]),
      ]),
    );
  }
  if (period.warnings !== undefined) lines.push("", ...period.warnings.map((w) => `warning: ${w}`));
  return `${lines.join("\n")}\n`;
}

/** The folder split: one row per (project, folder), then the period's warnings. */
function folderTable(period: PeriodObject, folders: ProjectFolders[]): string {
  const lines = [`${heading(period)} · host ${period.sources[0]?.host ?? ""}`, summaryLine(period), ""];
  lines.push(
    textTable([
      ["project", "folder", "cost", "requests"],
      ...folders.flatMap((p) =>
        p.folders.map((f) => [p.project, f.folder, money(f.cost), String(f.requests)]),
      ),
    ]),
  );
  if (period.warnings !== undefined) lines.push("", ...period.warnings.map((w) => `warning: ${w}`));
  return `${lines.join("\n")}\n`;
}

function activityTable(activity: ActivityObject): string {
  return `${textTable([
    ["day", "prompts", "requests"],
    ...activity.days.map((d) => [d.date, String(d.prompts), String(d.requests)]),
  ])}\n`;
}

const FOLDERS_SCHEMA = "corlecti-meter/folders@1";

/** `query --by folder --json`: the folder list, its keys in the snake_case of the period contract. */
function folderJson(projects: ProjectFolders[]): unknown {
  return {
    schema: FOLDERS_SCHEMA,
    folders: projects.map(({ project, folders }) => ({
      project,
      folders: folders.map(({ folder, cost, unpricedTokens, tokens, requests }) => ({
        folder,
        cost,
        unpriced_tokens: unpricedTokens,
        tokens,
        requests,
      })),
    })),
  };
}

const short = (sessionId: string): string => sessionId.slice(0, 8);

/** The session split: one row per session with everything it started, the most cost first. */
function sessionTable(
  { period, windows, list }: ReturnType<typeof periodSessions>,
  titleOf: TitleOf,
  notJoined: boolean,
): string {
  const { families, timezone } = list;
  const lines = [`${heading(period)} · host ${period.sources[0]?.host ?? ""}`, summaryLine(period), ""];
  const [first] = families;
  if (first === undefined) return `${[...lines, "No usage in this period."].join("\n")}\n`;
  const runsOf = (family: ListedFamily): number =>
    family.sessions.filter((session) => session.session_id !== family.session_id).length;
  const [limit, runs] = [families.some((f) => f.points !== null), families.some((f) => runsOf(f) > 0)];
  const nameOf = (family: ListedFamily): string => {
    const title = [...(titleOf(family) ?? "")];
    return title.length > TITLE_CHARS ? `${title.slice(0, TITLE_CHARS - 1).join("")}…` : title.join("");
  };
  lines.push(
    textTable([
      ["cost", ...(limit ? ["limit"] : []), ...(runs ? ["runs"] : []), "project", "began", "session", "name"],
      ...families
        .slice(0, LISTED)
        .map((f) => [
          money(f.cost_usd),
          ...(limit ? [win5Share(f.points)] : []),
          ...(runs ? [runsOf(f) === 0 ? "" : String(runsOf(f))] : []),
          f.host === null ? f.project : `${f.project} (${f.host})`,
          f.started_at === null ? "" : localTime(f.started_at, timezone).slice(5),
          short(f.session_id),
          nameOf(f),
        ]),
    ]),
  );
  const rest = families.slice(LISTED);
  if (rest.length > 0) {
    const cents = rest.reduce((sum, f) => sum + Math.round((f.cost_usd ?? 0) * 100), 0);
    const cost = rest.every((f) => f.cost_usd === null) ? null : cents / 100;
    lines.push(`and ${rest.length} more: ${money(cost)} (all of them: --json)`);
  }
  lines.push("");
  if (limit && windows > 1) lines.push("100% is one whole 5-hour limit, so the sum can be more.");
  if (period.warnings !== undefined) lines.push(...period.warnings.map((w) => `warning: ${w}`));
  if (notJoined) {
    lines.push(
      "The runs of a session are not joined to it yet: this version of Meter has not read all logs. Run `meter ingest` once.",
    );
  }
  lines.push(`One of them: meter session ${short(first.session_id)}`);
  return `${lines.join("\n")}\n`;
}

function withTitles(list: SessionsObject, titleOf: TitleOf): SessionsObject {
  return {
    ...list,
    families: list.families.map((family) => ({
      ...family,
      title: titleOf(family),
      sessions: family.sessions.map((session) => ({ ...session, title: titleOf(session) })),
    })),
  };
}

// Prints one period from the store: the contract object with --json (for agents and scripts), otherwise a compact
// table grouped --by project (default), model, day, folder or session (`--json` of the last two prints a list of its own, never
// a period record). Read-only: it opens the store read-only and takes no lock. The names of sessions are read from their
// transcripts for the terminal, and for `--json` only when `--titles` asks for them.
export const query: Command = {
  name: ["query"],
  flags: { period: "string", by: "string", titles: "boolean" },
  run({ flags, config, io }) {
    const now = nowIso(io.env);
    const by = typeof flags.by === "string" ? flags.by : "project";
    if (!BY.includes(by)) {
      io.err(`query: --by expects one of ${BY.join(", ")}, got "${by}"\n`);
      return 2;
    }
    if (flags.titles === true && by !== "session") {
      io.err("query: --titles goes with --by session: it adds the names of the sessions to --json\n");
      return 2;
    }
    const arg = typeof flags.period === "string" ? flags.period : undefined;
    try {
      resolvePeriod(arg, config.timezone, now);
    } catch (error) {
      if (error instanceof PeriodError) {
        io.err(`query: ${error.message}\n`);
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
      io.err(`query: no store at ${config.dbPath}; run \`meter ingest\` first\n`);
      return 2;
    }
    try {
      const context = { now, home: io.env.HOME || homedir() };
      // on this Mac only, and never a period record
      if (by === "folder" || by === "session") {
        try {
          if (by === "folder") {
            const split = periodFolders(reader, config, arg, context);
            io.out(
              flags.json === true
                ? `${JSON.stringify(folderJson(split.folders))}\n`
                : folderTable(split.period, split.folders),
            );
            return 0;
          }
          const split = periodSessions(reader, config, arg, context);
          const titleOf: TitleOf = ({ session_id, host }) =>
            host === null ? readSessionTitle(config.claudeDir, session_id) : null;
          const source = createClaudeCodeSource();
          const notJoined = isParserBehind(reader, { source: source.name, version: source.parserVersion });
          if (flags.json !== true) io.out(sessionTable(split, titleOf, notJoined));
          else {
            const list = flags.titles === true ? withTitles(split.list, titleOf) : split.list;
            io.out(`${JSON.stringify(list)}\n`);
          }
          return 0;
        } catch (error) {
          if (error instanceof PeriodError) {
            io.err(`query: ${error.message}\n`);
            return 2;
          }
          throw error;
        }
      }
      const result = periodObject(reader, config, arg, context);
      if (flags.json === true) io.out(`${JSON.stringify(result)}\n`);
      else io.out(result.kind === "activity" ? activityTable(result) : table(result, by));
    } finally {
      reader.close();
    }
    return 0;
  },
};
