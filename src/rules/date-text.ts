// A day and a time in words, as the rules, the page and the terminal write them.

export function localTime(iso: string, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(iso));
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

// plain lists, not a formatter: the project pages write a date per project and day
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** `Oct`: the short month name, like `avg` is a short average. */
export function monthShort(date: string): string {
  return MONTH_NAMES[Number(date.slice(5, 7)) - 1] ?? "";
}

/** `Fri`: a calendar date has no zone, so the weekday is read in UTC. */
export function weekdayName(date: string): string {
  return WEEKDAY_NAMES[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? "";
}

/** `5 Nov`, with the year when it is not the year of `beside`. */
export function dayShort(date: string, beside: string): string {
  const text = `${Number(date.slice(8, 10))} ${monthShort(date)}`;
  return date.slice(0, 4) === beside.slice(0, 4) ? text : `${text} ${date.slice(0, 4)}`;
}

/** `Fri 9 Oct`, the one form of a day in the page's text: with the year only when it is not the year of `today`. */
export function dayText(date: string, today: string): string {
  return `${weekdayName(date)} ${dayShort(date, today)}`;
}

/** `Thu 24 Dec, 20:00` of an instant in the page's zone, to the nearest minute (a reset is logged as 19:59:59.6). */
export function whenText(iso: string, tz: string, today: string): string {
  const at = localTime(new Date(Math.round(Date.parse(iso) / 60_000) * 60_000).toISOString(), tz);
  return `${dayText(at.slice(0, 10), today)}, ${at.slice(11)}`;
}
