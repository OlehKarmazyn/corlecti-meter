import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Look, type OpenWork, SESSION_STATUSES, type SessionFacts } from "../../rollup/waiting.js";
import type { Exec } from "../../secrets/index.js";
import { isObject, type Json, text } from "./fields.js";
import { forEachLine } from "./lines.js";
import { transcriptOf } from "./title.js";

// The sessions that live on this Mac and what each of them has set going and not got back. Life is told by the file Claude Code
// keeps per process and by `ps`; the rest by the transcript, read at the moment of the question. Only ids, times and kinds leave
// this file. Beside a session file lies a `.key` file with a token: only a name made of digits and `.json` is ever opened.

const SESSION_FILE = /^(\d+)\.json$/;
const ID = /^[\w-]+$/;
/** The highest process id macOS gives. One above it makes `ps` fail for all of them. */
const MAX_PID = 99_999;

/** What a session file is read for. Its folder, its name and everything else in it stay there. */
interface SessionFile {
  pid: number;
  procStart: string;
  sessionId: string;
  startedAt: number;
  /** when this session began in this process: after a `/clear` later than the process */
  beganAt: number;
  status: string;
  statusAt: number;
}

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(new Date(value).getTime());

/** `ps` pads a day of one digit with a blank. */
const oneBlank = (value: string): string => value.trim().replace(/\s+/g, " ");

const iso = (time: number): string => new Date(time).toISOString();

/** How long after its process a session writes `startedAt`, at most. */
const SAME_START_MS = 60_000;

/**
 * Whether the process that has the pid now is the one the file is about. Null: it began when the file says so, but the file
 * writes that in words this version does not know, so nothing can be said of the session.
 */
function isSameProcess(file: SessionFile, start: string | undefined): boolean | null {
  if (start === undefined) return false;
  if (start === file.procStart) return true;
  return Math.abs(Date.parse(`${start} UTC`) - file.startedAt) <= SAME_START_MS ? null : false;
}

/** Null: not the shape this version knows. */
function sessionFile(path: string, pid: number): SessionFile | null {
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    return null;
  }
  if (!isObject(file) || file.pidDomain !== "darwin" || file.pid !== pid || pid < 1 || pid > MAX_PID)
    return null;
  const { sessionId, startedAt, statusUpdatedAt: statusAt, sessionSince } = file;
  const procStart = text(file.procStart);
  const status = text(file.status);
  if (typeof sessionId !== "string" || !ID.test(sessionId) || procStart === null || status === null)
    return null;
  if (!isTime(startedAt) || !isTime(statusAt)) return null;
  if (sessionSince !== undefined && !isTime(sessionSince)) return null;
  const beganAt = Math.max(startedAt, sessionSince ?? startedAt);
  return { pid, procStart: oneBlank(procStart), sessionId, startedAt, beganAt, status, statusAt };
}

