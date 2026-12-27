import type { EventInput, PromptInput, RequestInput, SessionInput } from "../../store/index.js";
import { usageRest } from "../../store/texts.js";
import { BlockedPathError, type NotUnderstood, type ParsedFile, type SourceFile } from "../types.js";
import { codeWord, integerOrNull, isObject, isoTime, type Json, text } from "./fields.js";
import { forEachLine } from "./lines.js";
import { normaliseModel } from "./model.js";
import { type ProjectInfo, pathSlug } from "./project.js";
import { turnReader } from "./turns.js";

export const TOOL = "claude_code";

/**
 * What a transcript yields, as a number: raise it when a row of a file read before would come out with more than it has now, so
 * also with every change that understands a new log format: the files that were not understood are then read again, and the
 * warning about them goes. Every known file is read once more (`Source.parserVersion`). 2: which session started which. 3: the
 * turns, the answers of a person and the compactions.
 */
export const PARSER_VERSION = 3;

/** The request key of a record that names no request: with the message id it names the message, however many lines it has. */
const NO_REQUEST_ID = "no-request-id";

export type ProjectResolver = (cwd: string | null | undefined, fallback: string) => ProjectInfo;

/** A path as this computer knows it (a remote's `pathMap`); the identity for this computer's own logs. */
export type PathMapper = (path: string) => string;

const samePath: PathMapper = (path) => path;

const INVALID = Symbol("invalid count");

// A token count: absent or null is 0; anything else must be a safe non-negative integer, otherwise the record is refused.
function count(value: unknown): number | typeof INVALID {
  if (value === undefined || value === null) return 0;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : INVALID;
}

interface Counts {
  input: number;
  output: number;
  cacheRead: number;
  cacheW5m: number;
  cacheW1h: number;
}

/** The fields every usage object has had in every log there is (903,012 real records); a null counts as zero. */
const USAGE_KEYS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
] as const;

// One usage object's counts. Without one of the four fields the format is another one, and a 0 in its place would be a made-up
// figure. An older record has only cache_creation_input_tokens: it goes to the 5m tier. Where the tiers are there, they hold all
// of it: what is missing went to a tier with a new name.
function usageCounts(usage: Json): Counts | typeof INVALID {
  if (USAGE_KEYS.some((key) => usage[key] === undefined)) return INVALID;
  const tiers = isObject(usage.cache_creation) ? usage.cache_creation : null;
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  const cacheRead = count(usage.cache_read_input_tokens);
  const written = count(usage.cache_creation_input_tokens);
  const cacheW5m = tiers === null ? written : count(tiers.ephemeral_5m_input_tokens);
  const cacheW1h = tiers === null ? 0 : count(tiers.ephemeral_1h_input_tokens);
  if (
    input === INVALID ||
    output === INVALID ||
    cacheRead === INVALID ||
    written === INVALID ||
    cacheW5m === INVALID ||
    cacheW1h === INVALID ||
    cacheW5m + cacheW1h < written
  ) {
    return INVALID;
  }
  return { input, output, cacheRead, cacheW5m, cacheW1h };
}

// With two or more `iterations` (separate sampling calls inside one response) the top-level counts are the last
// iteration only and the cache tiers come from the first; every iteration is billed, so the counts are their sum.
function requestCounts(usage: Json): Counts | typeof INVALID {
  const iterations = usage.iterations;
  if (!Array.isArray(iterations) || iterations.length < 2 || !iterations.every(isObject))
    return usageCounts(usage);
  const total: Counts = { input: 0, output: 0, cacheRead: 0, cacheW5m: 0, cacheW1h: 0 };
  for (const iteration of iterations) {
    const counts = usageCounts(iteration);
    if (counts === INVALID) return INVALID;
    total.input += counts.input;
    total.output += counts.output;
    total.cacheRead += counts.cacheRead;
    total.cacheW5m += counts.cacheW5m;
    total.cacheW1h += counts.cacheW1h;
  }
  return Number.isSafeInteger(total.input + total.output + total.cacheRead + total.cacheW5m + total.cacheW1h)
    ? total
    : INVALID;
}

