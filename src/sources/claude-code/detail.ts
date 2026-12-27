import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isObject, isoTime, type Json, text } from "./fields.js";
import { forEachLine } from "./lines.js";
import { transcriptOf } from "./title.js";

// What one session did, read from its transcript when a person asks for it: the calls, when each thread worked, and what ran in the
// background. Times, tool names, ids and outcomes only; nothing here is stored. All times are epoch milliseconds. It gives all that
// the files hold, also what a fork copied from its source: whose that is, the store knows.

export type Stretch = readonly [from: number, to: number];

/** `refused`: a rule or a person said no, it never ran. `stopped`: interrupted or cancelled. `no_result`: its end is not in the log. */
export type CallOutcome = "ok" | "failed" | "refused" | "stopped" | "no_result";

export interface CallDetail {
  id: string;
  /** the name as the log has it; `other` when it is not of the shape of a name */
  tool: string;
  /** it asks a person something (a question, a plan): it never runs */
  question: boolean;
  /** when the answer that holds it was written; it is open from here on */
  startedAt: number;
  /** when it began to run, if that is known to be another time */
  startedRunningAt: number | null;
  /** the log says so itself; else `startedRunningAt` is the end of the Bash call before it */
  startSaid: boolean;
  endedAt: number | null;
  outcome: CallOutcome;
  /** the same tool with the same input as an earlier call of this thread */
  repeated: boolean;
  /** and the last one of those had failed before this one began */
  repeatedAfterFailure: boolean;
  /** Bash: it ran more than half a minute longer than its own `timeout` */
  overOwnLimit: boolean;
  /** only with the option `commands`: the first line of a Bash command */
  command?: string;
}

/** The main thread of a session, or one of its sub-agents. */
export interface ThreadDetail {
  /** null: the main thread */
  agentId: string | null;
  calls: CallDetail[];
  /** when it worked: a call was open, or it waited for the model; in no order, and some overlap */
  active: Stretch[];
  /** the part of `active` in which the model was at work */
  waitedForModel: Stretch[];
  backgrounds: BackgroundStart[];
  /** the ends of background tasks as this thread knows them: it was told, it stopped the task, or a monitor's time was up by then */
  backgroundEnds: { id: string; at: number }[];
  /** wake-ups it set for itself */
  wakeUps: { at: number; dueAt: number }[];
}

export interface BackgroundStart {
  id: string;
  kind: "command" | "monitor";
  at: number;
}

export interface SessionDetail {
  /** the main thread first */
  threads: ThreadDetail[];
  /** the time of retried requests in Claude Code's last cost figure, added up over all agents; null: there is none */
  retryMs: number | null;
}

/** The two calls that ask a person something. */
const QUESTIONS: ReadonlySet<string> = new Set(["AskUserQuestion", "ExitPlanMode"]);
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
const OVER_LIMIT_MS = 30_000;
/** The longest time Claude Code gives a command as it comes: one that names no time of its own has less. */
const LONGEST_COMMAND_MS = 600_000;
/** Lines that hold no record this reader needs, and most of the bytes of a transcript. */
const PASSED_OVER = '{"type":"api-request';

const timeOf = (value: unknown): number | null => {
  const iso = isoTime(value);
  return iso === null ? null : Date.parse(iso);
};

function blocks(record: Json, type: string): Json[] {
  const content = isObject(record.message) ? record.message.content : null;
  return Array.isArray(content) ? content.filter((block) => isObject(block) && block.type === type) : [];
}

/** The background task that the result of a call began: a Bash command, by request or moved there, or a monitor. */
export function backgroundStart(record: Json, toolName: string): BackgroundStart | null {
  const result = isObject(record.toolUseResult) ? record.toolUseResult : {};
  const kind = toolName === "Bash" ? "command" : toolName === "Monitor" ? "monitor" : null;
  const id = text(kind === "command" ? result.backgroundTaskId : result.taskId);
  const at = timeOf(record.timestamp);
  return kind === null || id === null || at === null ? null : { id, kind, at };
}

/** When a monitor's time is up; null: it has none. Claude Code's notice of it has no status, so nothing else tells this end. */
function monitorTimeUp(record: Json, startedAt: number): number | null {
  const { persistent, timeoutMs } = isObject(record.toolUseResult) ? record.toolUseResult : {};
  return persistent === false && typeof timeoutMs === "number" ? startedAt + timeoutMs : null;
}

const NOTICE = "<task-notification>";
/** The head of a notification: the task, then its status, before any text that a program or a person wrote. */
const NOTICE_HEAD =
  /^<task-notification>\s*<task-id>([^<]+)<\/task-id>\s*(?:<(tool-use-id|output-file)>[^<]*<\/\2>\s*)*<status>[a-z_-]+<\/status>/;

function plainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((block) => (isObject(block) ? (text(block.text) ?? "") : "")).join("");
}

/**
 * The end of a background task, from any of the records that tell it. A notification without a status is an event of a task
 * that goes on. The queue holds what a person typed too, so there the whole text has to be the notification.
 */
export function backgroundEnd(record: Json): { id: string; at: number } | null {
  let said = "";
  let at = timeOf(record.timestamp);
  if (record.type === "queue-operation" && record.operation === "enqueue") {
    said = plainText(record.content).trim();
    if (!said.endsWith("</task-notification>")) return null;
  } else if (record.type === "attachment" && isObject(record.attachment)) {
    const { type, commandMode, prompt } = record.attachment;
    if (type !== "queued_command" || commandMode !== "task-notification") return null;
    said = plainText(prompt);
  } else if (
    record.type === "user" &&
    isObject(record.origin) &&
    record.origin.kind === "task-notification"
  ) {
    said = plainText(isObject(record.message) ? record.message.content : null);
    said = said.slice(Math.max(0, said.indexOf(NOTICE)));
    // the record is written when the session gets to it; this is when it was sent
    at = timeOf(record.sentAtMs) ?? at;
  }
  const id = NOTICE_HEAD.exec(said.trimStart())?.[1];
  return id === undefined || at === null ? null : { id, at };
}

function outcomeOf(record: Json, result: Json): CallOutcome {
  const denial = text(record.toolDenialKind);
  const said = isObject(record.permissionDecision) ? record.permissionDecision.decision : null;
  if (denial === "interrupted" || denial === "cancelled") return "stopped";
  if (denial !== null || said === "reject") return "refused";
  if (isObject(record.toolUseResult) && record.toolUseResult.interrupted === true) return "stopped";
  return result.is_error === true ? "failed" : "ok";
}

/**
 * The longest wait for the model that counts as work. The log has no word for a Mac that fell asleep in the middle of an answer.
 * Of 900,000 answers in real logs none that wrote more than 2,700 tokens took longer than this, and the longest one of all
 * (128,000 tokens) was done in 20 minutes.
 */
const ANSWER_MAX_MS = 30 * 60_000;

/** What a record means for the activity of its thread. */
type Step =
  | { at: number; kind: "prompt" | "nothing" }
  | { at: number; kind: "results"; calls: CallDetail[] }
  | { at: number; kind: "answer"; message: string | null; calls: CallDetail[] }
  | { at: number; kind: "compaction"; ms: number };

/**
 * When a thread worked. It works while a call is open, and from a prompt or the last open call's result to the next answer; the
 * records of one answer are one stretch. After an answer without a call it is idle until something is sent to it. What was
 * still waited for when a new prompt came was given up at the last record before it: a session that was killed and started
 * again hours later did not work in between. A prompt can carry a time before that last record (the summary of a compaction has the
 * one of the turn's prompt): the wait begins at the record then. Only records of the conversation count as that last one, for a restart writes others
 * before its first prompt. A wait for the model of more than `ANSWER_MAX_MS` is no work: the Mac slept, or nothing came.
 */
function activity(steps: readonly Step[]): Pick<ThreadDetail, "active" | "waitedForModel"> {
  const calls: Stretch[] = [];
  const model: Stretch[] = [];
  const open = new Set<CallDetail>();
  let withoutResult: CallDetail[] = [];
  let waitingFrom: number | null = null;
  let answered: { message: string | null; at: number } | null = null;
  let last = 0;
  const giveUp = (): void => {
    if (waitingFrom !== null) model.push([waitingFrom, last]);
    for (const call of withoutResult) calls.push([call.startedAt, last]);
    waitingFrom = null;
    withoutResult = [];
    answered = null;
  };
  for (const step of steps) {
    if (step.kind === "compaction") {
      model.push([step.at - step.ms, step.at]);
      continue;
    }
    if (step.kind === "prompt") {
      giveUp();
      if (open.size === 0) waitingFrom = Math.max(step.at, last);
    } else if (step.kind === "results") {
      for (const call of step.calls) {
        open.delete(call);
        calls.push([call.startedAt, step.at]);
      }
      if (open.size === 0) waitingFrom ??= step.at;
    } else if (step.kind === "answer") {
      if (waitingFrom !== null) model.push([waitingFrom, step.at]);
      if (answered !== null && answered.message !== null && answered.message === step.message)
        model.push([answered.at, step.at]);
      waitingFrom = null;
      answered = { message: step.message, at: step.at };
      for (const call of step.calls) {
        if (call.endedAt === null) withoutResult.push(call);
        else open.add(call);
      }
    }
    last = Math.max(last, step.at);
  }
  giveUp();
  const answers = model.filter(([from, to]) => to - from <= ANSWER_MAX_MS);
  return { active: [...calls, ...answers], waitedForModel: answers };
}