const PS_ROW = /^\s*(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s*$/;

/** When each process began, as `ps` says it in UTC and English; null: it did not answer as expected. */
async function processStarts(exec: Exec, pids: readonly number[]): Promise<Map<number, string> | null> {
  // Meter's own pid is always there, so a call that fails means that `ps` failed, not that nobody lives
  const asked = [process.pid, ...pids].join(",");
  const args = ["LC_ALL=C", "TZ=UTC", "/bin/ps", "-o", "pid=,lstart=", "-p", asked];
  const starts = new Map<number, string>();
  try {
    for (const line of (await exec("/usr/bin/env", args)).stdout.split("\n")) {
      if (line.trim() === "") continue;
      const row = PS_ROW.exec(line);
      if (row === null) return null;
      starts.set(Number(row[1]), oneBlank(row[2] as string));
    }
  } catch {
    return null;
  }
  return starts.has(process.pid) ? starts : null;
}

/** When the Mac last woke (epoch ms), 0: not since it started; null: it is not said. No clock of Node leaves sleep out. */
async function lastWake(exec: Exec): Promise<number | null> {
  try {
    const said = (await exec("/usr/sbin/sysctl", ["-n", "kern.waketime"])).stdout;
    const seconds = /^\{ sec = (\d{1,11}), usec = \d+ \}/.exec(said)?.[1];
    return seconds === undefined ? null : Number(seconds) * 1000;
  } catch {
    return null;
  }
}

/**
 * Looks at the sessions of `claudeDir`. Without its folder of sessions no program is started. `sessionId`: that one session
 * alone, so no other transcript is read and the Mac is not asked when it woke.
 */
export async function lookAtSessions(input: {
  claudeDir: string;
  exec: Exec;
  now: string;
  sessionId?: string;
}): Promise<Look> {
  const { claudeDir, exec, now, sessionId } = input;
  const folder = join(claudeDir, "sessions");
  const untold = (reason: string, noFolder = false): Look => ({ told: false, reason, noFolder });
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? untold(
          "Claude Code keeps no list of its running sessions on this Mac, so nobody can tell which waits.",
          true,
        )
      : untold("The list of running sessions of Claude Code cannot be read.");
  }
  const files: SessionFile[] = [];
  let notTold = 0;
  for (const name of names) {
    const pid = SESSION_FILE.exec(name)?.[1];
    if (pid === undefined) continue;
    try {
      const file = sessionFile(join(folder, name), Number(pid));
      // one that cannot be read may be the one asked for: it counts either way
      if (file === null) notTold++;
      else if (sessionId === undefined || file.sessionId === sessionId) files.push(file);
    } catch {
      // it ended between the list and the look
    }
  }
  if (files.length === 0 && notTold > 0)
    return untold("This version of Meter does not know how Claude Code lists its running sessions.");

  const [starts, woke] = await Promise.all([
    processStarts(
      exec,
      files.map((file) => file.pid),
    ),
    sessionId === undefined ? lastWake(exec) : 0,
  ]);
  if (starts === null) return untold("macOS did not say which processes run (ps).");
  if (woke === null) return untold("macOS did not say when this Mac last woke up (sysctl).");

  const live = new Map<string, SessionFile>();
  for (const file of files) {
    const same = isSameProcess(file, starts.get(file.pid));
    if (same === null) notTold++;
    if (same !== true) continue;
    const held = live.get(file.sessionId);
    if (held === undefined || held.startedAt < file.startedAt) live.set(file.sessionId, file);
  }
  const sessions: SessionFacts[] = [];
  for (const file of live.values()) {
    const status = SESSION_STATUSES.find((word) => word === file.status);
    if (status === undefined) {
      notTold++;
      continue;
    }
    try {
      const work = workOf(claudeDir, file, Date.parse(now));
      sessions.push({
        sessionId: file.sessionId,
        pid: file.pid,
        status,
        statusAt: iso(file.statusAt),
        ...work,
      });
    } catch {
      notTold++;
    }
  }
  // none of those that live could be read: "nobody waits" would be a guess
  if (sessions.length === 0 && notTold > 0)
    return untold("This version of Meter does not know how Claude Code lists its running sessions.");
  return { told: true, sessions, notTold, wokeAt: woke === 0 ? null : iso(woke) };
}

type CallKind = "command" | "tool" | "agent" | "question";

const CALL_KINDS: Readonly<Record<string, CallKind>> = {
  Bash: "command",
  Agent: "agent",
  Task: "agent",
  AskUserQuestion: "question",
  ExitPlanMode: "question",
};

interface Call {
  name: string;
  at: number;
}

/** What one transcript says, of the main thread or of one sub-agent. Every time is of the call that set the thing going. */
interface Records {
  /** the last record of the chat or queued message */
  lastAt: number | null;
  /** calls without a result, unless the turn they were made in is over */
  calls: Map<string, { kind: CallKind; at: number }>;
  /** `until`: a Monitor with a time of its own runs no longer than that (epoch ms); null: none is known */
  background: { taskId: string; callId: string; at: number; until: number | null }[];
  /** sub-agents that run beside the turn; `again`: one that had ended was opened again, and when */
  launches: { agentId: string; at: number; again: number | null }[];
  ends: { taskId: string; at: number }[];
  wakeup: { callId: string; at: number; until: number } | null;
  personAt: number | null;
}

/** Only these records are looked into. Others repeat whole messages or are written hours after the work. */
const WANTED = /"type":"(?:user|assistant|queue-operation|cost-state)"/;

const contentOf = (record: Json, type: string): Json[] => {
  const content = isObject(record.message) ? record.message.content : null;
  return Array.isArray(content) ? content.filter((block) => isObject(block) && block.type === type) : [];
};

