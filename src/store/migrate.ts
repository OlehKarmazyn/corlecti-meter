import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { COMPACT_META } from "./compact.js";
import {
  INDEXES_V11,
  PRICING_V11,
  REQUEST_SUMS,
  REQUEST_TEXTS,
  SCHEMA_VERSION,
  TABLES_V1,
  TABLES_V2,
  TABLES_V3,
  TABLES_V4,
  TABLES_V5,
  TABLES_V6,
  TABLES_V7,
  TABLES_V8,
  TABLES_V9,
  TABLES_V10,
  TABLES_V11,
  textColumn,
  VIEW_V11,
} from "./schema.js";
import { buildSummary, compareSummary, SUMMARY_TABLE } from "./summary.js";
import { cleanRemote, forgetTexts, limited, TEXT_LIMITS, textId, usageRest } from "./texts.js";

export class SchemaTooNewError extends Error {
  constructor(found: number, supported: number) {
    // the menu bar plugin looks for the first words in the job log
    super(
      `the history was made by a newer version of Meter (schema ${found}, this one knows ${supported}). Run \`npm i -g corlecti-meter@latest\`, then \`meter install\``,
    );
    this.name = "SchemaTooNewError";
  }
}

export class NotAStoreError extends Error {
  constructor(path?: string) {
    super(
      `${path ?? "database"} is not a corlecti-meter store (it has tables but no meta table); refusing to touch it`,
    );
    this.name = "NotAStoreError";
  }
}

interface Step {
  version: number;
  up(db: DatabaseSync): void;
}

/** The six token sums and the count: what the rows of the new format must add up to, to the last one. */
function totalsOf(db: DatabaseSync, table: string): string {
  const sums = REQUEST_SUMS.map((column) => `coalesce(sum(${column}), 0) || ''`).join(" || ' ' || ");
  return String(db.prepare(`SELECT count(*) || ' ' || ${sums} AS totals FROM ${table}`).get()?.totals);
}

/** The keys of `TEXT_LIMITS` are the camelCase names of the columns. */
const LIMIT_OF = new Map<string, number>(
  Object.entries(TEXT_LIMITS).map(([name, max]) => [
    name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
    max,
  ]),
);

