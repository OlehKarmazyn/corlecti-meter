import type { PublishTarget, TargetKind } from "../config/schema.js";
import type { ActivityObject, PeriodObject } from "../contract/period.js";
import type { TableCollection } from "../tables/table-collect.js";
import type { PlanRefusal } from "../tables/table-plan.js";
import type { TableSlot } from "../tables/tables.js";

// The Sink interface: one sink per kind of publish target. `cli/publish.ts` picks it with one `switch (target.kind)`
// (`sinkFor`) and hands it the target, the period records and the table rows; the sink writes them its own way and says
// what it did in the report the CLI prints. The rollup, the tables and the store know nothing about it (dependencies point
// inward). `BlockSink` below is the Map sink's own block-level interface.

export type SinkObject = PeriodObject | ActivityObject;

/** One contract object and the stable key of its slot: `today`, `last7`, `last30`, `month:2026-10`, `activity`. */
export interface SinkPeriod {
  key: string;
  object: SinkObject;
}

/** What a sink remembers about one slot between runs (the `sync_state` row). */
export interface SyncRow {
  remoteId: string | null;
  payloadHash: string | null;
}

/** Per-sink memory. A dry run gets one whose writes are dropped. */
export interface SyncState {
  get(key: string): SyncRow | null;
  put(key: string, row: SyncRow): void;
  drop(key: string): void;
}

export interface PlannedWrite {
  action: "create" | "update";
  key: string;
  title: string;
}

/** A block the sink would not send: named, never stored as synced. */
export interface RefusedBlock {
  key: string;
  title: string;
  reason: string;
  /** why: over the block body, or a month / Activity block on the board this store never wrote (it may hold more) */
  cause: "size" | "not-ours";
}

export interface PublishReport {
  /** every block written (or, in a dry run, that would be written), in order */
  writes: PlannedWrite[];
  /** blocks whose hash matched and that were left alone */
  unchanged: number;
  warnings: string[];
  /** blocks refused one by one; the run went on with every other block */
  refused: RefusedBlock[];
}

export interface PublishOptions {
  /** record the writes instead of sending them */
  dryRun: boolean;
  /** ignore every stored hash (reprice --publish) */
  force: boolean;
  /**
   * take over a month or Activity block that is on the board but that this store never wrote (`--allow-shrink`): it may
   * hold more than this store knows (another computer, a rebuilt store), so without the flag it is left as it is
   */
  allowShrink?: boolean;
}

/** The Map text path's block-level sink: `createMapSink` in `corlecti-map/publish.ts`. */
export interface BlockSink {
  /** the `sync_state.sink` value, e.g. `corlecti-map:<boardId>` */
  readonly id: string;
  publish(periods: SinkPeriod[], options: PublishOptions): Promise<PublishReport>;
}

/** What one table slot of a run did (both sinks report it; a `file` sink fills `added` and `refusals` only). */
export interface SlotReport {
  slot: TableSlot;
  title: string;
  added: number;
  changed: number;
  unchanged: number;
  deleted: number;
  /** one stderr line each: `refused: <title>: <date>: <reason>` */
  refusals: PlanRefusal[];
  warnings: string[];
  /** dry run: the table does not exist yet */
  wouldCreate: boolean;
  /** dry run: the keys a real run would send */
  keys: { add: string[]; change: string[]; delete: string[] } | null;
  /** this slot's step ended early (a refusal line says why); the other slot still ran */
  stopped: boolean;
  /** the limits slot: how many unknown product keys were added into `other_pct` (0 elsewhere) */
  unknownProducts: number;
  /** the chart view this run set (`set`) or a real run would set (`would set`); null: already set, or not this run */
  view: "set" | "would set" | null;
  /** the trailing columns this run added to the live table */
  columnsAdded: string[];
  /** dry run: the trailing columns a real run would add */
  wouldAddColumns: string[];
}

export interface TablesFailure {
  exit: 1 | 2;
  outcome: "failed" | "refused";
  /** the stderr line */
  text: string;
}

export interface TablesReport {
  slots: SlotReport[];
  failure: TablesFailure | null;
}

/** The kind of a sink: the `kind` of the publish targets it serves. */
export type SinkKind = TargetKind;

/**
 * What a sink is given for one target. Both parts are thunks: only the Map sink pays for the period records, and the
 * tables are collected only when a sink asks (the Map sink: after its board verified).
 */
export interface SinkInput {
  target: PublishTarget;
  records: () => SinkPeriod[];
  tables: () => TableCollection;
}

export interface SinkRunOptions {
  /** write nothing anywhere; report what a real run would write */
  dryRun: boolean;
  /** ignore every stored hash (reprice --publish) */
  force: boolean;
  /** let a settings change lower what a table holds (`--allow-shrink`) */
  allowShrink: boolean;
}

export interface SinkResult {
  /** the text path (Map) or one line per file written (file) */
  report: PublishReport;
  /** the data tables; null when they did not run */
  tables: TablesReport | null;
  /** requests made to a remote (0 for a local sink) */
  calls: number;
}

/** One destination kind. A throw fails this target only: the CLI goes on with the next one. */
export interface Sink {
  readonly kind: SinkKind;
  publish(input: SinkInput, options: SinkRunOptions): Promise<SinkResult>;
}
