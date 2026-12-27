import type {
  Cell,
  DashboardData,
  DashboardWindow,
  DashboardWindowStep,
  Row,
} from "../../../contract/dashboard.js";
import { model } from "./model.js";
import { NO_VIEWS, type PageViews, pageViews } from "./views.js";

// The local page carries the rows its later views are made from, packed by column: a day, a project or a year is drawn from
// them when it is opened, offline. The artifact has the rows of the board instead.

/** The id of the element that holds the packed rows. */
export const PACKED_ID = "meter-data";

/** A column: one value for every row, texts by their place in a list, or a value per row. */
type PackedColumn = { all: Cell } | { list: string[]; at: number[] } | Cell[];

interface PackedRows {
  n: number;
  columns: Record<string, PackedColumn>;
}

type PackedSlot = "usage" | "activity" | "prompts" | "hours";
const PACKED_SLOTS: readonly PackedSlot[] = ["usage", "activity", "prompts", "hours"];
/** Columns no view shows. */
const UNSHOWN: readonly string[] = ["cost_logged_usd", "cost_basis"];

/** A 5-hour window with its steps by column: they are most of its text. */
type PackedWindow = Omit<DashboardWindow, "steps"> & { steps: PackedRows };

type PackedData = Omit<DashboardData, PackedSlot | "windows"> & {
  packed: Partial<Record<PackedSlot, PackedRows>>;
  windows?: PackedWindow[];
};

export function packRows(rows: readonly Row[]): PackedRows {
  const ids = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((id) => !UNSHOWN.includes(id));
  const columns: Record<string, PackedColumn> = {};
  for (const id of ids) {
    const cells = rows.map((r) => r[id] ?? null);
    const first = cells[0] ?? null;
    if (cells.every((c) => c === first)) columns[id] = { all: first };
    else if (cells.every((c) => typeof c === "string")) {
      const list = [...new Set(cells as string[])];
      const place = new Map(list.map((text, i) => [text, i]));
      columns[id] = { list, at: cells.map((c) => place.get(c as string) ?? 0) };
    } else columns[id] = cells;
  }
  return { n: rows.length, columns };
}

export function unpackRows({ n, columns }: PackedRows): Row[] {
  const read = Object.entries(columns).map(([id, c]): [string, (i: number) => Cell] => [
    id,
    Array.isArray(c) ? (i) => c[i] ?? null : "all" in c ? () => c.all : (i) => c.list[c.at[i] ?? -1] ?? null,
  ]);
  return Array.from({ length: n }, (_, i) => Object.fromEntries(read.map(([id, cell]) => [id, cell(i)])));
}

/**
 * The rows of the later views as JSON text for a data element: `<` never appears in it, so nothing in a name can end the
 * element. Left out is what no later view shows: the plan limits, the settings, the boards, and the folder of a project that has one.
 */
export function packData(data: DashboardData): string {
  const packed: PackedData["packed"] = {};
  for (const slot of PACKED_SLOTS) {
    const rows = data[slot];
    if (rows !== undefined) packed[slot] = packRows(rows);
  }
  const { schema, tz, today, asOf, skipped, refused, limitWeek } = data;
  const folders = data.folders?.filter((p) => p.folders.length > 1);
  const windows = data.windows?.map((w) => ({ ...w, steps: packRows(w.steps.map((step) => ({ ...step }))) }));
  const all: PackedData = {
    schema,
    tz,
    today,
    asOf,
    skipped,
    refused,
    packed,
    ...(limitWeek === undefined ? {} : { limitWeek }),
    ...(folders === undefined ? {} : { folders }),
    ...(windows === undefined ? {} : { windows }),
  };
  return JSON.stringify(all).replaceAll("<", "\\u003c");
}

export function unpackData(text: string): DashboardData {
  const { packed, windows, ...rest } = JSON.parse(text) as PackedData;
  const slots = Object.entries(packed).map(([slot, rows]) => [slot, unpackRows(rows)]);
  return {
    ...rest,
    usage: [],
    ...Object.fromEntries(slots),
    ...(windows === undefined
      ? {}
      : {
          windows: windows.map((w) => ({
            ...w,
            steps: unpackRows(w.steps) as unknown as DashboardWindowStep[],
          })),
        }),
  };
}

/** The later views of a local page: its rows are read once, when the first of them is asked for. */
export function storedViews(doc: Document): () => PageViews {
  let views: PageViews | null = null;
  return () => {
    const text = doc.getElementById(PACKED_ID)?.textContent;
    views ??= text ? pageViews(model(unpackData(text))) : NO_VIEWS;
    return views;
  };
}
