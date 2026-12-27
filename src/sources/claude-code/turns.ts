import type { EventInput } from "../../store/index.js";
import { codeWord, integerOrNull, isObject, isoTime, type Json, text } from "./fields.js";

// When Claude Code worked and when it waited, as three events. Only times, counts, ids and Claude Code's own code words.
//   turn        from what set it going to its end
//   decision    an answer of a person: to a permission, a question or a plan
//   compaction  the conversation was cut down to a summary
// The rows of a file are never corrected: a row with another payload is another row. So a turn is given only by the record that
// closes it, and nothing here looks ahead: a file that has grown gives the rows it gave before, and new ones.

interface OpenTurn {
  tsUtc: string;
  sessionId: string;
  origin: string | null;
  /** an answer or a tool result came: without one, what opened it set nothing going */
  worked: boolean;
  /** the latest time of its work or of its interruption */
  lastTs: string | null;
}

/** The two calls that ask a person something; every other one can only wait for a permission. */
const QUESTIONS: ReadonlySet<unknown> = new Set(["AskUserQuestion", "ExitPlanMode"]);

function blocks(record: Json, type: string): Json[] {
  const content = isObject(record.message) ? record.message.content : null;
  return Array.isArray(content) ? content.filter((block) => isObject(block) && block.type === type) : [];
}

function wholeOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Reads the records of one file in their order; `events` gets a row at the record that completes it. */
export function turnReader(events: EventInput[]): (record: Json) => void {
  let open: OpenTurn | null = null;
  /** from its first `turnOrigin` on, a file says itself what opens a turn */
  let saysOrigin = false;
  /** tool call id -> when it was made, and whether it asks a person something */
  const calls = new Map<string, { askedTs: string | null; question: boolean }>();

  const close = (endTs: string, workedMs: number | null, pendingBackground: number | null): void => {
    if (open === null) return;
    const { tsUtc, sessionId, origin } = open;
    // the order of the keys is part of the stored row: its hash is taken from the text
    events.push({ type: "turn", tsUtc, sessionId, payload: { endTs, workedMs, origin, pendingBackground } });
    open = null;
  };

  /** Closed by something else than its own record: it lasted until its last work, and no figure says how long it worked. */
  const cutOff = (): void => {
    if (open?.worked && open.lastTs !== null) close(open.lastTs, null, null);
    open = null;
  };

  /** The word for what opens a turn with this record; undefined: it opens none. */
  const opener = (record: Json, results: Json[]): unknown => {
    if (record.type !== "user") return undefined;
    if (text(record.turnOrigin) !== null) {
      saysOrigin = true;
      return record.turnOrigin;
    }
    if (results.length > 0) return undefined;
    const kind = isObject(record.origin) ? text(record.origin.kind) : null;
    if (kind !== null) return saysOrigin ? undefined : kind;
    // the first record after a restart that goes on with a turn: who began that one is not said
    return open === null && record.isMeta === true && isObject(record.turnPosition) ? null : undefined;
  };

  const turn = (record: Json, results: Json[]): void => {
    const tsUtc = isoTime(record.timestamp);
    const origin = opener(record, results);
    if (origin !== undefined) {
      cutOff();
      const sessionId = text(record.sessionId);
      if (tsUtc === null || sessionId === null) return;
      const word = typeof origin === "string" ? codeWord(origin.replaceAll("-", "_")) : null;
      open = { tsUtc, sessionId, origin: word, worked: false, lastTs: null };
      return;
    }
    if (record.type === "cost-state") {
      cutOff();
      return;
    }
    if (open === null || tsUtc === null) return;
    if (record.type === "system" && record.subtype === "turn_duration") {
      const pending = record.pendingBackgroundAgentCount;
      close(tsUtc, wholeOrNull(record.durationMs), pending === undefined ? 0 : wholeOrNull(pending));
      return;
    }
    const answered =
      record.type === "assistant" && isObject(record.message) && record.message.model !== "<synthetic>";
    const work = answered || results.length > 0;
    if (!work && text(record.interruptedMessageId) === null) return;
    if (open.lastTs === null || tsUtc > open.lastTs) open.lastTs = tsUtc;
    if (work) open.worked = true;
  };

  const decision = (record: Json, results: Json[]): void => {
    const tsUtc = isoTime(record.timestamp);
    const sessionId = text(record.sessionId);
    if (tsUtc === null || sessionId === null) return;
    const said = record.permissionDecision ?? null;
    const refused = record.toolDenialKind === "user-rejected";
    for (const result of results) {
      const call = calls.get(text(result.tool_use_id) ?? "");
      const question = call?.question === true;
      let answer: string | null;
      if (said !== null) {
        // it alone decides who it was: the settings refuse with `user-rejected` too
        if (!isObject(said) || !text(said.source)?.startsWith("user_")) continue;
        answer = codeWord(said.decision);
      } else if (refused) answer = "reject";
      else if (question && result.is_error !== true && (record.toolDenialKind ?? null) === null)
        answer = "accept";
      else continue;
      events.push({
        type: "decision",
        tsUtc,
        sessionId,
        payload: {
          askedTs: call?.askedTs ?? null,
          kind: question ? "question" : "permission",
          answer,
          agentId: text(record.agentId),
        },
      });
    }
  };

  const compaction = (record: Json): void => {
    const tsUtc = isoTime(record.timestamp);
    const sessionId = text(record.sessionId);
    if (tsUtc === null || sessionId === null) return;
    const told = isObject(record.compactMetadata) ? record.compactMetadata : {};
    events.push({
      type: "compaction",
      tsUtc,
      sessionId,
      payload: {
        trigger: codeWord(told.trigger),
        preTokens: integerOrNull(told.preTokens),
        postTokens: integerOrNull(told.postTokens),
        durationMs: integerOrNull(told.durationMs),
        agentId: text(record.agentId),
      },
    });
  };

  return (record) => {
    const results = record.type === "user" ? blocks(record, "tool_result") : [];
    if (record.type === "assistant") {
      for (const block of blocks(record, "tool_use")) {
        const id = text(block.id);
        if (id === null || calls.has(id)) continue;
        calls.set(id, { askedTs: isoTime(record.timestamp), question: QUESTIONS.has(block.name) });
      }
    }
    if (results.length > 0) decision(record, results);
    if (record.type === "system" && record.subtype === "compact_boundary") compaction(record);
    // the records of a sub-agent are inside a turn of the main agent, whose session id they carry
    if (record.isSidechain !== true) turn(record, results);
  };
}
