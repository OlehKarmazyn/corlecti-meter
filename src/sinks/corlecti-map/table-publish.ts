import { createHash } from "node:crypto";
import type { Store } from "../../store/index.js";
import type { Reader } from "../../store/sources.js";
import { putSyncRow, readSyncRows } from "../../store/sync-state.js";
import {
  absorbLedgerKeys,
  atomically,
  columnsKey,
  dropLedgerKeys,
  forgetTable,
  type LedgerEntry,
  type LedgerRow,
  putLedger,
  readLedger,
  rebuiltKey,
  tableIdKey,
  viewKey,
} from "../../store/table-ledger.js";
import { presentSlots, slotRows, type TableCollection } from "../../tables/table-collect.js";
import { countsOf, dayOf, hashValues, planSlot } from "../../tables/table-plan.js";
import {
  type Cell,
  type ColumnSpec,
  sourceLabel,
  TABLE_SLOTS,
  TABLE_SPECS,
  TABLE_VIEWS,
  TABLES_VERSION,
  type TableSlot,
  VIEWS_VERSION,
} from "../../tables/tables.js";
import type { SlotReport, TablesFailure, TablesReport } from "../types.js";
import { SinkRefusal } from "./client.js";
import type { DatasetsClient, Failure, Table, ColumnSpec as WireColumn } from "./datasets.js";

// ---- the runner --------------------------------------------------------------------------------------------------

export const TABLE_POSITIONS: Record<TableSlot, { x: number; y: number }> = {
  usage: { x: 0, y: 1200 },
  activity: { x: 800, y: 1200 },
  limits: { x: 1600, y: 1200 },
  prompts: { x: 0, y: 2000 },
  hours: { x: 800, y: 2000 },
  limitsNow: { x: 1600, y: 2000 },
  limitCurve: { x: 2400, y: 1200 },
};

export interface TableRunInput {
  client: DatasetsClient;
  boardId: string;
  /** `sinkIdFor(boardId)` */
  sinkId: string;
  timezone: string;
  collection: TableCollection;
  /** reads `sync_state` and the ledger; a dry run passes a read-only reader that may predate the v4 table */
  reader: Reader;
  /** null: a dry run, nothing is written anywhere */
  store: Store | null;
  allowShrink: boolean;
  /** the command a refusal names; omitted: `meter publish --allow-shrink` (one target) */
  shrinkCommand?: string;
  now: string;
  /** tests only: the tables' specs, instead of the ones this build writes */
  specs?: Partial<Record<TableSlot, { title: string; columns: readonly ColumnSpec[] }>>;
}