const VERSION = /^\d[\w.-]*$/;

/** The version a record names, when it looks like one: anything else could hold text of the chat. */
function versionOf(record: unknown): string | null {
  const named = isObject(record) ? text(record.version) : null;
  return named !== null && named.length <= 40 && VERSION.test(named) ? named : null;
}

/**
 * Counts what one file held and no row came of. `damaged`: a line that is no JSON, a write that was cut off. `refuse`: a whole
 * record that cannot be read, the mark of a changed log format.
 */
function skips() {
  let damaged = 0;
  let records = 0;
  let version: string | null = null;
  return {
    damaged(): void {
      damaged++;
    },
    refuse(record: unknown): void {
      records++;
      version = versionOf(record) ?? version;
    },
    found(missing?: NotUnderstood): Pick<ParsedFile, "skippedLines" | "notUnderstood"> {
      const all = Math.max(records, missing?.records ?? 0);
      return {
        skippedLines: damaged + records,
        ...(all === 0
          ? {}
          : { notUnderstood: { records: all, version: version ?? missing?.version ?? null } }),
      };
    },
  };
}

/** Results of tools that no answer of the file asked for: real logs hold none (0 of 530,822), and a file cut short may hold a few. */
const RESULTS_WITHOUT_ANSWER = 5;

/** Records of the talk in a row without an answer or an API error: 42 is the most in 10,984 real files. */
const TALK_WITHOUT_ANSWER = 200;

/**
 * Watches for answers that are in the file and that nothing there names as such any more, after a change of the log format. It
 * reads only the rest of the talk: which tool results came back, and how long nobody answered. A record of the talk has a `uuid`;
 * the notes of Claude Code beside it (its mode, a title, the journal of a workflow) have none.
 */
function answerWatch() {
  const calls = new Set<string>();
  let results = 0;
  let silence = 0;
  let longest = 0;
  let version: string | null = null;
  const parts = (record: Json): Json[] => {
    const content = isObject(record.message) ? record.message.content : null;
    return Array.isArray(content) ? content.filter(isObject) : [];
  };
  return {
    see(record: Json): void {
      if (record.type === "assistant") {
        silence = 0;
        for (const part of parts(record)) {
          if (part.type === "tool_use" && typeof part.id === "string") calls.add(part.id);
        }
        return;
      }
      if (text(record.uuid) === null) return;
      longest = Math.max(longest, ++silence);
      const lost =
        record.type === "user"
          ? parts(record).filter(
              (part) => part.type === "tool_result" && !calls.has(String(part.tool_use_id)),
            ).length
          : 0;
      results += lost;
      if (lost > 0 || silence >= TALK_WITHOUT_ANSWER) version = versionOf(record) ?? version;
    },
    missing(): NotUnderstood | undefined {
      const records = Math.max(
        results >= RESULTS_WITHOUT_ANSWER ? results : 0,
        longest >= TALK_WITHOUT_ANSWER ? longest : 0,
      );
      return records === 0 ? undefined : { records, version };
    },
  };
}

function sortedJson(value: unknown): string {
  const sort = (item: unknown): unknown => {
    if (item instanceof Map) {
      return Object.fromEntries([...item.keys()].sort().map((key) => [key, sort(item.get(key))]));
    }
    if (isObject(item)) {
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, sort(item[key])]),
      );
    }
    return item;
  };
  return JSON.stringify(sort(value));
}

// modelUsage keys carry the same `[1m]` / date suffixes as model ids; keys that collapse to one model sum every
// numeric field (a non-numeric field keeps its first value). Maps, not plain objects: a key like `__proto__` is data.
function normaliseModelUsage(value: unknown): string | null {
  if (!isObject(value)) return null;
  const merged = new Map<string, Map<string, unknown>>();
  for (const [key, usage] of Object.entries(value)) {
    if (!isObject(usage)) continue;
    const model = normaliseModel(key);
    const target = merged.get(model) ?? new Map<string, unknown>();
    for (const [field, amount] of Object.entries(usage)) {
      const current = target.get(field);
      if (typeof amount === "number" && typeof current === "number") target.set(field, current + amount);
      else if (!target.has(field)) target.set(field, amount);
    }
    merged.set(model, target);
  }
  return sortedJson(merged);
}