/** The tasks a queued notice says have ended. An event of a Monitor has no status and ends nothing; its text comes later. */
function endedTasks(content: unknown): string[] {
  if (typeof content !== "string" || !content.startsWith("<task-notification>")) return [];
  const head = content.split("<summary>", 1)[0] as string;
  if (!/<status>(?:completed|failed|killed|stopped)<\/status>/.test(head)) return [];
  return [...head.matchAll(/<task-id>([\w-]+)<\/task-id>/g)].map((found) => found[1] as string);
}

function readRecords(path: string): Records {
  const made = new Map<string, Call>();
  const found: Records = {
    lastAt: null,
    calls: new Map(),
    background: [],
    launches: [],
    ends: [],
    wakeup: null,
    personAt: null,
  };

  const answered = (id: string, told: Json, at: number): void => {
    const call = made.get(id);
    if (call === undefined) return;
    const taskId = text(told.backgroundTaskId) ?? (call.name === "Monitor" ? text(told.taskId) : null);
    // a Monitor that runs out of its time gets a notice without a status, like that of an event
    const until = told.persistent === false && isTime(told.timeoutMs) ? at + told.timeoutMs : null;
    if (taskId !== null) found.background.push({ taskId, callId: id, at: call.at, until });
    if (told.isAsync === true && text(told.agentId) !== null)
      found.launches.push({ agentId: told.agentId as string, at: call.at, again: null });
    const revived = text(told.resumedAgentId) ?? text(told.revivedAgentId);
    if (revived !== null) found.launches.push({ agentId: revived, at: call.at, again: at });
    if (call.name !== "ScheduleWakeup") return;
    if (told.stopped === true) found.wakeup = null;
    else if (isTime(told.scheduledFor)) found.wakeup = { callId: id, at: call.at, until: told.scheduledFor };
  };

  forEachLine(path, (line) => {
    if (!WANTED.test(line)) return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObject(record)) return;
    if (record.type === "cost-state") {
      // the process that made these calls came to its end
      found.calls.clear();
      return;
    }
    const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN;
    if (Number.isNaN(at)) return;
    if (record.type === "queue-operation" && record.operation === "enqueue") {
      for (const taskId of endedTasks(record.content)) found.ends.push({ taskId, at });
    } else if (record.type === "assistant") {
      for (const { id, name, input } of contentOf(record, "tool_use")) {
        if (typeof id !== "string" || !ID.test(id) || typeof name !== "string" || made.has(id)) continue;
        made.set(id, { name, at });
        const kind = Object.hasOwn(CALL_KINDS, name) ? (CALL_KINDS[name] as CallKind) : "tool";
        found.calls.set(id, { kind, at });
        const stopped = name === "TaskStop" && isObject(input) ? text(input.task_id) : null;
        if (stopped !== null) found.ends.push({ taskId: stopped, at });
      }
    } else if (record.type === "user") {
      if (text(record.turnOrigin) !== null) {
        found.calls.clear();
        found.wakeup = null;
        if (record.turnOrigin === "human") found.personAt = at;
      }
      const results = contentOf(record, "tool_result");
      for (const { tool_use_id: id } of results) if (typeof id === "string") found.calls.delete(id);
      const id = results.length === 1 ? results[0]?.tool_use_id : null;
      if (typeof id === "string" && isObject(record.toolUseResult)) answered(id, record.toolUseResult, at);
    } else return;
    if (found.lastAt === null || at > found.lastAt) found.lastAt = at;
  });
  return found;
}

const AGENT_FILE = /^agent-([\w-]+)\.(?:jsonl|(meta)\.json)$/;

/** The files of a session's sub-agents. */
interface AgentFiles {
  /** agent id -> its transcript */
  transcripts: Map<string, string>;
  /** agent id -> its `.meta.json` */
  metas: Map<string, string>;
  /** when any file here was last written */
  writtenAt: number | null;
}

function agentFiles(folder: string): AgentFiles {
  const files: AgentFiles = { transcripts: new Map(), metas: new Map(), writtenAt: null };
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true, recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const written = Math.floor(statSync(path).mtimeMs);
    if (files.writtenAt === null || written > files.writtenAt) files.writtenAt = written;
    const name = AGENT_FILE.exec(entry.name);
    if (name !== null) (name[2] === "meta" ? files.metas : files.transcripts).set(name[1] as string, path);
  }
  return files;
}

