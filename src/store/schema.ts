// Schema as data (v1, then each later version's additions). SQL lives in src/store/ only. Evolution is additive: a new version appends a step.

export const SCHEMA_VERSION = 11;

/** From this format on the raw usage of a request is not kept: a copy made of an older one holds what nothing else does. */
export const TEXTS_FORMAT = 11;

export const TABLES_V1: readonly string[] = [
  `CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE requests (
    id INTEGER PRIMARY KEY,
    host_id TEXT NOT NULL,
    ts_utc TEXT NOT NULL,
    tool TEXT NOT NULL,
    session_id TEXT NOT NULL,
    agent_id TEXT,
    model TEXT NOT NULL,
    input INTEGER NOT NULL DEFAULT 0,
    output INTEGER NOT NULL DEFAULT 0,
    cache_read INTEGER NOT NULL DEFAULT 0,
    cache_w5m INTEGER NOT NULL DEFAULT 0,
    cache_w1h INTEGER NOT NULL DEFAULT 0,
    thinking INTEGER NOT NULL DEFAULT 0,
    service_tier TEXT,
    speed TEXT,
    cc_version TEXT,
    src_file TEXT,
    message_id TEXT NOT NULL,
    request_key TEXT NOT NULL,
    cwd TEXT,
    project_root TEXT,
    git_remote TEXT,
    git_branch TEXT,
    attribution_agent TEXT,
    attribution_skill TEXT,
    attribution_mcp TEXT,
    effort TEXT,
    entrypoint TEXT,
    usage_raw TEXT,
    UNIQUE (message_id, request_key)
  )`,
  "CREATE INDEX requests_ts ON requests (ts_utc)",
  "CREATE INDEX requests_host_project_ts ON requests (host_id, project_root, ts_utc)",
  "CREATE INDEX requests_session ON requests (session_id)",
  "CREATE INDEX requests_model ON requests (model)",
  `CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    host_id TEXT NOT NULL,
    type TEXT NOT NULL,
    ts_utc TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    UNIQUE (host_id, type, ts_utc, session_id, payload_hash)
  )`,
  `CREATE TABLE prompts (
    id INTEGER PRIMARY KEY,
    host_id TEXT NOT NULL,
    ts_utc TEXT NOT NULL,
    tool TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    project_root TEXT,
    chars INTEGER NOT NULL,
    is_slash_command INTEGER NOT NULL DEFAULT 0,
    UNIQUE (host_id, session_id, ts_utc, chars)
  )`,
  `CREATE TABLE sessions (
    host_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    project_root TEXT,
    first_ts TEXT,
    last_ts TEXT,
    cc_cost_usd REAL,
    cc_model_usage TEXT,
    lines_added INTEGER,
    lines_removed INTEGER,
    api_ms INTEGER,
    tool_ms INTEGER,
    PRIMARY KEY (host_id, session_id)
  )`,
  `CREATE TABLE files (
    path TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    last_ingested TEXT NOT NULL
  )`,
  `CREATE TABLE pricing (
    model TEXT PRIMARY KEY,
    input REAL NOT NULL,
    output REAL NOT NULL,
    cache_read REAL NOT NULL,
    cache_w5m REAL NOT NULL,
    cache_w1h REAL NOT NULL,
    version TEXT NOT NULL
  )`,
  `CREATE TABLE sync_state (
    sink TEXT NOT NULL,
    period_key TEXT NOT NULL,
    remote_id TEXT,
    payload_hash TEXT,
    synced_at TEXT,
    PRIMARY KEY (sink, period_key)
  )`,
];

/**
 * v2: what a folder (a session cwd or a history project) resolved to, so a run does not enter the same folders again (each
 * entry is trusted for seven days). `project_root` NULL: the folder is in no repo or is gone, and the caller's slug stands in.
 */
export const TABLES_V2: readonly string[] = [
  `CREATE TABLE resolved_folders (
    path TEXT PRIMARY KEY,
    project_root TEXT,
    git_remote TEXT,
    resolved_at TEXT NOT NULL
  )`,
];

/**
 * v3: requests by host, session and time, so the dashboard finds the request that answered a prompt (the first main-thread
 * request of its session at or after it, `readPromptModelMinutes`) by a seek instead of a scan of the whole session.
 */