interface SessionSpan {
  firstTs: string;
  lastTs: string;
  cwd: string | null;
  cwdTs: string;
}

/** `slug` is the directory name under <root>/projects/: the project root of a record whose cwd is gone. */
export function parseTranscript(
  file: SourceFile,
  slug: string,
  resolve: ProjectResolver,
  mapPath: PathMapper = samePath,
): ParsedFile {
  const requests: RequestInput[] = [];
  const events: EventInput[] = [];
  const costRows: SessionInput[] = [];
  const spans = new Map<string, SessionSpan>();
  const seen: string[] = [];
  const forkSources = new Map<string, Set<string>>();
  /** session -> how -> the session that did it */
  const starters = new Map<string, Map<string, string>>();
  const skipped = skips();
  const turns = turnReader(events);
  const watch = answerWatch();

  const touch = (sessionId: string, tsUtc: string | null, cwd: string | null): void => {
    if (!spans.has(sessionId) && !seen.includes(sessionId)) seen.push(sessionId);
    if (tsUtc === null) return;
    const span = spans.get(sessionId);
    if (span === undefined) {
      spans.set(sessionId, { firstTs: tsUtc, lastTs: tsUtc, cwd, cwdTs: tsUtc });
      return;
    }
    if (tsUtc < span.firstTs) span.firstTs = tsUtc;
    if (tsUtc > span.lastTs) span.lastTs = tsUtc;
    if (cwd !== null && (span.cwd === null || tsUtc < span.cwdTs)) {
      span.cwd = cwd;
      span.cwdTs = tsUtc;
    }
  };

  // A fork subagent's file opens with fork-context-ref and the parent's last request (stamped with the fork's agent id)
  // before its first user record: that request belongs to the main agent.
  let inherited = false;

  const assistant = (record: Json): void => {
    const message = isObject(record.message) ? record.message : null;
    const tsUtc = isoTime(record.timestamp);
    const sessionId = text(record.sessionId);
    const cwd = mapped(text(record.cwd), mapPath);
    const synthetic = message?.model === "<synthetic>" || record.isApiErrorMessage === true;
    if (tsUtc === null || message === null) {
      skipped.refuse(record);
      return;
    }
    if (synthetic) {
      const quota = isObject(record.quotaLimits) ? record.quotaLimits : null;
      const error = codeWord(record.error);
      const status = typeof record.apiErrorStatus === "number" ? record.apiErrorStatus : null;
      events.push(
        quota === null
          ? {
              type: "api_error",
              tsUtc,
              sessionId: sessionId ?? "",
              payload: { apiErrorStatus: status, error },
            }
          : {
              type: "rate_limit_429",
              tsUtc,
              sessionId: sessionId ?? "",
              payload: {
                overageStatus: text(quota.overageStatus),
                rateLimitType: text(quota.rateLimitType),
                resetsAt: typeof quota.resetsAt === "number" ? quota.resetsAt : null,
              },
            },
      );
      if (sessionId !== null) touch(sessionId, tsUtc, cwd);
      return;
    }
    const messageId = text(message.id);
    // Behind a proxy a record may name no request. Every streamed line of one message has its own uuid, so that is no key.
    const requestKey = text(record.requestId) ?? (text(record.uuid) === null ? null : NO_REQUEST_ID);
    const model = text(message.model);
    const usage = isObject(message.usage) ? message.usage : null;
    if (messageId === null || requestKey === null || model === null || usage === null || sessionId === null) {
      skipped.refuse(record);
      return;
    }
    const details = isObject(usage.output_tokens_details) ? usage.output_tokens_details : null;
    const counts = requestCounts(usage);
    const thinking = count(details?.thinking_tokens);
    if (counts === INVALID || thinking === INVALID) {
      skipped.refuse(record);
      return;
    }
    const { input, output, cacheRead, cacheW5m, cacheW1h } = counts;
    const project = resolve(cwd, slug);
    requests.push({
      tsUtc,
      tool: TOOL,
      sessionId,
      model: normaliseModel(model),
      messageId,
      requestKey,
      agentId: inherited ? null : text(record.agentId),
      input,
      output,
      cacheRead,
      cacheW5m,
      cacheW1h,
      thinking,
      serviceTier: text(usage.service_tier),
      speed: text(usage.speed),
      ccVersion: text(record.version),
      srcFile: file.path,
      cwd,
      projectRoot: project.projectRoot,
      gitRemote: project.gitRemote,
      gitBranch: text(record.gitBranch),
      attributionAgent: text(record.attributionAgent),
      attributionSkill: text(record.attributionSkill),
      attributionMcp: text(record.attributionMcpServer),
      effort: text(record.effort),
      entrypoint: text(record.entrypoint),
      usageRest: usageRest(usage),
    });
    touch(sessionId, tsUtc, cwd);
  };

  const costState = (record: Json): void => {
    const sessionId = text(record.sessionId);
    const cost = record.totalCostUSD;
    if (sessionId === null || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) {
      skipped.refuse(record);
      return;
    }
    touch(sessionId, null, null);
    costRows.push({
      sessionId,
      tool: TOOL,
      ccCostUsd: cost,
      ccModelUsage: normaliseModelUsage(record.modelUsage),
      linesAdded: integerOrNull(record.totalLinesAdded),
      linesRemoved: integerOrNull(record.totalLinesRemoved),
      apiMs: integerOrNull(record.totalAPIDuration),
      toolMs: integerOrNull(record.totalToolDuration),
    });
  };

  // The link from a session to the one that continues it; the store reads it to keep copied requests with the
  // session that ran them. Ids only.
  const continuedIn = (record: Json): void => {
    const tsUtc = isoTime(record.timestamp);
    const sessionId = text(record.sessionId);
    const successor = text(record.continuedInSessionId);
    if (tsUtc === null || sessionId === null || successor === null) {
      skipped.refuse(record);
      return;
    }
    events.push({ type: "continued_in", tsUtc, sessionId, payload: { successorSessionId: successor } });
  };

  // The marks of a fork: `/branch` and the Agent SDK stamp every record they copy with the session it came from.
  // A `derived-from` record lists where a session comes from and how (`via`): only `fork` is one, a session that another
  // one launched, or that follows `/clear` or a compaction, holds no copy. Older versions of `--fork-session` mark nothing.
  const forkMark = (record: Json): void => {
    const sessionId = text(record.sessionId);
    if (sessionId === null) return;
    const sources = isObject(record.forkedFrom) ? [text(record.forkedFrom.sessionId)] : [];
    if (record.type === "derived-from" && Array.isArray(record.sessions)) {
      for (const origin of record.sessions) {
        if (isObject(origin) && origin.via === "fork") sources.push(text(origin.id));
      }
    }
    for (const source of sources) {
      if (source === null || source === sessionId) continue;
      forkSources.set(sessionId, (forkSources.get(sessionId) ?? new Set<string>()).add(source));
    }
  };

  // The other ways of a `derived-from` record: who started this session, or what it follows. The record lists a whole lineage;
  // `started` names the session an entry is about, so one that names another session tells of an ancestor. Of
  // several for one way the first counts: a chain of `/clear` has the nearest first, and a session resumed later keeps its starter.
  const startMark = (record: Json): void => {
    const sessionId = text(record.sessionId);
    if (record.type !== "derived-from" || sessionId === null || !Array.isArray(record.sessions)) return;
    for (const origin of record.sessions) {
      if (!isObject(origin) || (origin.started !== undefined && origin.started !== sessionId)) continue;
      const parentSessionId = text(origin.id);
      const via = codeWord(origin.via);
      if (parentSessionId === null || parentSessionId === sessionId || via === null || via === "fork")
        continue;
      const links = starters.get(sessionId) ?? new Map<string, string>();
      if (!links.has(via)) links.set(via, parentSessionId);
      starters.set(sessionId, links);
    }
  };

  forEachLine(file.path, (line) => {
    if (line.trim() === "") return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      skipped.damaged();
      return;
    }
    if (!isObject(record)) {
      skipped.refuse(record);
      return;
    }
    watch.see(record);
    forkMark(record);
    startMark(record);
    turns(record);
    if (record.type === "assistant") assistant(record);
    else if (record.type === "cost-state") costState(record);
    else if (record.type === "continued-in") continuedIn(record);
    else if (record.type === "fork-context-ref") inherited = true;
    else if (record.type === "user") inherited = false;
    // token counts are what makes a record a request: under a type this program does not know, the type was renamed
    else if (isObject(record.message) && isObject(record.message.usage)) skipped.refuse(record);
  });

  // stamped with the session's first time, which the copied records fix: a file that grows gives the same event again
  for (const [sessionId, sources] of forkSources) {
    const span = spans.get(sessionId);
    if (span === undefined) continue;
    for (const sourceSessionId of sources) {
      events.push({ type: "forked_from", tsUtc: span.firstTs, sessionId, payload: { sourceSessionId } });
    }
  }
  for (const [sessionId, links] of starters) {
    const span = spans.get(sessionId);
    if (span === undefined) continue;
    for (const [via, parentSessionId] of links) {
      events.push({ type: "started_by", tsUtc: span.firstTs, sessionId, payload: { parentSessionId, via } });
    }
  }

  const baseRows: SessionInput[] = seen.map((sessionId) => {
    const span = spans.get(sessionId);
    return {
      sessionId,
      tool: TOOL,
      // never NULL: a session seen only through a cost-state gets the slug, and the store lets a git root from another
      // file win over it
      projectRoot: resolve(span?.cwd ?? null, slug).projectRoot,
      firstTs: span?.firstTs ?? null,
      lastTs: span?.lastTs ?? null,
    };
  });
  return {
    requests,
    events,
    prompts: [],
    sessions: [...baseRows, ...costRows],
    ...skipped.found(watch.missing()),
  };
}