/** The sub-agents that are not finished, by the call that opened them and the sub-agent (null: the main thread) that made it. */
function unfinished(metas: AgentFiles["metas"]): Map<string, { agentId: string; parent: string | null }> {
  const byCall = new Map<string, { agentId: string; parent: string | null }>();
  for (const [agentId, path] of metas) {
    let meta: unknown;
    try {
      meta = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    if (!isObject(meta) || meta.finished === true) continue;
    const callId = text(meta.toolUseId);
    if (callId !== null) byCall.set(callId, { agentId, parent: text(meta.parentAgentId) });
  }
  return byCall;
}

const MAIN = "";

/** What the session has open: its own work, and that of every sub-agent that is still at work, nested ones too. */
function workOf(
  claudeDir: string,
  file: SessionFile,
  now: number,
): Pick<SessionFacts, "activeAt" | "asksPerson" | "open" | "personAt"> {
  const path = transcriptOf(claudeDir, file.sessionId);
  if (path === null) return { activeAt: null, asksPerson: false, open: [], personAt: null };
  const main = readRecords(path);
  const files = agentFiles(join(dirname(path), file.sessionId, "subagents"));
  let byCall: ReturnType<typeof unfinished> | null = null;
  const read = new Map<string, Records>([[MAIN, main]]);

  /** Who is open, as far as the files read so far tell -> from when on its calls count (a second life does not have those of the first). */
  const openAgents = (): Map<string, number> => {
    const ends = [...read.values()].flatMap((records) => records.ends);
    const open = new Map([[MAIN, file.beganAt]]);
    // the entries grow while they are walked: a sub-agent counts only below an open one
    for (const [id, from] of open) {
      const records = read.get(id);
      if (records === undefined) continue;
      const newest = new Map<string, Records["launches"][number]>();
      for (const launch of records.launches) newest.set(launch.agentId, launch);
      for (const { agentId, at, again } of newest.values()) {
        const over = ends.some((end) => end.taskId === agentId && (again === null || end.at >= again));
        if (at >= file.beganAt && !over && !open.has(agentId)) open.set(agentId, at);
      }
      for (const [callId, call] of records.calls) {
        if (call.kind !== "agent" || call.at < from) continue;
        byCall ??= unfinished(files.metas);
        const agent = byCall.get(callId);
        if (agent !== undefined && (agent.parent ?? MAIN) === id && !open.has(agent.agentId))
          open.set(agent.agentId, call.at);
      }
    }
    return open;
  };

  let agents = openAgents();
  for (;;) {
    const unread = [...agents.keys()].filter((id) => !read.has(id) && files.transcripts.has(id));
    if (unread.length === 0) break;
    for (const id of unread) read.set(id, readRecords(files.transcripts.get(id) as string));
    agents = openAgents();
  }

  const ended = new Set([...read.values()].flatMap((records) => records.ends.map((end) => end.taskId)));
  const open: OpenWork[] = [];
  let asksPerson = false;
  let activeAt = files.writtenAt;
  for (const [id, from] of agents) {
    const records = read.get(id);
    if (records === undefined) continue;
    const inSubAgent = id !== MAIN;
    if (records.lastAt !== null && (activeAt === null || records.lastAt > activeAt))
      activeAt = records.lastAt;
    for (const [callId, { kind, at }] of records.calls) {
      if (at < from || kind === "agent") continue;
      if (kind === "question") asksPerson = true;
      else open.push({ kind, callId, inSubAgent, openedAt: iso(at), until: null });
    }
    for (const { taskId, callId, at, until } of records.background) {
      if (until !== null && until <= now) continue;
      // a command of the main thread may be older than this process: such a one outlives it
      if (ended.has(taskId) || (inSubAgent && at < file.beganAt)) continue;
      open.push({ kind: "background_command", callId, inSubAgent, openedAt: iso(at), until: null });
    }
  }
  const { wakeup } = main;
  if (wakeup !== null && wakeup.at >= file.beganAt && wakeup.until > now) {
    const { callId, at, until } = wakeup;
    open.push({ kind: "wakeup", callId, inSubAgent: false, openedAt: iso(at), until: iso(until) });
  }
  return {
    activeAt: activeAt === null ? null : iso(activeAt),
    asksPerson,
    open,
    personAt: main.personAt === null ? null : iso(main.personAt),
  };
}
