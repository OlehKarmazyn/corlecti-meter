import type { DashboardData, Row, Slot } from "../../../contract/dashboard.js";
import { localDay } from "../../../rules/day.js";
import { decodeTable } from "./decode.js";
import { NEEDS } from "./needs.js";

// The artifact's reading of the board: a state machine over the viewer's MCP connector. Pure and without a DOM: the page
// (`boot.ts`) hands it the connector, a clock, a random source and a wait, and renders every state it reports. Everything the
// connector returns is data: it is decoded fail-closed here and escaped by the renderer, never written as markup.

/** The connector as the artifact platform gives it; `watchTool` may return a function that stops the watch. */
export interface LiveMcp {
  watchTool(
    server: string,
    tool: string,
    input: unknown,
    handler: (event: unknown) => void,
    options?: unknown,
  ): unknown;
  callTool(server: string, tool: string, input: unknown, options?: unknown): Promise<unknown>;
}

export interface LiveDeps {
  /** null: the platform gave no connector */
  mcp: LiveMcp | null;
  server: string;
  boardId: string;
  now(): number;
  random(): number;
  wait(ms: number): Promise<void>;
}

export type LiveState =
  | { kind: "loading" }
  | { kind: "no-mcp" }
  | { kind: "denied"; code: string; text: string }
  | { kind: "needs-approval" }
  | { kind: "ok"; data: DashboardData; lines: string[]; approval?: true };

export const NO_MCP_TEXT =
  "This page reads the owner's Corlecti Map board through your claude.ai connector named Corlecti Map. This view has no connector, so it shows no figures.";
export const APPROVAL_TEXT = "Reading the board needs your approval.";

const TEXT_RECONNECT = "Reconnect Corlecti Map in claude.ai Settings → Connectors.";
const TEXT_ADD = "Add (or choose) the Corlecti Map connector in claude.ai Settings → Connectors.";
const TEXT_BLOCKED = "Reading the board is not allowed in this view.";
const TEXT_SHAPE = "the board answered in an unexpected shape";
const TEXT_NO_USAGE = "the board has no usage table this page can read";
const TEXT_TOO_BIG = "the table is larger than this page reads";
const TEXT_WRITING = "the table was being written; shown as of the previous read";

const CODES_RECONNECT = ["needs_reauth"];
const CODES_ADD = ["server_not_connected", "selection_required", "server_not_found"];
const CODES_BLOCKED = [
  "not_in_manifest",
  "blocked_by_policy",
  "not_granted",
  "capability_disabled",
  "capability_removed",
];

const LIVE_PAGE_LIMIT = 200;
const LIVE_MAX_PAGES = 100;
const LIVE_REFETCH_MS = 300000;
const LIVE_RETRY_CAP_MS = 60000;
const LIVE_SLOTS = Object.keys(NEEDS) as Slot[];

interface LiveTable {
  id: string;
  attached: boolean;
  label: string | null;
  columns: { id: string; type: string }[];
  timezone: string | null;
  rowCount: unknown;
  lastWriteAt: string | null;
  schemaVersion: unknown;
}

interface LiveSlot {
  sig: string;
  rows: Row[] | null;
  skipped: number;
  refused: string | null;
  lastWriteAt: string | null;
  tz: string | null;
}

interface LiveFault {
  code: string;
  message: string;
  retryable: boolean;
  retryAfterMs: number | null;
  /** the one retry was already made */
  spent: boolean;
}

function liveObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function liveParse(text: string): Record<string, unknown> | undefined {
  try {
    return liveObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The payload of a tool result: an object, or a JSON string in `payload` or in `content[0].text`; else undefined. */
export function livePayload(result: unknown): Record<string, unknown> | undefined {
  const r = liveObject(result);
  if (r === undefined) return undefined;
  const p = r.payload;
  if (typeof p === "string") return liveParse(p);
  if (p !== undefined && p !== null) return liveObject(p);
  if (Array.isArray(r.content)) {
    const first = liveObject(r.content[0]);
    if (first !== undefined && typeof first.text === "string") return liveParse(first.text);
  }
  return undefined;
}

function liveFault(error: unknown, spent: boolean): LiveFault {
  if (typeof error === "object" && error !== null && "retryable" in error && "spent" in error)
    return error as LiveFault;
  const o = liveObject(error);
  const code = typeof o?.code === "string" && o.code !== "" ? o.code : "upstream_error";
  const message = typeof o?.message === "string" ? o.message.slice(0, 300) : "";
  const after = o?.retryAfterMs;
  return {
    code,
    message,
    retryable: o?.retryable === true || code === "server_unavailable",
    retryAfterMs:
      typeof after === "number" && Number.isFinite(after) && after >= 0
        ? Math.min(after, LIVE_RETRY_CAP_MS)
        : null,
    spent,
  };
}

function liveTables(payload: Record<string, unknown>): LiveTable[] | undefined {
  if (payload.contract !== "map-datasets@1" || !Array.isArray(payload.datasets)) return undefined;
  const tables: LiveTable[] = [];
  for (const raw of payload.datasets) {
    const o = liveObject(raw);
    if (o === undefined || typeof o.id !== "string" || !Array.isArray(o.columns)) continue;
    const columns: { id: string; type: string }[] = [];
    for (const c of o.columns) {
      const col = liveObject(c);
      if (col !== undefined && typeof col.id === "string" && typeof col.type === "string")
        columns.push({ id: col.id, type: col.type });
    }
    tables.push({
      id: o.id,
      attached: o.attached === true,
      label: typeof o.sourceLabel === "string" ? o.sourceLabel : null,
      columns,
      timezone: typeof o.timezone === "string" ? o.timezone : null,
      rowCount: o.rowCount,
      lastWriteAt: typeof o.lastWriteAt === "string" ? o.lastWriteAt : null,
      schemaVersion: o.schemaVersion,
    });
  }
  return tables;
}

/** The table of a slot: the one labelled `corlecti-meter:<slot>@1`, an attached one first, else the first. */
function livePick(tables: LiveTable[], slot: Slot): LiveTable | undefined {
  const same = tables.filter((t) => t.label === `corlecti-meter:${slot}@1`);
  return same.find((t) => t.attached) ?? same[0];
}

function liveSig(t: LiveTable): string {
  return JSON.stringify([t.id, t.lastWriteAt, t.rowCount, t.schemaVersion]);
}

function liveTime(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function createLive(
  deps: LiveDeps,
  onState: (state: LiveState) => void,
): { start(): void; approve(): void; stop(): void } {
  const mcp = deps.mcp;
  let stopped = false;
  let unwatch: unknown = null;
  let good: { data: DashboardData; readAt: string } | null = null;
  let cache = new Map<Slot, LiveSlot>();
  let pending: { payload: Record<string, unknown>; storedAt: number | null } | null = null;
  let busy = false;
  let shown = "";
  // how many lines the last ok emission carried: a page with a line on it is redrawn when the line goes
  let shownLines = 0;

  function emit(state: LiveState): void {
    if (stopped) return;
    shown = state.kind;
    shownLines = state.kind === "ok" ? state.lines.length : 0;
    onState(state);
  }

  function emitLine(code: string, line: string): void {
    if (good !== null) emit({ kind: "ok", data: good.data, lines: [line] });
    else emit({ kind: "denied", code, text: line });
  }

  function delay(fault: LiveFault): number {
    return fault.retryAfterMs ?? 1000 + deps.random() * 2000;
  }

  async function call(tool: string, input: unknown): Promise<unknown> {
    if (mcp === null) throw liveFault({ code: "server_not_connected" }, true);
    try {
      return await mcp.callTool(deps.server, tool, input, { cache: false });
    } catch (first) {
      const fault = liveFault(first, false);
      if (!fault.retryable) throw fault;
      await deps.wait(delay(fault));
      try {
        return await mcp.callTool(deps.server, tool, input, { cache: false });
      } catch (second) {
        const again = liveFault(second, true);
        again.retryable = true;
        throw again;
      }
    }
  }

  async function onFault(fault: LiveFault): Promise<void> {
    if (
      CODES_RECONNECT.includes(fault.code) ||
      CODES_ADD.includes(fault.code) ||
      CODES_BLOCKED.includes(fault.code)
    ) {
      good = null;
      cache = new Map();
      const text = CODES_RECONNECT.includes(fault.code)
        ? TEXT_RECONNECT
        : CODES_ADD.includes(fault.code)
          ? TEXT_ADD
          : TEXT_BLOCKED;
      emit({ kind: "denied", code: fault.code, text });
      return;
    }
    if (fault.code === "approval_required") {
      if (good !== null) emit({ kind: "ok", data: good.data, lines: [APPROVAL_TEXT], approval: true });
      else emit({ kind: "needs-approval" });
      return;
    }
    if (fault.retryable) {
      if (!fault.spent && mcp !== null) {
        await deps.wait(delay(fault));
        try {
          handleResult(await mcp.callTool(deps.server, "list_datasets", { boardId: deps.boardId }));
          return;
        } catch (error) {
          fault = liveFault(error, true);
          if (!fault.retryable) {
            await onFault(fault);
            return;
          }
        }
      }
      const when = good === null ? "" : ` shown as of ${liveTime(good.readAt)}`;
      emitLine(fault.code, `the board did not answer;${when === "" ? " trying again later" : when}`);
      return;
    }
    if (fault.code === "tool_error") {
      emitLine(fault.code, fault.message === "" ? "the board refused the request" : fault.message);
      return;
    }
    emitLine("upstream_error", "the board answered with an error (upstream_error)");
  }

  function badShape(): void {
    emitLine("unexpected_shape", TEXT_SHAPE);
  }

  function handleResult(result: unknown): void {
    const payload = livePayload(result);
    const tables = payload === undefined ? undefined : liveTables(payload);
    if (payload === undefined || tables === undefined) {
      badShape();
      return;
    }
    const cacheInfo = liveObject(liveObject(result)?.cache);
    const stored = cacheInfo?.storedAt;
    pending = { payload, storedAt: typeof stored === "number" && Number.isFinite(stored) ? stored : null };
    void pump();
  }

  async function pump(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      while (pending !== null && !stopped) {
        const job = pending;
        pending = null;
        try {
          await process(job);
        } catch (error) {
          await onFault(liveFault(error, false));
        }
      }
    } finally {
      busy = false;
    }
  }

  function refusedSlot(t: LiveTable, reason: string): LiveSlot {
    return {
      sig: liveSig(t),
      rows: null,
      skipped: 0,
      refused: reason,
      lastWriteAt: t.lastWriteAt,
      tz: t.timezone,
    };
  }

  async function readPages(slot: Slot, t: LiveTable): Promise<LiveSlot> {
    const columns = t.columns;
    const before = decodeTable(slot, columns, []);
    if (!before.ok) return refusedSlot(t, before.reason);
    const pages: { columns: string[]; rows: unknown[][] }[] = [];
    let cursor: string | null = null;
    for (let n = 1; ; n++) {
      const query = cursor === null ? { limit: LIVE_PAGE_LIMIT } : { limit: LIVE_PAGE_LIMIT, cursor };
      const reply = livePayload(
        await call("query_dataset", { boardId: deps.boardId, datasetId: t.id, query }),
      );
      const names = reply?.columns;
      if (
        reply === undefined ||
        !Array.isArray(names) ||
        !names.every((c) => typeof c === "string") ||
        !Array.isArray(reply.rows)
      )
        return refusedSlot(t, "a page of the table could not be read");
      pages.push({ columns: names as string[], rows: reply.rows as unknown[][] });
      const next = reply.cursor;
      if (next === null || next === undefined) {
        if (reply.truncated === true) return refusedSlot(t, TEXT_TOO_BIG);
        break;
      }
      if (typeof next !== "string" || next === "")
        return refusedSlot(t, "a page of the table could not be read");
      if (n >= LIVE_MAX_PAGES) return refusedSlot(t, TEXT_TOO_BIG);
      cursor = next;
    }
    const decoded = decodeTable(slot, columns, pages);
    if (!decoded.ok) return refusedSlot(t, decoded.reason);
    return {
      sig: liveSig(t),
      rows: decoded.rows,
      skipped: decoded.skipped,
      refused: null,
      lastWriteAt: t.lastWriteAt,
      tz: t.timezone,
    };
  }

  /** One slot's read; null: it kept changing, so the previous read stands. */
  async function readSlot(slot: Slot, table: LiveTable): Promise<LiveSlot | null> {
    let meta = table;
    for (let attempt = 0; attempt < 2; attempt++) {
      const read = await readPages(slot, meta);
      const tables = pending === null ? undefined : liveTables(pending.payload);
      const newer = tables === undefined ? undefined : livePick(tables, slot);
      if (newer === undefined || (newer.id === meta.id && newer.lastWriteAt === meta.lastWriteAt))
        return read;
      if (read.refused !== null) return read;
      meta = newer;
    }
    return null;
  }

  async function process(job: { payload: Record<string, unknown>; storedAt: number | null }): Promise<void> {
    const tables = liveTables(job.payload);
    if (tables === undefined) {
      badShape();
      return;
    }
    const lines: string[] = [];
    const next = new Map<Slot, LiveSlot>();
    let changed = false;
    for (const slot of LIVE_SLOTS) {
      const table = livePick(tables, slot);
      if (table === undefined) {
        if (cache.has(slot)) changed = true;
        continue;
      }
      const old = cache.get(slot);
      if (old !== undefined && old.sig === liveSig(table)) {
        next.set(slot, old);
        continue;
      }
      changed = true;
      const read = await readSlot(slot, table);
      if (read !== null) next.set(slot, read);
      else {
        if (old !== undefined) next.set(slot, old);
        if (!lines.includes(TEXT_WRITING)) lines.push(TEXT_WRITING);
      }
    }
    cache = next;
    const usage = next.get("usage");
    let today = "";
    let tz = "";
    if (usage !== undefined && usage.rows !== null && usage.tz !== null) {
      try {
        tz = usage.tz;
        today = localDay(new Date(deps.now()).toISOString(), tz);
      } catch {
        today = "";
      }
    }
    if (usage === undefined || usage.rows === null || today === "") {
      good = null;
      emit({
        kind: "denied",
        code: "no_usage",
        text: usage?.refused != null ? `${TEXT_NO_USAGE}: ${usage.refused}` : TEXT_NO_USAGE,
      });
      return;
    }
    if (!changed && good !== null && shown === "ok" && shownLines === 0 && lines.length === 0) return;
    const data: DashboardData = {
      schema: "corlecti-meter/dashboard@1",
      tz,
      today,
      asOf: { source: "board", at: null },
      usage: usage.rows,
      skipped: {},
      refused: {},
    };
    let at: string | null = null;
    for (const slot of LIVE_SLOTS) {
      const read = next.get(slot);
      if (read === undefined) continue;
      if (read.skipped > 0) data.skipped[slot] = read.skipped;
      if (read.refused !== null) {
        data.refused[slot] = read.refused;
        continue;
      }
      if (read.rows !== null && slot !== "usage")
        (data as unknown as Record<string, Row[]>)[slot] = read.rows;
      const wrote = read.lastWriteAt === null ? Number.NaN : Date.parse(read.lastWriteAt);
      if (Number.isFinite(wrote) && (at === null || wrote > Date.parse(at))) at = read.lastWriteAt;
    }
    const readAt = new Date(job.storedAt ?? deps.now()).toISOString();
    if (at === null && job.storedAt !== null) at = readAt;
    data.asOf = { source: "board", at, readAt };
    good = { data, readAt };
    emit({ kind: "ok", data, lines });
  }

  function onEvent(event: unknown): void {
    const e = liveObject(event);
    if (e === undefined) return;
    if (e.type === "data") handleResult(e.result);
    else if (e.type === "error") void onFault(liveFault(e.error, false));
  }

  return {
    start(): void {
      if (mcp === null) {
        emit({ kind: "no-mcp" });
        return;
      }
      emit({ kind: "loading" });
      try {
        unwatch = mcp.watchTool(deps.server, "list_datasets", { boardId: deps.boardId }, onEvent, {
          refetchInterval: LIVE_REFETCH_MS,
        });
      } catch (error) {
        void onFault(liveFault(error, false));
      }
    },
    approve(): void {
      if (mcp === null) return;
      void (async () => {
        try {
          handleResult(await mcp.callTool(deps.server, "list_datasets", { boardId: deps.boardId }));
        } catch (error) {
          await onFault(liveFault(error, false));
        }
      })();
    },
    stop(): void {
      stopped = true;
      if (typeof unwatch === "function") (unwatch as () => void)();
    },
  };
}
