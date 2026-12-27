// A typed client of the `map-datasets@1` contract (Map's `docs/datasets-contract.md`) over the existing McpClient. The
// publisher never touches raw MCP for a table.
//
// Boundary: every method answers `{ok:true, ...fields}` or `{ok:false, reason, retry, text}`; only a local refusal
// (`SinkRefusal`: a board nobody allowed, a body over the cap, a bad idempotency key, nothing to send) is thrown.
// Fail-Closed: a success reply that does not name `map-datasets@1`, or lacks a field the method returns, is `bad_reply`.
// A retry: this module holds the ONE retry loop (the client's READ_TOOLS retry covers no dataset tool), at most 5
// attempts, full-jitter back-off (contract section 6). It retries HTTP 429, 502, 503, 504, a network error, and a `busy`
// refusal; nothing else. `create_dataset` may be retried because the caller's key rides as the Idempotency-Key header.

import { MAX_BODY_BYTES, type McpClient, McpError, SinkRefusal } from "./client.js";

export const DATASETS_CONTRACT = "map-datasets@1";

export type Retry = "never" | "backoff" | "smaller" | "after";

export interface Refusal {
  reason: string;
  retry: Retry;
  text: string;
  /** rows still free (a limit refusal) */
  remaining?: number;
  /** ISO time to wait for (retry "after"); null when the text names none we can read */
  until?: string | null;
}

export interface Failure extends Refusal {
  ok: false;
}

export interface DatasetsDeps {
  sleep(ms: number): Promise<void>;
  /** in [0, 1) */
  random(): number;
  now(): Date;
}

// ---------------------------------------------------------------- refusal classes (contract sections 3 and 4)

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MS = 86_400_000;