export const TABLES_V3: readonly string[] = [
  "CREATE INDEX requests_host_session_ts ON requests (host_id, session_id, ts_utc)",
];

/**
 * v4: what the meter last wrote into each Map data table, per row: the key, the local day it belongs to, the hash
 * of its cell values and its counts (nullable: a rebuilt row may have none). `sink` is `sinkIdFor(boardId)`, `slot` the
 * table (`usage` | `activity`). The table's own id lives in `sync_state` (`table:<slot>`). One-way: an older build refuses it.
 */
export const TABLES_V4: readonly string[] = [
  `CREATE TABLE table_ledger (
    sink TEXT NOT NULL,
    slot TEXT NOT NULL,
    row_key TEXT NOT NULL,
    day TEXT NOT NULL,
    values_hash TEXT NOT NULL,
    requests INTEGER,
    input INTEGER,
    output INTEGER,
    cache_read INTEGER,
    cache_write INTEGER,
    prompts INTEGER,
    written_at TEXT NOT NULL,
    PRIMARY KEY (sink, slot, row_key)
  )`,
];

/**
 * v5 (plan limits): the subscription's limit use as the usage endpoint reported it, one row per known window per successful
 * fetch. `utilization` is a percent (0-100, as the endpoint sends it); `resets_at` an ISO time or NULL when it named none.
 * The failure state of the module lives in `meta` (`limits_problem`). One-way: an older build refuses it.
 */
export const TABLES_V5: readonly string[] = [
  `CREATE TABLE limit_snapshots (
    fetched_at TEXT NOT NULL,
    window TEXT NOT NULL,
    utilization REAL NOT NULL,
    resets_at TEXT,
    PRIMARY KEY (fetched_at, window)
  )`,
];

/**
 * v6 (limits by product): the week's split by product (`seven_day_breakdown`) of a successful fetch, one row per product,
 * written in the same transaction as that fetch's `limit_snapshots` rows and keyed by the same `fetched_at`. `percent` is the
 * product's share of the week's use, `percent_of_limit` the same in points of the weekly limit; `window_started_at` and
 * `as_of` are the endpoint's own bounds of the split (ISO). A fetch whose answer had no breakdown has no row here. One-way:
 * an older build refuses it.
 */
export const TABLES_V6: readonly string[] = [
  `CREATE TABLE limit_breakdown (
    fetched_at TEXT NOT NULL,
    key TEXT NOT NULL,
    display_name TEXT NOT NULL,
    percent REAL NOT NULL,
    percent_of_limit REAL NOT NULL,
    window_started_at TEXT NOT NULL,
    as_of TEXT NOT NULL,
    PRIMARY KEY (fetched_at, key)
  )`,
];

/**
 * v7 (plan of the account): the subscription plan Claude Code reported at a fetch, as the raw `organizationRateLimitTier`
 * string (`default_claude_max_20x`), on every window row of that fetch; NULL when the profile named none. Additive; one-way:
 * an older build refuses the store.
 */
export const TABLES_V7: readonly string[] = [`ALTER TABLE limit_snapshots ADD COLUMN plan TEXT`];

/**
 * v8 (name of the plan): Anthropic's own `planDisplayName` at a fetch, beside v7's raw tier, on every window row of that
 * fetch; NULL when the profile had none. Additive; one-way: an older build refuses the store.
 */
export const TABLES_V8: readonly string[] = [`ALTER TABLE limit_snapshots ADD COLUMN plan_name TEXT`];

/**
 * v9 (guarded counts of the hours and activity tables): `table_ledger.extra`, the JSON object of the counts beyond the six
 * columns (`h00`..`h23` of `Requests by hour`, `sessions` of `Activity by day`); NULL when the row has none. Additive;
 * one-way: an older build refuses the store.
 */
export const TABLES_V9: readonly string[] = [`ALTER TABLE table_ledger ADD COLUMN extra TEXT`];

/**
 * v10 (the source chain of the plan limits): `limit_snapshots.source`, where a reading came from (`statusline`, `manual`,
 * `oauth`; NULL is a row of an older build, read as `oauth`), and `plan_origin`, where its plan came from (`claude_code`:
 * Claude Code's profile; `user`: the config's `limits.plan`; NULL with a plan reads as `claude_code`). Additive; one-way: an
 * older build refuses the store.
 */
