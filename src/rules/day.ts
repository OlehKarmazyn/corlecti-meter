// Calendar days, as the whole program counts them. Like every file of this folder: pure, no clock, no I/O, and it runs outside
// Node too (the page's script and the menu bar's program are joined from the compiled files).

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar day (YYYY-MM-DD) of a UTC timestamp in an IANA time zone (days are local). */
export function localDay(iso: string, tz: string): string {
  let formatter = dayFormatters.get(tz);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayFormatters.set(tz, formatter);
  }
  return formatter.format(new Date(iso));
}

const DAY_MS = 86_400_000;

/** A calendar date moved by whole days; `invalid` for an unreadable date. */
export function addDays(date: string, n: number): string {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const moved = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS);
  return Number.isNaN(moved.getTime()) ? "invalid" : moved.toISOString().slice(0, 10);
}

/** `YYYY-MM` of a `YYYY-MM-DD`. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}