/** `Resets 20 Oct 00:00 UTC` -> ISO time; the year comes from `now`. Null when the text names no such time. */
function resetTime(text: string, now: Date): string | null {
  const found = /Resets (\d{1,2}) ([A-Z][a-z]{2}) (\d{2}):(\d{2}) UTC/.exec(text);
  if (found === null) return null;
  const month = MONTHS.indexOf((found[2] as string).toLowerCase());
  if (month === -1) return null;
  const at = (year: number) => Date.UTC(year, month, Number(found[1]), Number(found[3]), Number(found[4]));
  let time = at(now.getUTCFullYear());
  if (time < now.getTime() - DAY_MS) time = at(now.getUTCFullYear() + 1);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

interface Matcher {
  reason: string;
  /** anchored at the start: the words that tell this reason from a neighbour with the same opening */
  pattern: RegExp;
  decide(match: RegExpExecArray, now: Date): Omit<Refusal, "reason" | "text">;
}

const never = () => ({ retry: "never" as const });

const MATCHERS: Matcher[] = [
  {
    reason: "limit_rows",
    pattern: /^This batch does not fit: only (\d+) of this table's \d+ rows are free\b/,
    decide: (m) => ({ retry: "smaller", remaining: Number(m[1]) }),
  },
  {
    reason: "limit_daily_rows",
    pattern: /^This batch does not fit: only (\d+) of the day's \d+ rows remain\b/,
    decide: (m) => ({ retry: "smaller", remaining: Number(m[1]) }),
  },
  {
    reason: "limit_rows",
    pattern: /^This table is full: /,
    decide: never,
  },
  {
    reason: "limit_daily_rows",
    pattern: /^The day's row budget of \d+ rows is used up\b/,
    decide: (_m, now) => ({
      retry: "after",
      until: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
    }),
  },
  {
    reason: "busy",
    pattern: /^This account's data-table writes are queued up\b/,
    decide: () => ({ retry: "backoff" }),
  },
  {
    // a sentence of Map's source (idempotency.ts), no vector: same footing as `timeout`
    reason: "busy",
    pattern: /^A call with this idempotencyKey is still running\./,
    decide: () => ({ retry: "backoff" }),
  },
  {
    reason: "quota",
    pattern: /^Corlecti Map MCP quota\b/,
    decide: (m, now) => ({ retry: "after", until: resetTime(m.input, now) }),
  },
  { reason: "not_found", pattern: /^No such data table on this map\./, decide: never },
  { reason: "not_found", pattern: /^Board "[^"]*" not found$/, decide: never },
  { reason: "forbidden_role", pattern: /^Your role or reach\b/, decide: never },
  {
    reason: "branch_place_refused",
    pattern: /^This changes the whole map, and you are assigned\b/,
    decide: never,
  },
  { reason: "limit_tables", pattern: /^This account already holds the most data tables\b/, decide: never },
];

/** The distinct reasons whose sentence this text opens with. A text no matcher claims is `refused`. */
export function matchingReasons(text: string): string[] {
  return [...new Set(MATCHERS.filter((m) => m.pattern.test(text)).map((m) => m.reason))];
}

/** `timeout` and `block_id_taken` (retryable in Map, no vector) are not recognised: `refused`, `never`, until a vector exists. */
export function classifyRefusal(text: string, now: Date): Refusal {
  for (const matcher of MATCHERS) {
    const match = matcher.pattern.exec(text);
    if (match !== null) return { reason: matcher.reason, ...matcher.decide(match, now), text };
  }
  return { reason: "refused", retry: "never", text };
}

// ---------------------------------------------------------------- shapes

export interface ColumnSpec {
  id: string;
  name: string;
  type: string;
  [more: string]: unknown;
}
export interface CreateTableSpec {
  boardId: string;
  title: string;
  columns: ColumnSpec[];
  timezone?: string;
  view?: Record<string, unknown>;
  source?: string;
  positionX?: number;
  positionY?: number;
}
export interface Row {
  key: string;
  values: Record<string, unknown>;
}
export interface RejectedRow {
  index: number;
  key?: string;
  /** the column whose cell failed, for a cell reason (map-datasets@1, Map 3e46995b7) */
  column?: string;
  reason: string;
}
export interface Table {
  id: string;
  blockId: string;
  attached: boolean;
  columns: { id: string; name: string; type: string }[];
  timezone: string;
  view: Record<string, unknown>;
  sourceLabel: string | null;
  rowCount: number;
  lastWriteAt: string | null;
  schemaVersion: string;
}
export interface UpsertCounts {
  inserted: number;
  updated: number;
  unchanged: number;
  rejected: RejectedRow[];
}

export type Created = {
  ok: true;
  datasetId: string;
  blockId: string;
  schemaVersion: string;
  columns: { id: string; type: string }[];
};
/** `schemaVersion` and `attached` come from the last chunk; null when no request was needed */
export type Upserted = { ok: true; schemaVersion: string | null; attached: boolean | null } & UpsertCounts;
export type Deleted = { ok: true; deleted: number; schemaVersion: string | null; attached: boolean | null };
export type Listed = { ok: true; datasets: Table[]; cellsTruncated: number };
export type Described = { ok: true; dataset: Table; cellsTruncated: number };
export type Queried = {
  ok: true;
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  cursor: string | null;
  schemaVersion: string;
  cellsTruncated: number;
};
export type ColumnAdded = {
  ok: true;
  columns: { id: string; type: string }[];
  schemaVersion: string;
  attached: boolean;
};
export type ViewUpdated = { ok: true; updated: string; schemaVersion: string; attached: boolean };

export interface DatasetsClient {
  createTable(spec: CreateTableSpec, idempotencyKey: string): Promise<Created | Failure>;
  /** any number of rows; split by 500 rows and by bytes, one request each; a failure carries the counts so far */
  upsertRows(
    boardId: string,
    datasetId: string,
    rows: Row[],
  ): Promise<Upserted | (Failure & { partial: UpsertCounts })>;
  /** any number of keys; 100 per call; a failure carries the count so far */
  deleteRows(
    boardId: string,
    datasetId: string,
    keys: string[],
  ): Promise<Deleted | (Failure & { partial: { deleted: number } })>;
  listTables(boardId: string): Promise<Listed | Failure>;
  describeTable(boardId: string, datasetId: string): Promise<Described | Failure>;
  /** one page; the cursor travels in `query.cursor` */
  queryRows(boardId: string, datasetId: string, query: Record<string, unknown>): Promise<Queried | Failure>;
  updateView(
    boardId: string,
    datasetId: string,
    view: Record<string, unknown>,
  ): Promise<ViewUpdated | Failure>;
  /** appends one column (the board owner's key); the reply lists every column of the table, in order */
  addColumn(boardId: string, datasetId: string, column: ColumnSpec): Promise<ColumnAdded | Failure>;
}

// ---------------------------------------------------------------- decoding

type Obj = Record<string, unknown>;
type Kind = "number" | "string" | "boolean" | "array" | "object" | "string|null";

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function kindOk(value: unknown, kind: Kind): boolean {
  switch (kind) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isObj(value);
    case "string|null":
      return value === null || typeof value === "string";
  }
}