export async function runTables(input: TableRunInput): Promise<TablesReport> {
  const { client, boardId, sinkId, collection, reader, store, now } = input;
  const dry = store === null;
  const specs: Record<TableSlot, { title: string; columns: readonly ColumnSpec[] }> = {
    ...TABLE_SPECS,
    ...input.specs,
  };
  const sync = readSyncRows(reader, sinkId);
  const ids = new Map<TableSlot, string | null>();
  const rebuilt = new Set<TableSlot>();
  for (const slot of TABLE_SLOTS) {
    ids.set(slot, sync.get(tableIdKey(slot))?.remoteId ?? null);
    if (sync.has(rebuiltKey(slot))) rebuilt.add(slot);
  }
  /** slots a not_found made this run forget: in a dry run the store still holds them, so the run must not read them */
  const forgotten = new Set<TableSlot>();
  let listed: Table[] | null = null;

  const listOnce = async (): Promise<Table[]> => {
    if (listed === null) {
      const found = await client.listTables(boardId);
      if (!found.ok) throw new Stop(found);
      listed = found.datasets;
    }
    return listed;
  };

  const remember = (slot: TableSlot, id: string, created: boolean): void => {
    ids.set(slot, id);
    if (created) rebuilt.add(slot);
    if (store === null) return;
    atomically(store, () => {
      putSyncRow(store, sinkId, tableIdKey(slot), { remoteId: id, payloadHash: null }, now);
      // a table made by this very run is known to be empty: there is nothing to read back from it
      if (created) putSyncRow(store, sinkId, rebuiltKey(slot), { remoteId: null, payloadHash: null }, now);
    });
  };

  const forget = (slot: TableSlot): void => {
    ids.set(slot, null);
    rebuilt.delete(slot);
    forgotten.add(slot);
    listed = null;
    if (store !== null) forgetTable(store, sinkId, slot);
  };

  const recordColumns = (slot: TableSlot, id: string): void => {
    if (store === null) return;
    const payloadHash = columnsHash(specs[slot].columns);
    putSyncRow(store, sinkId, columnsKey(slot), { remoteId: id, payloadHash }, now);
    sync.set(columnsKey(slot), { remoteId: id, payloadHash, syncedAt: now });
  };

  /** Adds the spec's trailing columns the table lacks, one `addColumn` each; a dry run only says which. */
  async function grow(slot: TableSlot, table: Table, report: SlotReport): Promise<void> {
    const wanted = specs[slot].columns;
    let have = table.columns.map((c) => ({ id: c.id, type: c.type }));
    for (const column of wanted.slice(table.columns.length)) {
      if (dry) {
        report.wouldAddColumns.push(column.id);
        continue;
      }
      const expected = [...have, { id: column.id, type: column.type }];
      const added = await client.addColumn(boardId, table.id, column as WireColumn);
      if (added.ok) {
        if (!sameColumns(added.columns, expected)) {
          throw new SlotStop(
            `the table answered an unexpected column list after adding ${column.id}; it is left alone`,
          );
        }
        have = expected;
        report.columnsAdded.push(column.id);
        continue;
      }
      // the reply may have been lost after the column was added: look at the table once before giving up
      listed = null;
      const now = (await listOnce()).find((t) => t.id === table.id);
      const present = now?.columns.find((c) => c.id === column.id);
      if (present !== undefined && present.type === column.type) {
        have = expected;
        report.columnsAdded.push(column.id);
        continue;
      }
      if (added.reason === "unauthorized" || added.reason === "plan") throw new Stop(added);
      if (added.reason === "forbidden_role") {
        const lacking = wanted.slice(have.length).map((c) => c.id);
        throw new SlotStop(
          `the table lacks the column(s) ${lacking.join(", ")}; adding a column is the board owner's key's; it is left alone`,
        );
      }
      throw new SlotStop(`adding the column ${column.id} failed (${added.text}); the table is left alone`);
    }
  }

  /** The local id, else the board's own table with this label and these columns (or the first of them), else one new table */
  async function find(slot: TableSlot, report: SlotReport): Promise<{ id: string | null; created: boolean }> {
    const known = ids.get(slot) ?? null;
    const spec = specs[slot];
    if (known !== null) {
      const noted = sync.get(columnsKey(slot));
      if (
        noted !== undefined &&
        noted.remoteId === known &&
        noted.payloadHash === columnsHash(spec.columns)
      ) {
        return { id: known, created: false };
      }
      const table = (await listOnce()).find((t) => t.id === known);
      if (table === undefined)
        throw new Stop({ ok: false, reason: "not_found", retry: "never", text: NO_SUCH_TABLE });
      if (isPrefix(table.columns, spec.columns)) await grow(slot, table, report);
      else if (!isExact(table.columns, spec.columns)) {
        throw new SlotStop(
          `a table of this board (${known}) has columns this build does not write; it is left alone`,
        );
      }
      recordColumns(slot, known);
      return { id: known, created: false };
    }
    const label = sourceLabel(slot);
    const same = (await listOnce()).filter((t) => t.sourceLabel === label);
    const fit = same.filter((t) => isExact(t.columns, spec.columns));
    const candidates = fit.length > 0 ? fit : same.filter((t) => isPrefix(t.columns, spec.columns));
    const pick = candidates.find((t) => t.attached) ?? candidates[0];
    if (pick !== undefined) {
      if (candidates.length > 1) {
        report.warnings.push(
          `${candidates.length} tables of this board carry the label ${label} (${candidates.map((t) => t.id).join(", ")}); using ${pick.id}`,
        );
      }
      if (!pick.attached) warnDetached(report, spec.title, pick.id);
      if (fit.length === 0) await grow(slot, pick, report);
      remember(slot, pick.id, false);
      recordColumns(slot, pick.id);
      return { id: pick.id, created: false };
    }
    if (same.length > 0) {
      throw new SlotStop(
        `a table of this board (${same.map((t) => t.id).join(", ")}) carries the label ${label} but not the columns this build writes; it is left alone and no table is made`,
      );
    }
    if (dry) {
      report.wouldCreate = true;
      return { id: null, created: true };
    }
    const position = TABLE_POSITIONS[slot];
    const made = await client.createTable(
      {
        boardId,
        title: spec.title,
        columns: spec.columns as WireColumn[],
        timezone: input.timezone,
        source: label,
        positionX: position.x,
        positionY: position.y,
      },
      tableIdempotencyKey(boardId, slot),
    );
    if (!made.ok) throw new Stop(made);
    remember(slot, made.datasetId, true);
    recordColumns(slot, made.datasetId);
    return { id: made.datasetId, created: true };
  }

  /**
   * The rows of the table this meter writes (its own host and each pulled remote), read back into ledger entries. The
   * limits table has no host column: the account's weeks are one set of rows, read whole. So is a table that may hold rows of
   * a remote this target does not show: asking for them by host would send the label.
   */
  async function readBack(slot: TableSlot, id: string): Promise<Map<string, LedgerEntry>> {
    if (slot === "limits" || slot === "limitsNow" || slot === "limitCurve")
      return readBackRows(slot, id, null);
    const hidden = slot === "usage" ? (collection.hiddenHosts ?? []) : [];
    if (hidden.length > 0) return readBackRows(slot, id, [collection.host, ...hidden]);
    const entries = new Map<string, LedgerEntry>();
    for (const host of collection.hosts ?? [collection.host]) {
      for (const [key, entry] of await readBackRows(slot, id, [host])) entries.set(key, entry);
    }
    return entries;
  }

  /** The rows of `hosts` (null: every row): one host is asked for, several are picked from the whole table; nothing read here is ever written back */
  async function readBackRows(
    slot: TableSlot,
    id: string,
    hosts: readonly string[] | null,
  ): Promise<Map<string, LedgerEntry>> {
    const { columns } = specs[slot];
    const full = ["key", ...columns.map((c) => c.id)];
    const entries = new Map<string, LedgerEntry>();
    let cursor: string | undefined;
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES)
        throw new SlotStop("the table has more rows than a read-back follows; it is left alone");
      const page = await client.queryRows(boardId, id, {
        ...(hosts?.length === 1 ? { where: { col: "host", op: "eq", value: hosts[0] as string } } : {}),
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!page.ok) throw new Stop(page);
      // a table that predates a trailing column (a dry run reaches it): its rows lack those cells, read as null
      const want = full.slice(0, Math.max(1, page.columns.length));
      if (
        page.columns.length < 2 ||
        page.columns.length > full.length ||
        page.columns.some((c, i) => c !== want[i])
      ) {
        throw new SlotStop(
          "the table answers with columns other than the ones this build writes; it is left alone",
        );
      }
      for (const row of page.rows) {
        const key = row[0];
        if (typeof key !== "string" || row.length !== want.length) {
          throw new SlotStop("the table answers with a row of an unexpected shape; it is left alone");
        }
        const padded = [...row, ...full.slice(row.length).map(() => null)];
        const entry = ledgerEntryOf(slot, columns, padded, page.cellsTruncated > 0, hosts);
        if (entry !== null) entries.set(key, entry);
      }
      if (page.cursor === null) {
        if (page.truncated) throw new SlotStop("the table cannot be read back in full; it is left alone");
        return entries;
      }
      cursor = page.cursor;
    }
  }

  async function pass(slot: TableSlot, report: SlotReport): Promise<void> {
    const spec = specs[slot];
    const { built, covered } = slotRows(collection, slot);
    if (slot === "limits") report.unknownProducts = collection.limits?.unknownProducts ?? 0;
    if (slot === "limitsNow") report.unknownProducts = collection.limitsNow?.unknownProducts ?? 0;
    const { id, created } = await find(slot, report);
    let ledger: Map<string, LedgerEntry> =
      id === null || forgotten.has(slot) ? new Map() : readLedger(reader, sinkId, slot);
    let rebuilding = false;
    if (id !== null && !created && ledger.size === 0 && !rebuilt.has(slot)) {
      ledger = await readBack(slot, id);
      rebuilding = true;
      if (store !== null) {
        const rows = [...ledger].map(([key, entry]) => ({ key, ...entry }));
        atomically(store, () => {
          putLedger(store, sinkId, slot, rows, now);
          putSyncRow(store, sinkId, rebuiltKey(slot), { remoteId: null, payloadHash: null }, now);
        });
      }
      rebuilt.add(slot);
    }

    const plan = planSlot({
      slot,
      produced: built.rows,
      ledger,
      covered,
      allowShrink: input.allowShrink,
      rebuilding,
      ...(input.shrinkCommand === undefined ? {} : { command: input.shrinkCommand }),
    });
    report.refusals.push(...built.refused.map((r) => ({ date: r.date, reason: r.reason })), ...plan.refused);
    report.unchanged = plan.unchanged.length;
    if (store === null || id === null) {
      if (viewOwed(slot, id)) report.view = "would set";
      report.added = plan.add.length;
      report.changed = plan.change.length;
      report.deleted = plan.remove.length;
      report.keys = {
        add: plan.add.map((p) => p.row.key),
        change: plan.change.map((p) => p.row.key),
        delete: plan.remove,
      };
      return;
    }

    // upsert first, then delete; each reply is ledgered at once, so a delete that fails never leaves a written key unknown.
    // The stale keys are blanked in the same step as their replacements are ledgered: their figures are now in the new rows,
    // and the next run's conservation check must not count them twice.
    const toSend = [...plan.add, ...plan.change];
    const accepted: LedgerRow[] = [];
    const rejectedDates = new Set<string>();
    if (toSend.length > 0) {
      const sent = await client.upsertRows(
        boardId,
        id,
        toSend.map((p) => ({ key: p.row.key, values: p.row.values })),
      );
      if (!sent.ok) throw new Stop(sent);
      if (sent.attached === false) warnDetached(report, spec.title, id);
      const rejected = new Map(sent.rejected.map((r) => [r.index, r.reason]));
      toSend.forEach((p, index) => {
        const reason = rejected.get(index);
        if (reason !== undefined) {
          report.refusals.push({ date: p.day, reason: `the table rejected the row (${reason})` });
          rejectedDates.add(p.day);
          return;
        }
        accepted.push({ key: p.row.key, day: p.day, hash: p.hash, counts: p.counts });
        if (index < plan.add.length) report.added += 1;
        else report.changed += 1;
      });
    }
    // a date whose replacement row the table rejected keeps its old rows
    const remove = plan.remove.filter((key) => !rejectedDates.has(ledger.get(key)?.day ?? ""));
    atomically(store, () => {
      if (accepted.length > 0) putLedger(store, sinkId, slot, accepted, now);
      if (accepted.length > 0 && remove.length > 0) absorbLedgerKeys(store, sinkId, slot, remove);
    });
    if (remove.length > 0) {
      const gone = await client.deleteRows(boardId, id, remove);
      if (!gone.ok) throw new Stop(gone);
      if (gone.attached === false) warnDetached(report, spec.title, id);
      report.deleted = gone.deleted;
      dropLedgerKeys(store, sinkId, slot, remove);
    }
    await setView(slot, id, report, store);
  }

  /** The view is owed until this table has the current views version recorded (a table made or found anew owes it) */
  function viewOwed(slot: TableSlot, id: string | null): boolean {
    if (id === null || forgotten.has(slot)) return true;
    const done = sync.get(viewKey(slot));
    return done === undefined || done.remoteId !== id || done.payloadHash !== VIEWS_VERSION;
  }

  /** Sets the slot's chart view once; a refusal is one warning line, never a failed publish, and is tried again next run */
  async function setView(slot: TableSlot, id: string, report: SlotReport, live: Store): Promise<void> {
    if (!viewOwed(slot, id)) return;
    const done = await client.updateView(boardId, id, TABLE_VIEWS[slot]);
    if (!done.ok) {
      report.warnings.push(
        `the chart view of "${specs[slot].title}" was not set (${done.text}); the next run tries again`,
      );
      return;
    }
    putSyncRow(live, sinkId, viewKey(slot), { remoteId: id, payloadHash: VIEWS_VERSION }, now);
    sync.set(viewKey(slot), { remoteId: id, payloadHash: VIEWS_VERSION, syncedAt: now });
    report.view = "set";
  }

  async function runSlot(slot: TableSlot, report: SlotReport): Promise<void> {
    for (let again = false; ; again = true) {
      try {
        await pass(slot, report);
        return;
      } catch (error) {
        if (again || !(error instanceof Stop && isGone(error.failure))) throw error;
        // The table is not on the map any more: forget it, look at the board once, make it again
        forget(slot);
        Object.assign(report, blank(slot));
      }
    }
  }

  const slots: SlotReport[] = [];
  let failure: TablesFailure | null = null;
  // an optional table exists only when the collection carries its part (a switched-off or ineligible slot sends nothing at all)
  for (const slot of presentSlots(collection)) {
    const report = blank(slot);
    slots.push(report);
    try {
      await runSlot(slot, report);
    } catch (error) {
      if (error instanceof SlotStop) {
        report.stopped = true;
        report.refusals.push({ date: "", reason: error.message });
      } else if (error instanceof Stop) {
        failure = failureOf(error.failure, report.title);
        break;
      } else if (error instanceof SinkRefusal) {
        failure = { exit: 2, outcome: "refused", text: `tables ${report.title}: ${error.message}` };
        break;
      } else throw error;
    }
  }
  return { slots, failure };
}

