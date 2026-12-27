// The fields of a log record, read without trust: what is not of the expected shape is null.

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A word of Claude Code's own, like the name of an error (`rate_limit`); anything else could hold text of the chat. */
export function codeWord(value: unknown): string | null {
  return typeof value === "string" && /^[a-z_]+$/.test(value) ? value : null;
}

export function integerOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(Math.round(value)) ? Math.round(value) : null;
}

const STORE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// The store's one timestamp shape: ISO-8601 UTC with milliseconds. A date that renders differently (year 10000)
// is refused here, so it cannot reach a session range either.
export function isoTime(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString();
  return STORE_TIMESTAMP.test(iso) ? iso : null;
}
