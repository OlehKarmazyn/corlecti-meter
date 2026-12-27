import { compact, count, dollars } from "./format.js";

// The page's figures. One list feeds the tooltip of a bar, the tables, the details of a period, the switch of the chart and
// the View menu, in this order: a new figure is one entry here.

/** What a period, a day, a month or a table row can say; null: it does not carry the figure (`n/a`, never 0). */
export interface Figures {
  cost: number | null;
  prompts: number | null;
  requests: number | null;
  sessions: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export interface Figure {
  /** in class names, in localStorage and in the URL: never renamed */
  id: string;
  label: string;
  unit: "money" | "count" | "tokens";
  /** its column in the tables: always there, on or off until the viewer chooses, or none (a project has no such figure) */
  table: "always" | "on" | "off" | "none";
  of(f: Figures): number | null;
}

export const FIGURES: readonly Figure[] = [
  { id: "cost", label: "Cost", unit: "money", table: "always", of: (f) => f.cost },
  { id: "prompts", label: "Prompts", unit: "count", table: "on", of: (f) => f.prompts },
  { id: "requests", label: "Requests", unit: "count", table: "on", of: (f) => f.requests },
  { id: "sessions", label: "Sessions", unit: "count", table: "none", of: (f) => f.sessions },
  { id: "input", label: "Input", unit: "tokens", table: "off", of: (f) => f.input },
  { id: "output", label: "Output", unit: "tokens", table: "off", of: (f) => f.output },
  { id: "cache-read", label: "Cache read", unit: "tokens", table: "off", of: (f) => f.cacheRead },
  { id: "cache-write", label: "Cache write", unit: "tokens", table: "off", of: (f) => f.cacheWrite },
];

/** The figures with a column in the tables. */
export const TABLE_FIGURES: readonly Figure[] = FIGURES.filter((f) => f.table !== "none");

/** The columns of the tables a viewer can switch, with their state until they do. The share is no figure of a period. */
export const TABLE_COLUMNS: readonly { id: string; label: string; on: boolean }[] = [
  { id: "share", label: "Share", on: true },
  ...TABLE_FIGURES.filter((f) => f.table !== "always").map((f) => ({
    id: f.id,
    label: f.label,
    on: f.table === "on",
  })),
];

/** The rows of the day tooltip a viewer can switch (all on until they do); the cost is always there. */
export const TIP_FIGURES: readonly Figure[] = FIGURES.filter((f) => f.id !== "cost");

/**
 * A figure as text; `n/a` when it is not known. The logs hold only part of the output, so it is a lower bound (≥), but for
 * the 0 of no use at all (a cost without a request had an output that the logs lack).
 */
export function figureText(figure: Figure, f: Figures): string {
  const value = figure.of(f);
  if (figure.unit === "money") return dollars(value);
  if (value === null) return "n/a";
  const text = figure.unit === "tokens" ? compact(value) : count(value);
  return figure.id === "output" && !(value === 0 && f.requests === 0 && f.cost === 0) ? `≥ ${text}` : text;
}
