import type { ScriptedReply, WireCall } from "./fake-map.js";

// A stateful stand-in for Map's data tables behind `FakeMap.datasetHandler`. It keeps tables and rows, answers the
// five tools the publisher uses in the shape of the contract (`map-datasets@1`: integers and money come back as decimal
// strings, `Idempotency-Key` replays a create) and nothing else. Row-level rules of the real server are not copied: only
// `unknown_column` (a row naming a column the table lacks) and a scripted `rejectKeys`.

export interface ServedColumn {
  id: string;
  name: string;
  type: string;
  [more: string]: unknown;
}

export interface ServedTable {
  id: string;
  blockId: string;
  boardId: string;
  title: string;
  columns: ServedColumn[];
  source: string | null;
  attached: boolean;
  timezone: string;
  positionX: number | undefined;
  positionY: number | undefined;
  rows: Map<string, Record<string, unknown>>;
  /** the chart view `update_dataset` last wrote; a new table's is `{kind: "table"}` */
  view: Record<string, unknown>;
}

const CONTRACT = "map-datasets@1";
const NO_TABLE = "No such data table on this map.";
// recorded in Map's update_dataset.duplicate_column.json and update_dataset.forbidden_role.json
const DUPLICATE_COLUMN = "A column with that id already exists. Choose an id the table does not use yet.";
const FORBIDDEN_ROLE =
  "Your role or reach on this map does not allow that. A viewer or commenter cannot change a data table. An editor can push rows and change the title, description or view, and create a table unless the credential is limited to a branch; deleting rows and changing columns are the map's owner's. Nothing was changed. If you need that, ask the map's owner.";

export class TableServer {
  readonly tables = new Map<string, ServedTable>();
  /** keys the server rejects as `invalid_row` */
  readonly rejectKeys = new Set<string>();
  /** every row is rejected as `invalid_row` */
  rejectEvery = false;
  /** rows a rows-mode query returns per page (the real cap is 200; a small number exercises the cursor) */
  pageSize = 200;
  private next = 1;
  private readonly creates = new Map<string, unknown>();

  readonly handler = (tool: string, args: Record<string, unknown>, call: WireCall): ScriptedReply => {
    switch (tool) {
      case "create_dataset":
        return this.create(args, call.idempotencyKey);
      case "list_datasets":
        return this.list(String(args.boardId));
      case "upsert_rows":
        return this.upsert(args);
      case "delete_rows":
        return this.remove(args);
      case "query_dataset":
        return this.query(args);
      case "update_dataset":
        return args.addColumn === undefined ? this.updateView(args) : this.addColumn(args);
      default:
        return { text: `table-server: no handler for ${tool}`, isError: true };
    }
  };

  /** a table that already sits on the board, as a human or another run left it */
  seed(
    boardId: string,
    over: Partial<ServedTable> & { title: string; columns: ServedColumn[] },
  ): ServedTable {
    const id = over.id ?? `00000000-0000-4000-8000-${String(this.next++).padStart(12, "0")}`;
    const table: ServedTable = {
      id,
      blockId: `blk-${id}`,
      boardId,
      source: null,
      attached: true,
      timezone: "UTC",
      positionX: undefined,
      positionY: undefined,
      rows: new Map(),
      view: { kind: "table" },
      ...over,
    };
    this.tables.set(id, table);
    return table;
  }

  /** the server's idempotency window (5 minutes) has passed: a repeated key makes a new table */
  expireIdempotency(): void {
    this.creates.clear();
  }

  /** the table a test expects exactly one of */
  only(): ServedTable {
    const all = [...this.tables.values()];
    if (all.length !== 1) throw new Error(`expected one table, found ${all.length}`);
    return all[0] as ServedTable;
  }

  byTitle(title: string): ServedTable {
    const found = [...this.tables.values()].filter((t) => t.title === title);
    if (found.length !== 1) throw new Error(`expected one table "${title}", found ${found.length}`);
    return found[0] as ServedTable;
  }

  private ok(body: Record<string, unknown>): ScriptedReply {
    return { json: { contract: CONTRACT, ...body } };
  }

  private table(args: Record<string, unknown>): ServedTable | null {
    const found = this.tables.get(String(args.datasetId));
    return found !== undefined && found.boardId === String(args.boardId) ? found : null;
  }

  private create(args: Record<string, unknown>, idempotencyKey: string | null): ScriptedReply {
    if (idempotencyKey !== null && this.creates.has(idempotencyKey)) {
      return this.creates.get(idempotencyKey) as ScriptedReply;
    }
    const columns = args.columns as ServedColumn[];
    const table = this.seed(String(args.boardId), {
      title: String(args.title),
      columns,
      source: typeof args.source === "string" ? args.source : null,
      timezone: typeof args.timezone === "string" ? args.timezone : "UTC",
      positionX: typeof args.positionX === "number" ? args.positionX : undefined,
      positionY: typeof args.positionY === "number" ? args.positionY : undefined,
    });
    const reply = this.ok({
      datasetId: table.id,
      blockId: table.blockId,
      schemaVersion: "v1",
      columns: columns.map((c) => ({ id: c.id, type: c.type })),
    });
    if (idempotencyKey !== null) this.creates.set(idempotencyKey, reply);
    return reply;
  }