/** the name of the first field of `shape` that is missing or of another type, else null */
function firstBad(json: Obj, shape: Record<string, Kind>): string | null {
  for (const [name, kind] of Object.entries(shape)) if (!kindOk(json[name], kind)) return name;
  return null;
}

const TABLE: Record<string, Kind> = {
  id: "string",
  blockId: "string",
  attached: "boolean",
  columns: "array",
  timezone: "string",
  view: "object",
  sourceLabel: "string|null",
  rowCount: "number",
  lastWriteAt: "string|null",
  schemaVersion: "string",
};

function isTable(value: unknown): value is Table {
  return isObj(value) && firstBad(value, TABLE) === null;
}

function rejectedOf(value: unknown): RejectedRow[] | null {
  if (!Array.isArray(value)) return null;
  const out: RejectedRow[] = [];
  for (const item of value) {
    if (!isObj(item) || typeof item.index !== "number" || typeof item.reason !== "string") return null;
    if (item.key !== undefined && typeof item.key !== "string") return null;
    if (item.column !== undefined && typeof item.column !== "string") return null;
    const row: RejectedRow = { index: item.index, reason: item.reason };
    if (item.key !== undefined) row.key = item.key as string;
    if (item.column !== undefined) row.column = item.column as string;
    out.push(row);
  }
  return out;
}

type Reply = { json: Obj } | Failure;
/** a Failure is the one result shape that carries `ok`; the decoded shapes never do */
const isFailure = (value: object): value is Failure => "ok" in value;

const cut = (json: Obj): number => (typeof json.cellsTruncated === "number" ? json.cellsTruncated : 0);

// ---------------------------------------------------------------- the client

const MAX_ATTEMPTS = 5;
const UPSERT_MAX_ROWS = 500;
const DELETE_MAX_KEYS = 100;
const KEY_MAX = 128;
const RETRY_AFTER_MAX_S = 60;