// ---- helpers ------------------------------------------------------------------------------------------------------

const MAX_PAGES = 200;
const NO_SUCH_TABLE = "No such data table on this map.";

/** The `Idempotency-Key` of a table's create: the same on a retry after a lost reply, different per board, slot and layout. */
export function tableIdempotencyKey(boardId: string, slot: TableSlot): string {
  return createHash("sha256").update(`${boardId}${slot}${TABLES_VERSION}`).digest("hex");
}

/** The step of the target's tables stops with this failure (an exception, so a slot can leave its body at any call). */
class Stop extends Error {
  constructor(readonly failure: Failure) {
    super(failure.text);
  }
}

/** This slot's step stops with a refusal line; the other slot still runs. */
class SlotStop extends Error {}

function blank(slot: TableSlot): SlotReport {
  return {
    slot,
    title: TABLE_SPECS[slot].title,
    added: 0,
    changed: 0,
    unchanged: 0,
    deleted: 0,
    refusals: [],
    warnings: [],
    wouldCreate: false,
    keys: null,
    stopped: false,
    unknownProducts: 0,
    view: null,
    columnsAdded: [],
    wouldAddColumns: [],
  };
}

const isGone = (failure: Failure): boolean =>
  failure.reason === "not_found" && failure.text.startsWith(NO_SUCH_TABLE);