function mapped(path: string | null, mapPath: PathMapper): string | null {
  return path === null ? null : mapPath(path);
}

const HELD_BACK = Symbol("a project that may not be read");

export function parseHistory(
  file: SourceFile,
  resolve: ProjectResolver,
  mapPath: PathMapper = samePath,
): ParsedFile {
  const prompts: PromptInput[] = [];
  const skipped = skips();
  let heldBack = false;
  // The history holds every project: a prompt whose project may not be read waits (never under a slug), the others do not.
  const rootOf = (project: string): string | typeof HELD_BACK => {
    try {
      return resolve(project, pathSlug(project)).projectRoot;
    } catch (error) {
      if (error instanceof BlockedPathError) return HELD_BACK;
      throw error;
    }
  };
  forEachLine(file.path, (line) => {
    if (line.trim() === "") return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      skipped.damaged();
      return;
    }
    const tsUtc = isObject(record) && typeof record.timestamp === "number" ? isoTime(record.timestamp) : null;
    if (!isObject(record) || typeof record.display !== "string" || tsUtc === null) {
      skipped.refuse(record);
      return;
    }
    const project = mapped(text(record.project), mapPath);
    const projectRoot = project === null ? null : rootOf(project);
    if (projectRoot === HELD_BACK) {
      heldBack = true;
      return;
    }
    prompts.push({
      tsUtc,
      tool: TOOL,
      sessionId: text(record.sessionId) ?? "",
      projectRoot,
      chars: record.display.length,
      isSlashCommand: record.display.startsWith("/"),
    });
  });
  return {
    requests: [],
    events: [],
    prompts,
    sessions: [],
    ...skipped.found(),
    ...(heldBack ? { heldBack } : {}),
  };
}