function restOf(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    return usageRest(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** A text of a request of format 10 as format 11 keeps it. */
function keptText(name: string, row: Record<string, unknown>): string | null {
  const stored = row[name === "usage_rest" ? "usage_raw" : name];
  if (stored === null || stored === undefined) return null;
  const text = String(stored);
  if (name === "usage_rest") return restOf(text);
  if (name === "git_remote") return cleanRemote(text);
  const max = LIMIT_OF.get(name);
  return max === undefined ? text : limited(text, max);
}

/** Step 11: every request is written again, with the ids of its texts. Its own checks run before the version is written. */
function textsOnce(db: DatabaseSync): void {
  for (const statement of TABLES_V11) db.exec(statement);
  const before = totalsOf(db, "requests");
  const columns = [
    "id",
    "message_id",
    "request_key",
    "ts_utc",
    ...REQUEST_SUMS,
    ...REQUEST_TEXTS.map(textColumn),
  ];
  const insert = db.prepare(
    `INSERT INTO request_rows (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  // in pages, not with `iterate()`: node:sqlite of Node 22.15 can finalize a statement under its own iterator
  const page = db.prepare("SELECT * FROM requests WHERE id > ? ORDER BY id LIMIT 5000");
  for (let rows = page.all(0); rows.length > 0; rows = page.all(Number(rows.at(-1)?.id))) {
    for (const row of rows) {
      const texts = REQUEST_TEXTS.map((name) => {
        const text = keptText(name, row);
        return text === null ? null : textId(db, text);
      });
      insert.run(
        ...[
          row.id,
          row.message_id,
          row.request_key,
          row.ts_utc,
          ...REQUEST_SUMS.map((column) => row[column]),
        ].map((value) => value as string | number),
        ...texts,
      );
    }
  }
  db.exec("DROP TABLE requests");
  for (const statement of [...INDEXES_V11, VIEW_V11, ...SUMMARY_TABLE]) db.exec(statement);
  buildSummary(db);
  const update = db.prepare("UPDATE resolved_folders SET git_remote = ? WHERE path = ?");
  for (const row of db
    .prepare("SELECT path, git_remote FROM resolved_folders WHERE git_remote IS NOT NULL")
    .all()) {
    update.run(cleanRemote(String(row.git_remote)), String(row.path));
  }
  // the old remotes and usage objects are in the free pages until the file is written anew
  const held = db.prepare(
    "SELECT EXISTS (SELECT 1 FROM request_rows) OR EXISTS (SELECT 1 FROM resolved_folders) AS held",
  );
  if (Number(held.get()?.held) === 1) {
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')").run(COMPACT_META);
  }
  for (const statement of PRICING_V11) db.exec(statement);
  const after = totalsOf(db, "request_rows");
  if (after !== before) throw new Error(`the new rows add up to ${after}, the old ones to ${before}`);
  const differing = compareSummary(db);
  if (differing !== 0) throw new Error(`${differing} rows of the totals do not agree with their requests`);
}

// Ordered, additive steps. A step never rewrites an older one; a new version appends here.
const STEPS: readonly Step[] = [
  {
    version: 1,
    up(db) {
      for (const statement of TABLES_V1) db.exec(statement);
      const insert = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
      insert.run("host_id", randomUUID());
      insert.run("pricing_version", "");
    },
  },
  {
    version: 2,
    up(db) {
      for (const statement of TABLES_V2) db.exec(statement);
    },
  },
  {
    version: 3,
    up(db) {
      for (const statement of TABLES_V3) db.exec(statement);
    },
  },
  {
    version: 4,
    up(db) {
      for (const statement of TABLES_V4) db.exec(statement);
    },
  },
  {
    version: 5,
    up(db) {
      for (const statement of TABLES_V5) db.exec(statement);
    },
  },
  {
    version: 6,
    up(db) {
      for (const statement of TABLES_V6) db.exec(statement);
    },
  },
  {
    version: 7,
    up(db) {
      for (const statement of TABLES_V7) db.exec(statement);
    },
  },
  {
    version: 8,
    up(db) {
      for (const statement of TABLES_V8) db.exec(statement);
    },
  },
  {
    version: 9,
    up(db) {
      for (const statement of TABLES_V9) db.exec(statement);
    },
  },
  {
    version: 10,
    up(db) {
      for (const statement of TABLES_V10) db.exec(statement);
    },
  },
  { version: 11, up: textsOnce },
];

function hasMeta(db: DatabaseSync): boolean {
  return (
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !==
    undefined
  );
}

/**
 * Fail closed on a foreign database: objects but no meta table. Writes nothing (call before any pragma). One
 * statement, so a concurrent first migration by another process is seen whole or not at all.
 */
export function assertStoreOrEmpty(db: DatabaseSync, path?: string): void {
  const row = db
    .prepare(
      `SELECT count(*) AS objects, coalesce(sum(type = 'table' AND name = 'meta'), 0) AS metas
       FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'`,
    )
    .get();
  if (Number(row?.objects) > 0 && Number(row?.metas) === 0) throw new NotAStoreError(path);
}

function currentVersion(db: DatabaseSync): number {
  assertStoreOrEmpty(db);
  if (!hasMeta(db)) return 0;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  const version = Number(row?.value);
  if (!Number.isInteger(version) || version < 0) {
    throw new Error("store meta.schema_version is missing or not an integer; refusing to migrate");
  }
  return version;
}

/** Takes a failed transaction back. On some errors SQLite has done so itself, and the first error is the one to tell. */
export function rollback(db: DatabaseSync): void {
  try {
    db.exec("ROLLBACK");
  } catch {
    // no transaction is open any more
  }
}

/** Bring the DB to the latest schema. Idempotent; refuses (never downgrades) a DB newer than the code. */
export function migrate(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const found = currentVersion(db);
    if (found > SCHEMA_VERSION) throw new SchemaTooNewError(found, SCHEMA_VERSION);
    for (const step of STEPS) {
      if (step.version <= found) continue;
      step.up(db);
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(String(step.version));
    }
    db.exec("COMMIT");
  } catch (error) {
    forgetTexts(db);
    rollback(db);
    throw error;
  }
}