export const TABLES_V10: readonly string[] = [
  `ALTER TABLE limit_snapshots ADD COLUMN source TEXT`,
  `ALTER TABLE limit_snapshots ADD COLUMN plan_origin TEXT`,
];

/**
 * v11 (the texts kept once): `request_rows` is the requests with every text as an id of `texts`, and the view `requests` gives
 * them back under the column names of format 10, so a query that names `requests` reads either format. The raw usage JSON is
 * gone: what it said beyond the counts is `usage_rest`. `message_id` and `request_key` are unique and stay in the row.
 * `pricing.valid_from`: '' is "from the beginning", any other value is the start of a quarter hour (`usage_quarters.quarter`).
 * The summary (`summary.ts`) is beside it. One-way: an older build refuses the store.
 */
export const REQUEST_TEXTS = [
  "host_id",
  "tool",
  "session_id",
  "model",
  "agent_id",
  "service_tier",
  "speed",
  "cc_version",
  "src_file",
  "cwd",
  "project_root",
  "git_remote",
  "git_branch",
  "attribution_agent",
  "attribution_skill",
  "attribution_mcp",
  "effort",
  "entrypoint",
  "usage_rest",
] as const;

/** The column of `request_rows` that holds the id of the text `name` of the view. */
export function textColumn(name: (typeof REQUEST_TEXTS)[number]): string {
  return `${name.replace(/_id$/, "")}_text`;
}

/** Every request has these four. */
const ALWAYS = new Set<string>(["host_id", "tool", "session_id", "model"]);

export const REQUEST_SUMS = ["input", "output", "cache_read", "cache_w5m", "cache_w1h", "thinking"] as const;

export const TABLES_V11: readonly string[] = [
  "CREATE TABLE texts (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE)",
  `CREATE TABLE request_rows (
    id INTEGER PRIMARY KEY,
    message_id TEXT NOT NULL,
    request_key TEXT NOT NULL,
    ts_utc TEXT NOT NULL,
    ${REQUEST_SUMS.map((column) => `${column} INTEGER NOT NULL DEFAULT 0`).join(",\n    ")},
    ${REQUEST_TEXTS.map((name) => `${textColumn(name)} INTEGER${ALWAYS.has(name) ? " NOT NULL" : ""}`).join(",\n    ")}
  )`,
];

/** Made after the rows are in: an index built at once is faster than one that grows. */
export const INDEXES_V11: readonly string[] = [
  "CREATE UNIQUE INDEX request_rows_key ON request_rows (message_id, request_key)",
  "CREATE INDEX request_rows_ts ON request_rows (ts_utc)",
  "CREATE INDEX request_rows_session_ts ON request_rows (session_text, ts_utc)",
];

export const VIEW_V11 = `CREATE VIEW requests AS SELECT
  r.id AS id, r.message_id AS message_id, r.request_key AS request_key, r.ts_utc AS ts_utc,
  ${REQUEST_SUMS.map((column) => `r.${column} AS ${column}`).join(", ")},
  ${REQUEST_TEXTS.map((name) => `${name}_t.text AS ${name}`).join(",\n  ")}
  FROM request_rows r
  ${REQUEST_TEXTS.map((name) => `LEFT JOIN texts ${name}_t ON ${name}_t.id = r.${textColumn(name)}`).join("\n  ")}`;

export const PRICING_V11: readonly string[] = [
  `CREATE TABLE pricing_v11 (
    model TEXT NOT NULL,
    input REAL NOT NULL,
    output REAL NOT NULL,
    cache_read REAL NOT NULL,
    cache_w5m REAL NOT NULL,
    cache_w1h REAL NOT NULL,
    version TEXT NOT NULL,
    valid_from TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (model, valid_from)
  )`,
  `INSERT INTO pricing_v11 (model, input, output, cache_read, cache_w5m, cache_w1h, version)
   SELECT model, input, output, cache_read, cache_w5m, cache_w1h, version FROM pricing`,
  "DROP TABLE pricing",
  "ALTER TABLE pricing_v11 RENAME TO pricing",
];
