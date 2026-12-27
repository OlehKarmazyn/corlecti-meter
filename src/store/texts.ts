import type { DatabaseSync } from "node:sqlite";

// The texts of the requests, each kept once (`texts`), and the three rules of what of a log is kept at all. The migration, the
// writers and the parser use these and no copy of them.

/** The ids of the texts this open database has met. Per database: an id means nothing in another one. */
const known = new WeakMap<DatabaseSync, Map<string, number>>();

/** The id of `text`, which is added when it is new. Inside a transaction that is rolled back, call `forgetTexts` afterwards. */
export function textId(db: DatabaseSync, text: string): number {
  let ids = known.get(db);
  if (ids === undefined) {
    ids = new Map();
    known.set(db, ids);
  }
  let id = ids.get(text);
  if (id === undefined) {
    db.prepare("INSERT OR IGNORE INTO texts (text) VALUES (?)").run(text);
    id = Number(db.prepare("SELECT id FROM texts WHERE text = ?").get(text)?.id);
    ids.set(text, id);
  }
  return id;
}

/** A rollback takes back the texts it added, and their ids would be given out again: what is remembered of them goes. */
export function forgetTexts(db: DatabaseSync): void {
  known.delete(db);
}

/** A text over its limit is not kept at all: a cut one would be another folder, another branch. */
export function limited(value: string | null, max: number): string | null {
  return value === null || value.length > max ? null : value;
}

/** The longest kept of each text of a request; a text that is not named here is an id, and those are not limited. */
export const TEXT_LIMITS = {
  cwd: 4096,
  projectRoot: 4096,
  srcFile: 4096,
  gitBranch: 255,
  serviceTier: 200,
  speed: 200,
  ccVersion: 200,
  attributionAgent: 200,
  attributionSkill: 200,
  attributionMcp: 200,
  effort: 200,
  entrypoint: 200,
} as const;

const REMOTE_MAX = 500;
const KEPT_REMOTE = /^([a-z][a-z0-9+.-]*:\/\/)?[A-Za-z0-9.-]+(:\d+)?[/:][A-Za-z0-9._~%+/-]+$/;
const HOST = /^[A-Za-z0-9.-]+(:\d+)?$/;

/**
 * A remote of git as it may be kept: `scheme://host/path` or `host:path`, without user, password, query or fragment. Anything
 * else is NULL, a local path too: nobody reads the remotes, so a NULL costs nothing and a password costs much. A secret that is
 * a plain part of the path cannot be told.
 */
export function cleanRemote(value: string | null): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character is one of the things refused
  if (value === null || value.length > REMOTE_MAX || /[\s\u0000-\u001f\u007f]|::/.test(value)) return null;
  const url = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(value);
  let kept: string;
  if (url !== null) {
    const [, scheme = "", rest = ""] = url;
    const slash = rest.indexOf("/");
    if (scheme.toLowerCase() === "file" || slash <= 0) return null;
    const authority = rest.slice(0, slash);
    const path = rest.slice(slash);
    // an `@` in the path: a password with a slash, which ended the authority too early
    if (/[?#]/.test(authority) || path.includes("@")) return null;
    const host = authority.slice(authority.lastIndexOf("@") + 1);
    if (!HOST.test(host)) return null;
    kept = `${scheme}://${host}${path}`;
  } else {
    const slash = value.indexOf("/");
    if (slash >= 0 && value.slice(slash).includes("@")) return null;
    const at = value.lastIndexOf("@");
    const colon = value.indexOf(":", at + 1);
    // without a colon before the first slash it is a path on this disk
    if (colon < 0 || (slash >= 0 && slash < colon)) return null;
    const host = value.slice(at + 1, colon);
    if (/[?#]/.test(value.slice(0, colon)) || !HOST.test(host)) return null;
    kept = value.slice(at + 1);
  }
  kept = kept.replace(/[?#].*$/, "");
  return KEPT_REMOTE.test(kept) ? kept : null;
}

const REST_MAX = 1000;

/** The counts that have columns of their own. */
const OUTER_COUNTS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "thinking_tokens",
] as const;
const NESTED_COUNTS = {
  cache_creation: ["ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"],
  output_tokens_details: ["thinking_tokens"],
} as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `usage` without its counts; a nested object that held nothing else goes with them. */
function withoutCounts(usage: Json): Json {
  const rest: Json = { ...usage };
  for (const key of OUTER_COUNTS) delete rest[key];
  for (const [key, counts] of Object.entries(NESTED_COUNTS)) {
    const nested = rest[key];
    if (!isObject(nested)) continue;
    const left: Json = { ...nested };
    for (const count of counts) delete left[count];
    if (Object.keys(left).length === 0) delete rest[key];
    else rest[key] = left;
  }
  return rest;
}

/** Whether every count of `inner` is the one the outer object has. */
function sameCounts(inner: Json, outer: Json): boolean {
  if (OUTER_COUNTS.some((key) => inner[key] !== undefined && inner[key] !== outer[key])) return false;
  return Object.entries(NESTED_COUNTS).every(([key, counts]) => {
    const mine = inner[key];
    const theirs = outer[key];
    if (!isObject(mine)) return true;
    return counts.every(
      (count) => mine[count] === undefined || (isObject(theirs) && mine[count] === theirs[count]),
    );
  });
}

/**
 * What a usage object says beyond the counts, the tier and the speed, as one text; NULL when that is nothing, or too long to be
 * worth keeping. It is where a field that nobody reads yet stays: web searches, the place of the server, credits.
 */
export function usageRest(usage: unknown): string | null {
  if (!isObject(usage)) return null;
  const rest = withoutCounts(usage);
  delete rest.service_tier;
  delete rest.speed;
  const [only, ...more] = Array.isArray(rest.iterations) ? rest.iterations : [];
  // one sampling call says the outer counts again
  if (more.length === 0 && isObject(only) && sameCounts(only, usage)) {
    const left = withoutCounts(only);
    if (Object.keys(left).length === 0) delete rest.iterations;
    else rest.iterations = [left];
  }
  if (Object.keys(rest).length === 0) return null;
  const text = JSON.stringify(rest);
  return text.length > REST_MAX ? null : text;
}
