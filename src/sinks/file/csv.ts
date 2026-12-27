import type { Cell, ColumnSpec, TableRow } from "../../tables/tables.js";

// RFC 4180 text of one table: a header `key,<column ids>`, one record per row, CRLF between records. A field is quoted when
// it holds a comma, a quote, CR or LF (a quote doubled inside). `null` is an empty field. No formula escaping: the file is
// data for a program, and a leading `-` is a number.

function field(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function cellText(cell: Cell): string {
  return cell === null ? "" : String(cell);
}

export function toCsv(columns: readonly ColumnSpec[], rows: readonly TableRow[]): string {
  const lines = [["key", ...columns.map((column) => column.id)].map(field).join(",")];
  for (const row of rows) {
    lines.push(
      [row.key, ...columns.map((column) => cellText(row.values[column.id] ?? null))].map(field).join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
