import type { Loose } from "./text.js";

// Times in the menu's words: how long ago, how long until, the clock of the meter's zone.

export function ago(iso: Loose, now: Date): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "at an unknown time";
  const minutes = Math.floor((now.getTime() - then) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// a past time as "1 Dec 14:05" in the meter's zone; the age ("3h ago") when the platform cannot say it
export function sinceText(iso: Loose, zone: Loose, now: Date): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: typeof zone === "string" ? zone : undefined,
    })
      .format(new Date(iso))
      .replace(",", "");
  } catch (_rejected) {
    return ago(iso, now);
  }
}

// `14:05` in the zone, `19 Dec 22:10` when that was another day than today
export function clockText(iso: Loose, zone: Loose, now: Date): string {
  const long = sinceText(iso, zone, now);
  const today = sinceText(now.toISOString(), zone, now).replace(/ [^ ]+$/, " ");
  return long.indexOf(today) === 0 ? long.slice(today.length) : long;
}

// a time ahead as "in 40m", "in 5h", "in 3d"; null when it is not ahead
export function resetIn(iso: Loose, now: Date): string | null {
  const minutes = Math.floor((new Date(iso).getTime() - now.getTime()) / 60000);
  if (Number.isNaN(minutes) || minutes < 1) return null;
  if (minutes < 60) return `in ${minutes}m`;
  if (minutes < 48 * 60) return `in ${Math.floor(minutes / 60)}h`;
  return `in ${Math.floor(minutes / 1440)}d`;
}

export function inTime(iso: Loose, now: Date): string | null {
  const then = new Date(iso).getTime();
  const minutes = Math.floor((then - now.getTime()) / 60000);
  if (Number.isNaN(then) || minutes < 1) return null;
  if (minutes < 60) return `in ${minutes}m`;
  return `in ${Math.floor(minutes / 60)}h`;
}

// a time more than ten minutes after now: the clock of whoever wrote it ran ahead (or this one was set back)
const FUTURE_MS = 10 * 60 * 1000;
export function ahead(ms: number, now: Date): boolean {
  return !Number.isNaN(ms) && ms - now.getTime() > FUTURE_MS;
}
