import type { Cell, ColumnType, Row, Slot } from "../../../contract/dashboard.js";
import { NEEDS } from "./needs.js";

/**
 * A cell as Map answers it, by its column's type: integers and money (whole minor units) arrive as numbers or canonical decimal
 * strings, numbers finite, booleans as booleans, the rest as strings, no value as null. `undefined`: unusable. The same rule as
 * the publisher's `cellOf` (`tests/sinks/web-pins.test.ts` pins them together over one table of inputs).
 */
export function decodeCell(raw: unknown, type: ColumnType): Cell | undefined {
  if (raw === null) return null;
  if (type === "integer" || type === "money") {
    if (typeof raw === "number") return Number.isSafeInteger(raw) ? raw : undefined;
    if (typeof raw === "string" && /^-?\d+$/.test(raw)) {
      const n = Number(raw);
      return Number.isSafeInteger(n) ? n : undefined;
    }
    return undefined;
  }
  if (type === "number") return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  if (type === "boolean") return typeof raw === "boolean" ? raw : undefined;
  return typeof raw === "string" ? raw : undefined;
}

export type DecodedTable = { ok: true; rows: Row[]; skipped: number } | { ok: false; reason: string };

/**
 * The rows of one table from the pages `query_dataset` returned. `columns` are the table's own columns (`list_datasets`). The
 * slot is refused when a required column is missing or has another type, or a page does not start with `key` or names a column
 * the table lacks (the reason names column ids, never a cell). A row with an unreadable required cell is skipped and counted;
 * a date cell that is not `YYYY-MM-DD` is unreadable; an optional column the table lacks reads as null; columns the meter does not know are ignored; the row key is dropped.
 */
export function decodeTable(
  slot: Slot,
  columns: { id: string; type: string }[],
  pages: { columns: string[]; rows: unknown[][] }[],
): DecodedTable {
  const needs = NEEDS[slot];
  const typeOf = new Map(columns.map((c) => [c.id, c.type]));
  for (const need of needs.required) {
    const type = typeOf.get(need.id);
    if (type === undefined) return { ok: false, reason: `required column "${need.id}" is missing` };
    if (type !== need.type) return { ok: false, reason: `required column "${need.id}" has another type` };
  }
  // an optional column of another type is treated as absent
  const optional = needs.optional.filter((n) => typeOf.get(n.id) === n.type);
  const wanted = [
    ...needs.required.map((n) => ({ ...n, required: true })),
    ...optional.map((n) => ({ ...n, required: false })),
  ];
  const absent = needs.optional.filter((n) => typeOf.get(n.id) !== n.type);
  const rows: Row[] = [];
  let skipped = 0;
  for (const page of pages) {
    if (page.columns[0] !== "key") return { ok: false, reason: "a page does not start with the key column" };
    for (const name of page.columns.slice(1)) {
      if (!typeOf.has(name))
        return { ok: false, reason: `a page names the column "${name}", which the table does not have` };
    }
    const at = new Map(page.columns.map((name, i) => [name, i]));
    for (const need of wanted) {
      if (need.required && !at.has(need.id))
        return { ok: false, reason: `a page lacks the required column "${need.id}"` };
    }
    for (const raw of page.rows) {
      if (!Array.isArray(raw)) {
        skipped += 1;
        continue;
      }
      const row: Row = {};
      let usable = true;
      for (const need of wanted) {
        const i = at.get(need.id);
        const decoded = i === undefined ? null : decodeCell(raw[i], need.type);
        // a date is a calendar date: the page puts it in attributes and compares it (anything else is unreadable)
        const cell =
          need.type === "date" && typeof decoded === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(decoded)
            ? undefined
            : decoded;
        if (cell === undefined) {
          if (need.required) {
            usable = false;
            break;
          }
          row[need.id] = null;
        } else row[need.id] = cell;
      }
      if (!usable) {
        skipped += 1;
        continue;
      }
      for (const need of absent) row[need.id] = null;
      rows.push(row);
    }
  }
  return { ok: true, rows, skipped };
}