export function createDatasetsClient(mcp: McpClient, deps: DatasetsDeps): DatasetsClient {
  const fail = (reason: string, retry: Retry, text: string, more: Partial<Refusal> = {}): Failure => ({
    ok: false,
    reason,
    retry,
    text,
    ...more,
  });
  const badReply = (tool: string, what: string): Failure =>
    fail("bad_reply", "never", `${tool}: the reply ${what}`);

  /** full jitter: a random time in [0, min(60 s, 1 s * 2^failures)] */
  const backoff = (failures: number): number => deps.random() * Math.min(60_000, 1000 * 2 ** failures);

  /** What a transport failure means: the failure to return, and the wait before the next attempt (null: not retried). */
  function classifyError(
    error: McpError,
    failures: number,
  ): { failure: Failure; wait: number | null; spent: Failure } {
    const { status } = error;
    if (error.kind === "redirect") {
      const failure = fail("protocol", "never", error.message);
      return { failure, wait: null, spent: failure };
    }
    const text = error.message;
    if (status === 429) {
      const seconds = error.retryAfterSeconds;
      if (seconds !== null && seconds > RETRY_AFTER_MAX_S) {
        const until = new Date(deps.now().getTime() + seconds * 1000).toISOString();
        const failure = fail("rate_limited", "after", text, { until });
        return { failure, wait: null, spent: failure };
      }
      const wait = seconds === null ? backoff(failures) : seconds * 1000 + deps.random() * 1000;
      const failure = fail("rate_limited", "backoff", text);
      return { failure, wait, spent: failure };
    }
    if (status === null || status === 502 || status === 503 || status === 504) {
      const failure = fail("unavailable", "backoff", text);
      return { failure, wait: backoff(failures), spent: failure };
    }
    const final = (reason: string, retry: Retry): Failure => fail(reason, retry, text);
    const failure =
      status === 413
        ? final("body_too_large", "smaller")
        : status === 400
          ? final("batch_too_long", "smaller")
          : status === 401
            ? final("unauthorized", "never")
            : status === 402
              ? final("plan", "never")
              : final("protocol", "never");
    return { failure, wait: null, spent: failure };
  }

  /** One tool call with the retry loop. Answers the success payload (an object naming the contract) or a Failure. */
  async function invoke(
    tool: string,
    args: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<Reply> {
    for (let attempt = 1; ; attempt++) {
      let failure: Failure;
      let wait: number | null;
      try {
        const reply = await mcp.callTool(
          tool,
          args,
          idempotencyKey === undefined ? undefined : { idempotencyKey },
        );
        if (!reply.isError) {
          if (!isObj(reply.json) || reply.json.contract !== DATASETS_CONTRACT)
            return badReply(tool, `does not name ${DATASETS_CONTRACT}`);
          return { json: reply.json };
        }
        // Map appends notices (a quota line) as later text parts: only the first part is the refusal sentence
        failure = { ok: false, ...classifyRefusal(reply.text.split("\n")[0] as string, deps.now()) };
        failure.text = reply.text;
        wait = failure.reason === "busy" ? backoff(attempt) : null;
      } catch (error) {
        if (!(error instanceof McpError)) throw error; // SinkRefusal and anything unexpected: not ours to soften
        ({ failure, wait } = classifyError(error, attempt));
      }
      if (wait === null || attempt >= MAX_ATTEMPTS) return failure;
      await deps.sleep(wait);
    }
  }

  const decode = <T>(
    tool: string,
    reply: Reply,
    shape: Record<string, Kind>,
    build: (j: Obj) => T,
  ): T | Failure => {
    if (isFailure(reply)) return reply;
    const bad = firstBad(reply.json, shape);
    return bad === null ? build(reply.json) : badReply(tool, `lacks a valid field ${bad}`);
  };

  const keyOf = (row: Row): string | undefined => {
    const key = (row as { key?: unknown }).key;
    return typeof key === "string" && [...key].length <= 200 ? key : undefined;
  };

  return {
    async createTable(spec, idempotencyKey) {
      // printable ASCII only: the key is an HTTP header value, and fetch refuses anything else before sending
      if (!/^[\x20-\x7E]{1,128}$/.test(idempotencyKey))
        throw new SinkRefusal(
          `create_dataset: the idempotency key must be 1 to ${KEY_MAX} printable ASCII characters`,
        );
      const json = await invoke("create_dataset", { ...spec }, idempotencyKey);
      return decode(
        "create_dataset",
        json,
        { datasetId: "string", blockId: "string", schemaVersion: "string", columns: "array" },
        (j): Created => ({
          ok: true,
          datasetId: j.datasetId as string,
          blockId: j.blockId as string,
          schemaVersion: j.schemaVersion as string,
          columns: j.columns as Created["columns"],
        }),
      );
    },

    async upsertRows(boardId, datasetId, rows) {
      if (rows.length === 0) throw new SinkRefusal("upsert_rows: no rows to send");
      const request = (batch: Row[]) => ({
        jsonrpc: "2.0",
        id: 1_000_000_000,
        method: "tools/call",
        params: { name: "upsert_rows", arguments: { boardId, datasetId, rows: batch } },
      });
      const base = Buffer.byteLength(JSON.stringify(request([])));
      const chunks: { rows: Row[]; at: number[] }[] = [];
      const tooBig: RejectedRow[] = [];
      let current: { rows: Row[]; at: number[] } = { rows: [], at: [] };
      let size = base;
      rows.forEach((row, index) => {
        const bytes = Buffer.byteLength(JSON.stringify(row)) + 1; // + the comma
        if (base + bytes > MAX_BODY_BYTES) {
          const key = keyOf(row);
          tooBig.push(
            key === undefined ? { index, reason: "row_too_large" } : { index, key, reason: "row_too_large" },
          );
          return;
        }
        if (current.rows.length >= UPSERT_MAX_ROWS || size + bytes > MAX_BODY_BYTES) {
          chunks.push(current);
          current = { rows: [], at: [] };
          size = base;
        }
        current.rows.push(row);
        current.at.push(index);
        size += bytes;
      });
      if (current.rows.length > 0) chunks.push(current);

      const counts: UpsertCounts = { inserted: 0, updated: 0, unchanged: 0, rejected: [...tooBig] };
      let schemaVersion: string | null = null;
      let attached: boolean | null = null;
      const settled = (): UpsertCounts => ({
        ...counts,
        rejected: [...counts.rejected].sort((a, b) => a.index - b.index),
      });
      for (const chunk of chunks) {
        const json = await invoke("upsert_rows", { boardId, datasetId, rows: chunk.rows });
        const done = decode(
          "upsert_rows",
          json,
          {
            inserted: "number",
            updated: "number",
            unchanged: "number",
            rejected: "array",
            schemaVersion: "string",
            attached: "boolean",
          },
          (j) => ({ j, rejected: rejectedOf(j.rejected) }),
        );
        if (isFailure(done)) return { ...done, partial: settled() };
        const rejected = done.rejected;
        if (rejected === null)
          return { ...badReply("upsert_rows", "has a malformed rejected list"), partial: settled() };
        const inputIndexes = rejected.map((item) => chunk.at[item.index]);
        if (inputIndexes.some((at) => at === undefined))
          return { ...badReply("upsert_rows", "names a rejected row outside the batch"), partial: settled() };
        counts.inserted += done.j.inserted as number;
        counts.updated += done.j.updated as number;
        counts.unchanged += done.j.unchanged as number;
        rejected.forEach((item, n) => {
          counts.rejected.push({ ...item, index: inputIndexes[n] as number });
        });
        schemaVersion = done.j.schemaVersion as string;
        attached = done.j.attached as boolean;
      }
      return { ok: true, ...settled(), schemaVersion, attached };
    },

    async deleteRows(boardId, datasetId, keys) {
      if (keys.length === 0) throw new SinkRefusal("delete_rows: no keys to send");
      let deleted = 0;
      let schemaVersion: string | null = null;
      let attached: boolean | null = null;
      for (let from = 0; from < keys.length; from += DELETE_MAX_KEYS) {
        const json = await invoke("delete_rows", {
          boardId,
          datasetId,
          keys: keys.slice(from, from + DELETE_MAX_KEYS),
        });
        const done = decode(
          "delete_rows",
          json,
          { deleted: "number", schemaVersion: "string", attached: "boolean" },
          (j) => ({ j }),
        );
        if (isFailure(done)) return { ...done, partial: { deleted } };
        deleted += done.j.deleted as number;
        schemaVersion = done.j.schemaVersion as string;
        attached = done.j.attached as boolean;
      }
      return { ok: true, deleted, schemaVersion, attached };
    },

    async listTables(boardId) {
      const json = await invoke("list_datasets", { boardId });
      const bad = (): Failure => badReply("list_datasets", "has a malformed table");
      return decode("list_datasets", json, { datasets: "array" }, (j) =>
        (j.datasets as unknown[]).every(isTable)
          ? ({ ok: true, datasets: j.datasets as Table[], cellsTruncated: cut(j) } as Listed)
          : bad(),
      );
    },

    async describeTable(boardId, datasetId) {
      const json = await invoke("describe_dataset", { boardId, datasetId });
      return decode("describe_dataset", json, { dataset: "object" }, (j) =>
        isTable(j.dataset)
          ? ({ ok: true, dataset: j.dataset, cellsTruncated: cut(j) } as Described)
          : badReply("describe_dataset", "has a malformed table"),
      );
    },

    async queryRows(boardId, datasetId, query) {
      const json = await invoke("query_dataset", { boardId, datasetId, query });
      return decode(
        "query_dataset",
        json,
        {
          columns: "array",
          rows: "array",
          truncated: "boolean",
          cursor: "string|null",
          schemaVersion: "string",
        },
        (j): Queried => ({
          ok: true,
          columns: j.columns as string[],
          rows: j.rows as unknown[][],
          truncated: j.truncated as boolean,
          cursor: j.cursor as string | null,
          schemaVersion: j.schemaVersion as string,
          cellsTruncated: cut(j),
        }),
      );
    },

    async updateView(boardId, datasetId, view) {
      const json = await invoke("update_dataset", { boardId, datasetId, view });
      return decode(
        "update_dataset",
        json,
        { updated: "string", schemaVersion: "string", attached: "boolean" },
        (j): ViewUpdated => ({
          ok: true,
          updated: j.updated as string,
          schemaVersion: j.schemaVersion as string,
          attached: j.attached as boolean,
        }),
      );
    },

    async addColumn(boardId, datasetId, column) {
      const json = await invoke("update_dataset", { boardId, datasetId, addColumn: column });
      const decoded = decode(
        "update_dataset",
        json,
        { updated: "string", schemaVersion: "string", attached: "boolean", columns: "array" },
        (j): ColumnAdded => ({
          ok: true,
          columns: j.columns as { id: string; type: string }[],
          schemaVersion: j.schemaVersion as string,
          attached: j.attached as boolean,
        }),
      );
      if (!decoded.ok) return decoded;
      const sound = decoded.columns.every(
        (c) => isObj(c) && typeof c.id === "string" && typeof c.type === "string",
      );
      return sound ? decoded : badReply("update_dataset", "lacks a valid field columns");
    },
  };
}
