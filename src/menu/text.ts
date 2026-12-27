// The words of a menu line: colours, what may stand in a line, and how a figure is written.

// biome-ignore lint/suspicious/noExplicitAny: status.json is another program's text, read field by field with each type checked
export type Loose = any;

// SwiftBar ends a menu line at any of these (the newline characters of Unicode, not only \n), so none may reach it
export const BREAKS = "\u0000-\u001f\u007f\u0085\u2028\u2029";
export const BREAK_ONE = new RegExp(`[${BREAKS}]`);
export const BREAK_ALL = new RegExp(`[${BREAKS}]`, "g");

// the Corlecti pairs "light,dark": primary text, detail text and danger. Every line without an action names one of them, so
// none falls back to the system's disabled grey.
export const TEXT1 = " | color=#211F1B,#FAFAF7";
export const RED = " | color=#C0473D,#E08C82";
export const GREY = " | color=#7A7570,#837E75";
export const TEXT3 = " | color=#5C574F,#A8A29A";

// anything the file says is shown as text: no pipe (SwiftBar's parameter separator), no line break
export function text(value: Loose): string {
  return String(value).replace(BREAK_ALL, " ").replace(/\|/g, "\u00a6");
}

// a map link is offered only when it is one plain https word
export function isLink(value: Loose): boolean {
  return typeof value === "string" && new RegExp(`^https://[^\\s"'\\\\|${BREAKS}]+$`).test(value);
}

// leading hyphens would read as one more level of submenu: shown as minus signs
export function shownName(value: Loose): string {
  return text(value).replace(/^-+/, (dashes) => dashes.replace(/-/g, "\u2212"));
}

export function money(value: Loose, digits: number): string {
  if (typeof value !== "number") return "n/a";
  const parts = value.toFixed(digits).split(".");
  parts[0] = (parts[0] as string).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${parts.join(".")}`;
}

// a figure of the file is printed only when it is a whole non-negative number; anything else (or nothing) is n/a, never 0
export function whole(value: Loose): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function positive(value: Loose): boolean {
  return whole(value) && value > 0;
}

export function count(value: Loose): string {
  return whole(value) ? text(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "n/a";
}

// 999 | 850K | 1.2M | 2.5B (as `compact` of the page)
export function compact(value: number): string {
  if (value >= 999950000) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 999500) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}K`;
  return String(value);
}

/** Whether `key` is a word of `table` itself. */
export function hasWord(table: object, key: Loose): boolean {
  // biome-ignore lint/suspicious/noPrototypeBuiltins: the macOS this runs on may be older than the newer method
  return Object.prototype.hasOwnProperty.call(table, key);
}