/** What is kept of a call's input while a file is read. */
interface Input {
  hash: string;
  /** the answer that holds the call */
  message: string | null;
  timeout: number | null;
  /** TaskStop: the background task it stops */
  stops: string | null;
}

/** The calls of one answer that queue: Bash runs one after another, though each is open from the start. */
function whenTheyRan(calls: readonly CallDetail[], inputs: ReadonlyMap<string, Input>): void {
  const before = new Map<string, CallDetail[]>();
  for (const call of calls) {
    const input = inputs.get(call.id);
    if (call.tool !== "Bash" || input === undefined) continue;
    if (input.message !== null) {
      const earlier = before.get(input.message) ?? [];
      if (call.startedRunningAt === null) {
        for (const { endedAt } of earlier) {
          if (endedAt === null || endedAt <= call.startedAt || endedAt > (call.endedAt ?? 0)) continue;
          call.startedRunningAt = Math.max(call.startedRunningAt ?? 0, endedAt);
        }
      }
      before.set(input.message, [...earlier, call]);
    }
    if (call.endedAt !== null) {
      const ran = call.endedAt - (call.startedRunningAt ?? call.startedAt);
      call.overOwnLimit = ran > (input.timeout ?? LONGEST_COMMAND_MS) + OVER_LIMIT_MS;
    }
  }
}

function markRepeats(calls: readonly CallDetail[], inputs: ReadonlyMap<string, Input>): void {
  const seen = new Map<string, CallDetail>();
  for (const call of calls) {
    const hash = inputs.get(call.id)?.hash ?? "";
    const earlier = seen.get(hash);
    if (earlier !== undefined) {
      call.repeated = true;
      call.repeatedAfterFailure =
        earlier.outcome === "failed" && (earlier.endedAt ?? Number.POSITIVE_INFINITY) <= call.startedAt;
    }
    seen.set(hash, call);
  }
}

function firstLine(command: unknown): string {
  return typeof command === "string" ? (command.trim().split("\n")[0] ?? "").trim() : "";
}

interface FileDetail extends Omit<ThreadDetail, "agentId"> {
  retryMs: number | null;
}