function failureOf(failure: Failure, title: string): TablesFailure {
  if (failure.reason === "unauthorized" || failure.reason === "plan") {
    return { exit: 2, outcome: "refused", text: `tables: ${failure.text}` };
  }
  return { exit: 1, outcome: "failed", text: `tables ${title}: ${failure.text}` };
}

function warnDetached(report: SlotReport, title: string, id: string): void {
  const text = `the table "${title}" (${id}) is not on the map any more; its rows are kept and still written; restore its block from the board's Data tables menu`;
  if (!report.warnings.includes(text)) report.warnings.push(text);
}

/** The columns of the table are exactly the spec's, in order. */
function isExact(have: { id: string; type: string }[], want: readonly ColumnSpec[]): boolean {
  return have.length === want.length && isPrefix(have, want, true);
}

/** The table has fewer columns than the spec and each is the spec's at the same place (`orEqual`: the length is not checked). */
function isPrefix(
  have: { id: string; type: string }[],
  want: readonly ColumnSpec[],
  orEqual = false,
): boolean {
  return (
    (orEqual || have.length < want.length) &&
    have.every((c, i) => c.id === want[i]?.id && c.type === want[i]?.type)
  );
}

function sameColumns(a: { id: string; type: string }[], b: { id: string; type: string }[]): boolean {
  return a.length === b.length && a.every((c, i) => c.id === b[i]?.id && c.type === b[i]?.type);
}

