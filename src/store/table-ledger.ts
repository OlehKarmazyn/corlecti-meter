import type { Store } from "./index.js";
import type { Reader } from "./sources.js";
import { dropSyncRow } from "./sync-state.js";

// The per-table row ledger: for each Map data table (`slot`) of each sink, the rows the meter last saw written, by
// key, with the hash of their values and their counts. It is written only from a write's reply (the caller's rule), so an
// unanswered write leaves the ledger as it was and the next run sends it again. SQL stays in src/store/.

export interface LedgerCounts {
  requests: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  prompts: number | null;
  /** further guarded counts by column id (`h09`, `sessions`); absent when the slot has none */
  extra?: Record<string, number | null>;
}

export interface LedgerEntry {
  /** the local day (`YYYY-MM-DD`) the row belongs to */
  day: string;
  /** sha256 of the canonical JSON of the row's cell values; a value that no produced row can match marks a row read back cut */
  hash: string;
  counts: LedgerCounts;
}

export interface LedgerRow extends LedgerEntry {
  key: string;
}

/** The `sync_state` key of a slot's table id, and of the marker that a rebuild from the table finished. */
export const tableIdKey = (slot: string): string => `table:${slot}`;
export const rebuiltKey = (slot: string): string => `table:${slot}:rebuilt`;
/**
 * The `sync_state` key that records the chart view the meter set on a slot's table: `remote_id` is the table it was set on,
 * `payload_hash` the views version. Kept when the table is forgotten: a new table has another id, so it gets its view.
 */
export const viewKey = (slot: string): string => `table:${slot}:view`;

/** The `sync_state` key of the column list a slot's table was last known to carry: `remote_id` the table, `payload_hash` the spec's columns hash. */
export const columnsKey = (slot: string): string => `table:${slot}:columns`;

const count = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const parseExtra = (value: unknown): Record<string, number | null> | undefined => {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, number | null>)
      : undefined;
  } catch {
    return undefined;
  }
};

/** Every ledger row of one slot of one sink. A store without the table (a v3 store seen by a read-only dry run) is an empty ledger. */
export function readLedger(reader: Reader, sink: string, slot: string): Map<string, LedgerEntry> {
  const present = reader.db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'table_ledger'")
    .get();
  if (present === undefined) return new Map();
  // a read-only reader on a store of an older build has no `extra` column: it reads as no extra counts
  const hasExtra = reader.db
    .prepare("SELECT 1 AS found FROM pragma_table_info('table_ledger') WHERE name = 'extra'")
    .get();
  const rows = reader.db
    .prepare(
      `SELECT row_key, day, values_hash, requests, input, output, cache_read, cache_write, prompts, ${hasExtra === undefined ? "NULL" : "extra"} AS extra
       FROM table_ledger WHERE sink = ? AND slot = ?`,
    )
    .all(sink, slot);
  return new Map(
    rows.map((r) => [
      String(r.row_key),
      {
        day: String(r.day),
        hash: String(r.values_hash),
        counts: {
          requests: count(r.requests),
          input: count(r.input),
          output: count(r.output),
          cacheRead: count(r.cache_read),
          cacheWrite: count(r.cache_write),
          prompts: count(r.prompts),
          ...(parseExtra(r.extra) === undefined ? {} : { extra: parseExtra(r.extra) }),
        },
      },
    ]),
  );
}

/** All or nothing, inside or outside a transaction (a savepoint nests). */
export function atomically<T>(store: Store, fn: () => T): T {
  store.db.exec("SAVEPOINT ledger_tx");
  try {
    const result = fn();
    store.db.exec("RELEASE ledger_tx");
    return result;
  } catch (error) {
    store.db.exec("ROLLBACK TO ledger_tx");
    store.db.exec("RELEASE ledger_tx");
    throw error;
  }
}

/** Insert or replace rows in ONE transaction. */
export function putLedger(store: Store, sink: string, slot: string, rows: LedgerRow[], at: string): void {
  const put = store.db.prepare(
    `INSERT INTO table_ledger
       (sink, slot, row_key, day, values_hash, requests, input, output, cache_read, cache_write, prompts, extra, written_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (sink, slot, row_key) DO UPDATE SET
       day = excluded.day, values_hash = excluded.values_hash, requests = excluded.requests, input = excluded.input,
       output = excluded.output, cache_read = excluded.cache_read, cache_write = excluded.cache_write,
       prompts = excluded.prompts, extra = excluded.extra, written_at = excluded.written_at`,
  );
  atomically(store, () => {
    for (const { key, day, hash, counts } of rows) {
      put.run(
        sink,
        slot,
        key,
        day,
        hash,
        counts.requests,
        counts.input,
        counts.output,
        counts.cacheRead,
        counts.cacheWrite,
        counts.prompts,
        counts.extra === undefined ? null : JSON.stringify(counts.extra),
        at,
      );
    }
  });
}

export function dropLedgerKeys(store: Store, sink: string, slot: string, keys: string[]): void {
  const drop = store.db.prepare("DELETE FROM table_ledger WHERE sink = ? AND slot = ? AND row_key = ?");
  atomically(store, () => {
    for (const key of keys) drop.run(sink, slot, key);
  });
}

export function clearLedger(store: Store, sink: string, slot: string): void {
  store.db.prepare("DELETE FROM table_ledger WHERE sink = ? AND slot = ?").run(sink, slot);
}

/** The table is gone or replaced: its id, its rebuilt marker and its ledger go together. */
export function forgetTable(store: Store, sink: string, slot: string): void {
  atomically(store, () => {
    dropSyncRow(store, sink, tableIdKey(slot));
    dropSyncRow(store, sink, rebuiltKey(slot));
    dropSyncRow(store, sink, columnsKey(slot));
    clearLedger(store, sink, slot);
  });
}

/**
 * The counts of these keys now live in rows that were written: blank them and mark the row's hash unsure (keep key and day: a delete of it is owed, and if its key is built again the row is sent again, since the delete may have landed) so a later conservation
 * check does not count the same figures twice while the delete of these keys is still owed.
 */
export function absorbLedgerKeys(store: Store, sink: string, slot: string, keys: string[]): void {
  const blank = store.db.prepare(
    `UPDATE table_ledger SET values_hash = 'unsure', requests = NULL, input = NULL, output = NULL, cache_read = NULL, cache_write = NULL, prompts = NULL, extra = NULL
     WHERE sink = ? AND slot = ? AND row_key = ?`,
  );
  atomically(store, () => {
    for (const key of keys) blank.run(sink, slot, key);
  });
}
