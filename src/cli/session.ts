import { homedir } from "node:os";
import type {
  SessionAgent,
  SessionCache,
  SessionCall,
  SessionListedCall,
  SessionObject,
} from "../contract/session.js";
import { nowIso } from "../rollup/clock.js";
import { explainSessions } from "../rollup/session.js";
import { money, textTable } from "../rollup/view.js";
import { localTime } from "../rules/date-text.js";
import { win5Share } from "../rules/win5.js";
import { readSessionDetail, type SessionDetail } from "../sources/claude-code/detail.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { readSessionTitle, transcriptOf } from "../sources/claude-code/title.js";
import { findSessions, readSessionsBelow } from "../store/session.js";
import { isParserBehind, openReader } from "../store/sources.js";
import type { Command } from "./index.js";
import { neverHadLogs, noLogsLine, notReadLine } from "./logs.js";

const SHOWN = 10;
const TITLE_CHARS = 48;
const COMMAND_CHARS = 120;
/** A step with less of the cost than this is not worth a row. */
const SMALL_STEP = 0.02;
/** A shorter time would read as `0 s`. */
const SHOWN_MS = 500;
const SESSION_ID = /^[A-Za-z0-9-]{8,}$/;

const short = (id: string): string => id.slice(0, 8);

/** `1 session`, `2 sessions`. */
const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

function cut(text: string, chars: number): string {
  const all = [...text];
  return all.length > chars ? `${all.slice(0, chars - 1).join("")}…` : text;
}