/** The column list a slot's table was checked against, as the first 12 hex chars of sha256 of its `[id, type]` pairs. */
export function columnsHash(columns: readonly ColumnSpec[]): string {
  return createHash("sha256")
    .update(JSON.stringify(columns.map((c) => [c.id, c.type])))
    .digest("hex")
    .slice(0, 12);
}

/** A cell as the publisher builds it: integers and money (whole minor units) arrive as decimal strings. Undefined: unusable. */
export function cellOf(raw: unknown, column: ColumnSpec): Cell | undefined {
  if (raw === null) return null;
  if (column.type === "integer" || column.type === "money") {
    if (typeof raw === "number") return Number.isSafeInteger(raw) ? raw : undefined;
    if (typeof raw === "string" && /^-?\d+$/.test(raw)) {
      const n = Number(raw);
      return Number.isSafeInteger(n) ? n : undefined;
    }
    return undefined;
  }
  if (column.type === "number") return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  if (column.type === "boolean") return typeof raw === "boolean" ? raw : undefined;
  return typeof raw === "string" ? raw : undefined;
}

const CUT_AT = 200;

/**
 * A reply row as a ledger entry, or null for a row of another host (`hosts` null: a table without a host column). A reader's strings are cut at 200 code points (contract
 * section 1): a row on a page that reports a cut, with a cell that cannot be read, or with a text of exactly 200 code points
 * gets a hash no built row can have, so it is sent again and never trusted. The key is `row[0]`, whole.
 */
function ledgerEntryOf(
  slot: TableSlot,
  columns: readonly ColumnSpec[],
  row: unknown[],
  pageCut: boolean,
  hosts: readonly string[] | null,
): LedgerEntry | null {
  const values: Record<string, Cell> = {};
  let cut = pageCut;
  columns.forEach((column, i) => {
    const raw = row[i + 1];
    const cell = cellOf(raw, column);
    if (cell === undefined) {
      cut = true;
      values[column.id] = null;
      return;
    }
    if (typeof cell === "string" && [...cell].length >= CUT_AT) cut = true;
    values[column.id] = cell;
  });
  if (hosts !== null && !hosts.includes(String(values.host))) return null;
  return {
    day: dayOf(slot, values),
    hash: cut ? "cut" : hashValues(values),
    counts: countsOf(slot, values),
  };
}