  private list(boardId: string): ScriptedReply {
    const datasets = [...this.tables.values()]
      .filter((t) => t.boardId === boardId)
      .map((t) => ({
        id: t.id,
        blockId: t.blockId,
        attached: t.attached,
        columns: t.columns.map((c) => ({ id: c.id, name: c.name, type: c.type })),
        timezone: t.timezone,
        view: t.view,
        sourceLabel: t.source,
        rowCount: t.rows.size,
        lastWriteAt: null,
        schemaVersion: "v1",
      }));
    return this.ok({ untrusted: true, source: "dataset", tool: "list_datasets", datasets });
  }

  private stored(table: ServedTable, values: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const column of table.columns) {
      const value = values[column.id] ?? null;
      const numeric = column.type === "integer" || column.type === "money";
      out[column.id] = numeric && typeof value === "number" ? String(value) : value;
    }
    return out;
  }

  private upsert(args: Record<string, unknown>): ScriptedReply {
    const table = this.table(args);
    if (table === null) return { text: NO_TABLE, isError: true };
    const rows = args.rows as { key: string; values: Record<string, unknown> }[];
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    const rejected: { index: number; key?: string; reason: string }[] = [];
    for (const [index, row] of rows.entries()) {
      const unknown = Object.keys(row.values).find((id) => !table.columns.some((c) => c.id === id));
      if (unknown !== undefined) {
        rejected.push({ index, key: row.key, reason: "unknown_column" });
        continue;
      }
      if (this.rejectEvery || this.rejectKeys.has(row.key)) {
        rejected.push({ index, key: row.key, reason: "invalid_row" });
        continue;
      }
      const next = this.stored(table, row.values);
      const held = table.rows.get(row.key);
      if (held === undefined) inserted += 1;
      else if (JSON.stringify(held) === JSON.stringify(next)) unchanged += 1;
      else updated += 1;
      table.rows.set(row.key, next);
    }
    return this.ok({
      inserted,
      updated,
      unchanged,
      rejected,
      schemaVersion: "v1",
      attached: table.attached,
    });
  }

  /** `update_dataset` addColumn is refused as an editor's key is (the recorded `forbidden_role` text) */
  forbidAddColumn = false;
  /** the next addColumn is applied and then answered with an error (a lost reply) */
  dropAddReply = false;

  private addColumn(args: Record<string, unknown>): ScriptedReply {
    const table = this.table(args);
    if (table === null) return { text: NO_TABLE, isError: true };
    if (this.forbidAddColumn) return { text: FORBIDDEN_ROLE, isError: true };
    const column = args.addColumn as ServedColumn;
    if (table.columns.some((c) => c.id === column.id)) return { text: DUPLICATE_COLUMN, isError: true };
    table.columns.push(column);
    if (this.dropAddReply) {
      this.dropAddReply = false;
      return { text: "The request timed out.", isError: true };
    }
    return this.ok({
      updated: "addColumn",
      schemaVersion: "v1",
      attached: table.attached,
      columns: table.columns.map((c) => ({ id: c.id, type: c.type })),
    });
  }

  /** views refused as a whole, by table title (the real server refuses a view it cannot draw) */
  readonly rejectViews = new Set<string>();

  private updateView(args: Record<string, unknown>): ScriptedReply {
    const table = this.table(args);
    if (table === null) return { text: NO_TABLE, isError: true };
    if (this.rejectViews.has(table.title))
      return { text: "That view cannot be drawn for this table.", isError: true };
    table.view = args.view as Record<string, unknown>;
    return this.ok({ updated: table.id, schemaVersion: "v1", attached: table.attached });
  }

  private remove(args: Record<string, unknown>): ScriptedReply {
    const table = this.table(args);
    if (table === null) return { text: NO_TABLE, isError: true };
    let deleted = 0;
    for (const key of args.keys as string[]) if (table.rows.delete(key)) deleted += 1;
    return this.ok({ deleted, schemaVersion: "v1", attached: table.attached });
  }

  private query(args: Record<string, unknown>): ScriptedReply {
    const table = this.table(args);
    if (table === null) return { text: NO_TABLE, isError: true };
    const query = (args.query ?? {}) as {
      where?: { col: string; op: string; value: unknown };
      limit?: number;
      cursor?: string;
    };
    let rows = [...table.rows];
    const where = query.where;
    if (where !== undefined) rows = rows.filter(([, values]) => values[where.col] === where.value);
    const from = query.cursor === undefined ? 0 : Number(query.cursor);
    const size = Math.min(query.limit ?? 50, this.pageSize);
    const page = rows.slice(from, from + size);
    const more = from + size < rows.length;
    return this.ok({
      untrusted: true,
      source: "dataset",
      tool: "query_dataset",
      columns: ["key", ...table.columns.map((c) => c.id)],
      rows: page.map(([key, values]) => [key, ...table.columns.map((c) => values[c.id] ?? null)]),
      truncated: more,
      cursor: more ? String(from + size) : null,
      schemaVersion: "v1",
    });
  }
}