/** `1 h 6 min`, `5 min 3 s`, `12 s`. */
function took(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const [h, min, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  if (h > 0) return min > 0 ? `${h} h ${min} min` : `${h} h`;
  if (min > 0) return s > 0 ? `${min} min ${s} s` : `${min} min`;
  return `${s} s`;
}

const tokens = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/** What the transcripts give the terminal beside the object. */
interface Extras {
  titleOf(sessionId: string): string | null;
  /** the first line of a call's command; empty without `--commands` */
  commandOf(call: SessionCall): string;
}

const callKey = (
  sessionId: string,
  agentId: string | null,
  tool: string,
  from: number,
  open: number,
): string => JSON.stringify([sessionId, agentId, tool, from, open]);

/** The commands by the call they are of, as the object names a call. */
function commandsOf(details: ReadonlyMap<string, SessionDetail | null>): Extras["commandOf"] {
  const commands = new Map<string, string>();
  for (const [sessionId, detail] of details) {
    for (const { agentId, calls } of detail?.threads ?? []) {
      for (const { tool, startedAt, endedAt, command } of calls) {
        if (command === undefined || endedAt === null) continue;
        commands.set(callKey(sessionId, agentId, tool, startedAt, endedAt - startedAt), command);
      }
    }
  }
  return (call) => {
    const open = call.queued_ms + (call.ms ?? 0);
    const from = Date.parse(call.started_at);
    return commands.get(callKey(call.session_id, call.agent_id, call.tool, from, open)) ?? "";
  };
}

function cacheText(cache: SessionCache): string {
  const again = cache.rewritten_5m + cache.rewritten_1h;
  return cache.rewrites === 0
    ? "no cache written again after a pause"
    : `cache written again after a pause ${counted(cache.rewrites, "time")}: ${tokens(again)} tokens, ${money(cache.rewritten_usd)}`;
}

/** The whole answer for the terminal. */
function sessionText(found: SessionObject, extras: Extras): string {
  const { session, use, time, turns, calls, errors, heaviest, timezone } = found;
  const id = session.session_id;
  const local = (iso: string): string => localTime(iso, timezone);
  const [first, last] = [session.first_at, session.last_at];
  const oneDay = first !== null && last !== null && local(first).slice(0, 10) === local(last).slice(0, 10);
  /** the clock, with its day when the session has several */
  const clock = (iso: string): string => local(iso).slice(oneDay ? 11 : 5);
  const points = use.points !== null;
  const share = (value: number | null): string[] => (points ? [win5Share(value)] : []);
  const [agents, runs] = [use.sub_agents > 0, use.sessions > 1];
  /** the three parts, without one that the session does not have */
  const threeParts = (main: string, ofAgents: string, ofRuns: string): string[] => [
    main,
    ...(agents ? [ofAgents] : []),
    ...(runs ? [ofRuns] : []),
  ];
  const head = (...cells: string[]): string[] => cells.filter((cell) => points || cell !== "limit");
  const lines: string[] = [];
  const block = (title: string, ...body: string[]): void => {
    if (body.length > 0) lines.push("", title, ...body);
  };
  const who = (sessionId: string, agentId: string | null): string =>
    [
      ...(sessionId === id ? [] : [`run ${short(sessionId)}`]),
      ...(agentId === null ? [] : [`agent ${short(agentId)}`]),
    ].join(" ") || "main thread";
  const titleOf = (sessionId: string, host: string | null): string => {
    const title = host === null ? extras.titleOf(sessionId) : null;
    return title === null ? "" : cut(title, TITLE_CHARS);
  };

  // who and when
  const title = titleOf(id, session.host);
  const from =
    first === null ? "no request" : `${local(first)} to ${oneDay ? clock(last ?? "") : local(last ?? "")}`;
  const place = session.host === null ? session.project : `${session.project} (${session.host})`;
  lines.push(`${place} ${short(id)}${title === "" ? "" : ` "${title}"`}: ${from} (${timezone})`);
  lines.push(
    [
      `≈ ${money(use.cost_usd)} API-equivalent`,
      ...(points ? [`${win5Share(use.points)} of a 5-hour limit`] : []),
      counted(use.requests, "request"),
      ...(agents ? [counted(use.sub_agents, "sub-agent")] : []),
      ...(runs ? [counted(use.sessions - 1, "run")] : []),
      ...(use.compactions > 0 ? [counted(use.compactions, "compaction")] : []),
    ].join(" · "),
  );
  if (found.windows.length > 1) {
    const each = found.windows.map(
      (w) => `${win5Share(w.points)} of ${clock(w.starts_at)}-${local(w.resets_at).slice(11)}`,
    );
    lines.push(`It lies in ${found.windows.length} windows of the 5-hour limit: ${each.join(", ")}`);
  }
  if (session.started_by !== null) {
    lines.push(`Started by session ${short(session.started_by.session_id)} (${session.started_by.via})`);
  }

  // the time
  if (time !== null) {
    const rows: [string, number][] = [
      ["main thread at work", time.main_ms],
      ["only sub-agents at work", time.subagents_ms],
      ["only runs at work", time.runs_ms],
      ["waiting for your answer", time.asked_ms],
      ["asleep on a background task or a wake-up", time.asleep_ms],
      ["between turns (you, or nobody: the log does not say)", time.between_ms],
    ];
    const untold = time.asked_untold;
    block(
      `Time: ${took(time.span_ms)} from the first to the last activity`,
      textTable(rows.filter(([, ms]) => ms >= SHOWN_MS).map(([name, ms]) => [`  ${took(ms)}`, name])),
      ...(time.only_calls_ms >= SHOWN_MS
        ? [`For ${took(time.only_calls_ms)} of it only commands and other calls ran, and no model worked.`]
        : []),
      ...(untold.calls > 0
        ? [
            `${counted(untold.calls, "call")} you allowed took ${took(untold.ms)}, with the time until you allowed it: the log does not tell the two apart.`,
          ]
        : []),
    );
  }
  const said: string[] = [];
  if (turns.count > 0) {
    const figured = turns.count - turns.without_figure;
    const kinds = [
      ...(figured > 0
        ? [`${counted(figured, "turn")} in which Claude Code says it worked ${took(turns.worked_ms)}`]
        : []),
      ...(turns.without_figure > 0
        ? [
            `${counted(turns.without_figure, "turn")} without a working time of their own, ${took(turns.without_figure_ms)} long`,
          ]
        : []),
    ];
    said.push(`${kinds.join(", ")}.`);
  }
  if (turns.answers > 0) {
    const waited =
      turns.answered_ms >= SHOWN_MS
        ? `, after ${took(turns.answered_ms)} of waiting (the waits for permissions you gave are not in it)`
        : "";
    said.push(`You answered ${counted(turns.answers, "time")}${waited}.`);
  }
  if (said.length > 0) lines.push(...(time === null ? [""] : []), ...said);

  // the heaviest stretch, and the curve
  if (heaviest !== null) {
    const made = threeParts(
      `main thread ${money(heaviest.main_usd)}`,
      `sub-agents ${money(heaviest.subagents_usd)}`,
      `runs ${money(heaviest.runs_usd)}`,
    ).join(", ");
    const atOnce =
      heaviest.agents_at_once === null ? "" : `, at most ${heaviest.agents_at_once} at work at once`;
    const part = points ? ` (${win5Share(heaviest.points)})` : "";
    lines.push(
      "",
      `Heaviest stretch: ${clock(heaviest.from)} to ${local(heaviest.to).slice(11)}, ${money(heaviest.cost_usd)}${part} in ${counted(heaviest.requests, "request")}: ${made}${atOnce}, most of it ${heaviest.model}; ${cacheText(heaviest.cache)}.`,
    );
  }
  const small = (cost: number | null): boolean => cost !== null && cost < (use.cost_usd ?? 0) * SMALL_STEP;
  const steps = found.steps.filter((step) => !small(step.cost_usd));
  const rest = found.steps.filter((step) => small(step.cost_usd));
  if (steps.length > 0) {
    block(
      `In steps of ${counted(found.step_minutes, "minute")}`,
      textTable([
        [...head("from", "cost", "limit"), ...threeParts("main thread", "sub-agents", "runs")],
        ...steps.map((step) => [
          clock(step.from),
          money(step.cost_usd),
          ...share(step.points),
          ...threeParts(money(step.main_usd), money(step.subagents_usd), money(step.runs_usd)),
        ]),
      ]),
      ...(rest.length > 0 ? [`and ${counted(rest.length, "small step")}: ${dollars(rest)}`] : []),
    );
  }

  // who took it
  const parts = [
    ["main thread", found.parts.main],
    ["sub-agents", found.parts.subagents],
    ["runs", found.parts.runs],
  ] as const;
  block(
    "Who took it",
    textTable([
      head("part", "cost", "limit", "requests", "cache for 5 min", "for 1 h", "written again", "that cost"),
      ...parts
        .filter(([, part]) => part.requests > 0)
        .map(([name, part]) => [
          name,
          money(part.cost_usd),
          ...share(part.points),
          String(part.requests),
          tokens(part.cache.write_5m),
          tokens(part.cache.write_1h),
          part.cache.rewrites === 0
            ? ""
            : `${part.cache.rewrites}x, ${tokens(part.cache.rewritten_5m + part.cache.rewritten_1h)}`,
          part.cache.rewrites === 0 ? "" : money(part.cache.rewritten_usd),
        ]),
    ]),
  );
  const listed = <T extends { cost_usd: number | null }>(
    all: readonly T[],
    columns: string[],
    row: (one: T) => string[],
  ): string[] => {
    if (all.length === 0) return [];
    const more = all.slice(SHOWN);
    return [
      textTable([columns, ...all.slice(0, SHOWN).map(row)]),
      ...(more.length > 0 ? [`and ${more.length} more: ${dollars(more)} (all of them: --json)`] : []),
    ];
  };
  const lasted = (agent: SessionAgent): string => (agent.active_ms === null ? "n/a" : took(agent.active_ms));
  block(
    "Sub-agents",
    ...listed(
      found.agents,
      head("cost", "limit", "began", "worked", "calls", "failed", "model", "type", "agent"),
      (agent) => [
        money(agent.cost_usd),
        ...share(agent.points),
        clock(agent.started_at),
        lasted(agent),
        agent.calls === null ? "n/a" : String(agent.calls),
        agent.failed === null ? "n/a" : String(agent.failed),
        agent.model,
        agent.type ?? "",
        `${short(agent.agent_id)}${agent.session_id === id ? "" : ` of run ${short(agent.session_id)}`}`,
      ],
    ),
  );
  block(
    "Runs (claude -p)",
    ...listed(
      found.runs,
      head("cost", "limit", "began", "worked", "sub-agents", "project", "session", "name"),
      (run) => [
        money(run.cost_usd),
        ...share(run.points),
        clock(run.first_at),
        run.active_ms === null ? "n/a" : took(run.active_ms),
        run.sub_agents === 0 ? "" : String(run.sub_agents),
        run.host === null ? run.project : `${run.project} (${run.host})`,
        short(run.session_id),
        titleOf(run.session_id, run.host),
      ],
    ),
  );

  // what it waited for, and what went wrong
  const waits = found.waits ?? [];
  if (waits.length > 0) {
    block(
      "Longest calls",
      textTable([
        ["ran", "waited", "began", "tool", "by", "ended", ""],
        ...waits.map((call) => [
          took(call.ms ?? 0),
          call.queued_ms >= SHOWN_MS ? took(call.queued_ms) : "",
          clock(call.started_at),
          call.tool,
          who(call.session_id, call.agent_id),
          call.outcome.replace("_", " "),
          [noteOf(call), cut(extras.commandOf(call), COMMAND_CHARS)]
            .filter((part) => part !== "")
            .join(" · "),
        ]),
      ]),
    );
  }
  const sleeps = (found.sleeps ?? []).filter((sleep) => sleep.ms >= SHOWN_MS);
  if (sleeps.length > 0) {
    block(
      "Longest sleeps",
      textTable([
        ["for", "from", "to", "on"],
        ...sleeps.map((sleep) => [
          took(sleep.ms),
          clock(sleep.from),
          clock(sleep.to),
          sleep.on.map((kind) => (kind === "wakeup" ? "wake-up" : kind)).join(", "),
        ]),
      ]),
    );
  }
  const facts: string[] = [];
  if (calls !== null) {
    const after = calls.repeated_after_failure;
    const kinds = [
      `${calls.failed} failed`,
      `${calls.repeated} repeated${after > 0 ? ` (${after} after a failure)` : ""}`,
      ...(calls.refused > 0 ? [`${calls.refused} refused`] : []),
      ...(calls.stopped > 0 ? [`${calls.stopped} stopped`] : []),
      ...(calls.no_result > 0 ? [`${calls.no_result} without an end in the log`] : []),
    ];
    facts.push(`${counted(calls.count, "call")}: ${kinds.join(", ")}.`);
  }
  if (errors.count > 0) {
    const by = errors.by.map(({ error, status, count }) =>
      `${count}x ${error ?? "error"}${status === null ? "" : ` ${status}`}`.trim(),
    );
    const only = errors.only_errors;
    facts.push(
      `${counted(errors.count, "API error")}: ${by.join(", ")}.${only.turns > 0 ? ` ${counted(only.turns, "turn")} of nothing else took ${took(only.ms)}.` : ""}`,
    );
  }
  if ((errors.retry_ms ?? 0) >= SHOWN_MS) {
    facts.push(`Requests sent again took ${took(errors.retry_ms ?? 0)}, added up over all agents.`);
  }
  if (found.background_without_end !== null && found.background_without_end > 0) {
    const n = found.background_without_end;
    facts.push(
      `${counted(n, "background task")} ${n === 1 ? "has" : "have"} no end in the log: sleep on ${n === 1 ? "it" : "them"}, if any, is in "between turns".`,
    );
  }
  if (facts.length > 0) lines.push("", ...facts);

  if (found.streaks != null && found.streaks.length > 0) {
    block(
      "Most calls without you in between",
      textTable([
        ["calls", "from", "to", "for", "failed", "repeated"],
        ...found.streaks.map((streak) => [
          String(streak.calls),
          clock(streak.from),
          clock(streak.to),
          took(streak.ms),
          String(streak.failed),
          String(streak.repeated),
        ]),
      ]),
    );
  }
  if (found.call_list != null && found.call_list.length > 0) {
    const seconds = (call: SessionListedCall): string =>
      localTime(call.started_at, timezone).slice(oneDay ? 11 : 5) + call.started_at.slice(16, 19);
    block(
      "All calls",
      textTable([
        ["began", "ran", "waited", "tool", "by", "ended", ""],
        ...found.call_list.map((call) => [
          seconds(call),
          call.ms === null ? "n/a" : took(call.ms),
          call.queued_ms >= SHOWN_MS ? took(call.queued_ms) : "",
          call.tool,
          who(call.session_id, call.agent_id),
          call.outcome.replace("_", " "),
          [call.repeated ? "repeated" : "", noteOf(call)].filter((part) => part !== "").join(" · "),
        ]),
      ]),
    );
  }

  lines.push("", ...notesOf(found, local));
  return `${lines.join("\n").trimEnd()}\n`;
}

const noteOf = (call: SessionCall): string =>
  call.over_own_limit
    ? "longer than it may run: the Mac may have been asleep"
    : call.asked === "untold"
      ? "with the time until you allowed it"
      : "";

/** The cost of some parts together. */
function dollars(parts: readonly { cost_usd: number | null }[]): string {
  if (parts.every((part) => part.cost_usd === null)) return money(null);
  return money(parts.reduce((sum, part) => sum + Math.round((part.cost_usd ?? 0) * 100), 0) / 100);
}

/** From this length on a call is likelier to hold a sleep of the Mac than work. */
const LONG_CALL_MS = 2 * 3_600_000;

/** What is not known and why, and how sure the rest is. */
function notesOf(found: SessionObject, local: (iso: string) => string): string[] {
  const { transcripts, use, errors } = found;
  const notes: string[] = [];
  if (found.calls === null) {
    notes.push(
      found.session.host === null
        ? "The transcript of this session is gone: Claude Code deletes old ones. Its time, calls and waits went with it; the rest is from the history."
        : "The transcript of this session is on another computer, and its time, calls and waits with it; the rest is from the history.",
    );
  } else {
    if (transcripts.missing > 0) {
      notes.push(
        `The transcripts of ${transcripts.missing} of ${use.sessions} sessions are not here, so the time is not known, and the calls are the ones of the others.`,
      );
    }
    if (errors.retry_ms === null) {
      notes.push(
        "How long requests sent again took is not known: a session here has no cost figure yet, or it goes on from another one.",
      );
    }
  }
  if (found.waits?.some((call) => !call.over_own_limit && (call.ms ?? 0) >= LONG_CALL_MS)) {
    notes.push(
      "A call here took hours by the clock of the log, which goes on while a Mac sleeps: it may have worked for less.",
    );
  }
  if (use.unpriced_tokens > 0) {
    notes.push(`${use.unpriced_tokens} tokens are of a model without a price: they are in no cost here.`);
  }
  if (use.points === null) {
    notes.push(
      "Its part of the 5-hour limit is not known: no reading of the limit covers work of it that has a price.",
    );
  } else {
    notes.push(
      "The percents of the limit are an estimate, shared out by cost. claude.ai and computers Meter does not read use the same limit, so the part may be smaller.",
    );
    if ((found.cost_outside_windows_usd ?? 0) > 0) {
      notes.push(
        `${money(found.cost_outside_windows_usd)} of the work lies in no 5-hour window with a reading: it has no percent.`,
      );
    }
  }
  if (found.logs_read_at !== null) {
    notes.push(`The logs were last read at ${local(found.logs_read_at)}: what came after is not in this.`);
  }
  return notes;
}

function withTitles(found: SessionObject, titleOf: Extras["titleOf"]): SessionObject {
  const named = <T extends { session_id: string; host: string | null }>(
    one: T,
  ): T & { title: string | null } => ({
    ...one,
    title: one.host === null ? titleOf(one.session_id) : null,
  });
  return { ...found, session: named(found.session), runs: found.runs.map(named) };
}

// `meter session`: what one session did with its time and money, with everything it started. Read-only and on this Mac only: it
// opens the store read-only, takes no lock and reads the transcripts at that moment; nothing of them is stored.
export const session: Command = {
  name: ["session"],
  flags: { calls: "boolean", commands: "boolean", titles: "boolean" },
  positionals: 1,
  run({ flags, args, config, io }) {
    const refuse = (sentence: string): number => {
      io.err(sentence);
      return 2;
    };
    const word = args[0];
    if (word === undefined) {
      return refuse("session: say which one: its id, the first 8 characters of it, or current\n");
    }
    if (word !== "current" && !SESSION_ID.test(word)) {
      return refuse(
        `session: unexpected argument "${word}": not a session id (8 characters or more) and not current\n`,
      );
    }
    if (flags.commands === true && flags.json === true) {
      return refuse("session: --commands is for this terminal only and does not go together with --json\n");
    }
    const asked = word === "current" ? (io.env.CLAUDE_CODE_SESSION_ID ?? "") : word;
    if (!SESSION_ID.test(asked)) {
      return refuse(
        "session: current is known only inside Claude Code, where CLAUDE_CODE_SESSION_ID names the session\n",
      );
    }
    const reader = openReader(config.dbPath);
    try {
      if (neverHadLogs(reader, config)) return refuse(noLogsLine(config.claudeDir));
      const notRead = notReadLine(reader, config);
      if (notRead !== null) return refuse(notRead);
      if (reader === null)
        return refuse(`session: no store at ${config.dbPath}; run \`meter ingest\` first\n`);
      const [sessionId, ...others] = findSessions(reader, asked);
      if (sessionId === undefined) {
        return refuse(
          transcriptOf(config.claudeDir, asked) === null
            ? `session: no session in the history has the id ${asked} or begins with it\n`
            : `session: the transcript of ${asked} is here and not read yet: run \`meter ingest\`, then this again\n`,
        );
      }
      if (others.length > 0) {
        return refuse(
          `session: ${others.length + 1} sessions begin with ${asked}: ${[sessionId, ...others].join(", ")}\n`,
        );
      }
      const details = new Map(
        [sessionId, ...readSessionsBelow(reader, sessionId)].map((id) => [
          id,
          readSessionDetail(config.claudeDir, id, { commands: flags.commands === true }),
        ]),
      );
      const [found] = explainSessions(reader, config, [{ sessionId, details }], {
        now: nowIso(io.env),
        home: io.env.HOME || homedir(),
        calls: flags.calls === true,
      });
      const titleOf = (id: string): string | null => readSessionTitle(config.claudeDir, id);
      if (flags.json === true) {
        io.out(
          `${JSON.stringify(flags.titles === true ? withTitles(found as SessionObject, titleOf) : found)}\n`,
        );
        return 0;
      }
      io.out(sessionText(found as SessionObject, { titleOf, commandOf: commandsOf(details) }));
      const source = createClaudeCodeSource();
      if (isParserBehind(reader, { source: source.name, version: source.parserVersion })) {
        io.out(
          "Its runs and turns can be missing: this version of Meter has not read all logs. Run `meter ingest` once.\n",
        );
      }
      return 0;
    } finally {
      reader?.close();
    }
  },
};