function readFile(path: string, main: boolean, commands: boolean): FileDetail {
  const steps: Step[] = [];
  const calls = new Map<string, CallDetail>();
  const inputs = new Map<string, Input>();
  /** `call-started` stands before the call it is about */
  const began = new Map<string, number>();
  const found: Omit<FileDetail, "active" | "waitedForModel" | "calls"> = {
    backgrounds: [],
    backgroundEnds: [],
    wakeUps: [],
    retryMs: null,
  };
  // a fork sub-agent's file opens with the call of its parent, before its own first record
  let inherited = false;

  const callOf = (block: Json, at: number, message: string | null): CallDetail | null => {
    const id = text(block.id);
    if (id === null || calls.has(id)) return null;
    const name = typeof block.name === "string" && TOOL_NAME.test(block.name) ? block.name : "other";
    const input = isObject(block.input) ? block.input : {};
    const call: CallDetail = {
      id,
      tool: name,
      question: QUESTIONS.has(name),
      startedAt: at,
      startedRunningAt: null,
      startSaid: false,
      endedAt: null,
      outcome: "no_result",
      repeated: false,
      repeatedAfterFailure: false,
      overOwnLimit: false,
      ...(commands && name === "Bash" ? { command: firstLine(input.command) } : {}),
    };
    calls.set(id, call);
    inputs.set(id, {
      hash: createHash("sha256")
        .update(JSON.stringify([block.name, input]))
        .digest("base64"),
      message,
      timeout: name === "Bash" && typeof input.timeout === "number" ? input.timeout : null,
      stops: name === "TaskStop" ? text(input.task_id) : null,
    });
    return call;
  };

  const answer = (record: Json, at: number): void => {
    if (inherited) return;
    const message = isObject(record.message) ? record.message : {};
    if (message.model === "<synthetic>" && record.isApiErrorMessage !== true) return;
    const id = text(message.id);
    const made = blocks(record, "tool_use").map((block) => callOf(block, at, id));
    steps.push({ at, kind: "answer", message: id, calls: made.filter((call) => call !== null) });
  };

  const user = (record: Json, at: number): void => {
    inherited = false;
    const results = blocks(record, "tool_result");
    if (results.length === 0) {
      steps.push({ at, kind: "prompt" });
      return;
    }
    const ended: CallDetail[] = [];
    for (const result of results) {
      const call = calls.get(text(result.tool_use_id) ?? "");
      if (call === undefined || call.endedAt !== null) continue;
      call.endedAt = Math.max(at, call.startedAt);
      call.outcome = outcomeOf(record, result);
      ended.push(call);
      const background = backgroundStart(record, call.tool);
      if (background !== null) found.backgrounds.push(background);
      const timeUp = background?.kind === "monitor" ? monitorTimeUp(record, at) : null;
      if (background !== null && timeUp !== null)
        found.backgroundEnds.push({ id: background.id, at: timeUp });
      const stopped = call.outcome === "ok" ? (inputs.get(call.id)?.stops ?? null) : null;
      if (stopped !== null) found.backgroundEnds.push({ id: stopped, at });
      const dueAt =
        call.tool === "ScheduleWakeup" && isObject(record.toolUseResult)
          ? timeOf(record.toolUseResult.scheduledFor)
          : null;
      if (dueAt !== null) found.wakeUps.push({ at, dueAt });
    }
    steps.push({ at, kind: "results", calls: ended });
  };

  forEachLine(path, (line) => {
    if (line.startsWith(PASSED_OVER)) return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    // an old version wrote sub-agents into the file of the main thread
    if (!isObject(record) || (main && record.isSidechain === true)) return;
    if (record.type === "fork-context-ref") inherited = true;
    if (record.type === "cost-state") {
      const { totalAPIDuration: all, totalAPIDurationWithoutRetries: first } = record;
      const known = typeof all === "number" && typeof first === "number" && all >= first;
      found.retryMs = known ? Math.round(all - first) : null;
    }
    const at = timeOf(record.timestamp);
    if (at === null) return;
    const end = backgroundEnd(record);
    if (end !== null) found.backgroundEnds.push(end);
    if (record.type === "assistant") answer(record, at);
    else if (record.type === "user") user(record, at);
    else if (record.type === "call-started") {
      began.set(text(record.toolUseId) ?? "", at);
      steps.push({ at, kind: "nothing" });
    } else if (record.type === "system" && record.subtype === "compact_boundary") {
      const ms = isObject(record.compactMetadata) ? record.compactMetadata.durationMs : null;
      if (typeof ms === "number" && ms > 0) steps.push({ at, kind: "compaction", ms: Math.round(ms) });
    }
  });

  const all = [...calls.values()];
  for (const call of all) {
    const at = began.get(call.id);
    if (at === undefined) continue;
    call.startedRunningAt = Math.min(Math.max(at, call.startedAt), call.endedAt ?? Number.POSITIVE_INFINITY);
    call.startSaid = true;
  }
  whenTheyRan(all, inputs);
  markRepeats(all, inputs);
  return { ...found, calls: all, ...activity(steps) };
}

const AGENT_FILE = /^agent-(.+)\.jsonl$/;

/** The files of a session's sub-agents: at any depth under the folder with its id, in any project folder (a session can move). */
function agentFiles(claudeDir: string, sessionId: string): { agentId: string; path: string }[] {
  const found: { agentId: string; path: string }[] = [];
  const walked = new Set<string>();
  const walk = (dir: string): void => {
    try {
      const real = realpathSync(dir);
      if (walked.has(real)) return;
      walked.add(real);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const agentId = AGENT_FILE.exec(entry.name)?.[1];
        if (entry.isDirectory()) walk(join(dir, entry.name));
        else if (agentId !== undefined) found.push({ agentId, path: join(dir, entry.name) });
      }
    } catch {
      // no such folder here, or one that may not be read
    }
  };
  const projects = join(claudeDir, "projects");
  for (const slug of readdirSync(projects)) {
    const folder = join(projects, slug, sessionId);
    if (existsSync(folder)) walk(folder);
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** What a session and its sub-agents did; null: its transcript is not on this Mac. The sessions it started are not in it. */
export function readSessionDetail(
  claudeDir: string,
  sessionId: string,
  options: { commands?: boolean } = {},
): SessionDetail | null {
  const path = transcriptOf(claudeDir, sessionId);
  if (path === null) return null;
  const commands = options.commands === true;
  try {
    const { retryMs, ...main } = readFile(path, true, commands);
    const threads: ThreadDetail[] = [{ agentId: null, ...main }];
    for (const file of agentFiles(claudeDir, sessionId)) {
      const { retryMs: _none, ...thread } = readFile(file.path, false, commands);
      threads.push({ agentId: file.agentId, ...thread });
    }
    return { threads, retryMs };
  } catch {
    // Claude Code deletes old transcripts, also while this reads
    return null;
  }
}
