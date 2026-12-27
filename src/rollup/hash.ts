import { createHash } from "node:crypto";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

/** Compact JSON with object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/**
 * The dirty-check hash of a contract object: sha256 of its canonical JSON without `generated_at`, so a
 * republish that changes nothing but the clock is skipped.
 */
export function contentHash(object: Record<string, unknown>): string {
  const { generated_at: _generatedAt, ...rest } = object;
  return createHash("sha256").update(canonicalJson(rest)).digest("hex");
}
