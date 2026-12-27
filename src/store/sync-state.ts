import type { Store } from "./index.js";
import type { Reader } from "./sources.js";

// What a sink remembers between runs (`sync_state`, keyed by sink and period key) and the republish flag `reprice`
// raises. SQL stays in src/store/. The sink name carries the board (`corlecti-map:<boardId>`), so moving to another
// board never reuses a remote id or skips a period.

// Rows under a reserved period key (they start with `~`, which no block key does) belong to the sink, not to a block: the
// totals last published for a month or the Activity block, the floor when the live block cannot be read.
export const TOTALS_PREFIX = "~totals:";

export interface StoredSyncRow {
  remoteId: string | null;
  payloadHash: string | null;
  syncedAt: string | null;
}

/** Every row of one sink, by period key. */
export function readSyncRows(reader: Reader, sink: string): Map<string, StoredSyncRow> {
  const rows = reader.db
    .prepare("SELECT period_key, remote_id, payload_hash, synced_at FROM sync_state WHERE sink = ?")
    .all(sink);
  return new Map(
    rows.map((r) => [
      String(r.period_key),
      {
        remoteId: r.remote_id === null ? null : String(r.remote_id),
        payloadHash: r.payload_hash === null ? null : String(r.payload_hash),
        syncedAt: r.synced_at === null ? null : String(r.synced_at),
      },
    ]),
  );
}

export function putSyncRow(
  store: Store,
  sink: string,
  key: string,
  row: { remoteId: string | null; payloadHash: string | null },
  syncedAt: string,
): void {
  store.db
    .prepare(
      `INSERT INTO sync_state (sink, period_key, remote_id, payload_hash, synced_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (sink, period_key) DO UPDATE SET
         remote_id = excluded.remote_id, payload_hash = excluded.payload_hash, synced_at = excluded.synced_at`,
    )
    .run(sink, key, row.remoteId, row.payloadHash, syncedAt);
}

export function dropSyncRow(store: Store, sink: string, key: string): void {
  store.db.prepare("DELETE FROM sync_state WHERE sink = ? AND period_key = ?").run(sink, key);
}

/** `meta.republish_pending`: the price version `reprice` moved to and history was not yet republished for. */
export function readRepublishPending(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'republish_pending'").get();
  return row === undefined || String(row.value) === "" ? null : String(row.value);
}

export function clearRepublishPending(store: Store): void {
  store.db.prepare("DELETE FROM meta WHERE key = 'republish_pending'").run();
}
