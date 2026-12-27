/**
 * The stored model id: a trailing `[...]` context suffix (`[1m]`) and a trailing `-YYYYMMDD` snapshot date are
 * dropped so one model has one row key. An unknown shape passes through unchanged: pricing, not ingest, decides
 * that a model is unpriced.
 */
export function normaliseModel(id: string): string {
  return id.replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "");
}
