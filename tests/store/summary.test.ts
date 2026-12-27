import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCostSnapshot, windowRows } from "../../src/rollup/read.js";
import { localHour, zonedDayStartUtc } from "../../src/rollup/time.js";
import { addDays, localDay } from "../../src/rules/day.js";
import { openStore, type RequestInput, type Store, upsertRequests } from "../../src/store/index.js";
import {
  readModelsSince,
  readSessionIdsBetween,
  readSessionModelTokens,
  readSessionRows,
} from "../../src/store/pricing.js";
import { readProjectRoots } from "../../src/store/projects.js";
import { readCwdRows, readProjectCwds, readRequestQuarters } from "../../src/store/rollup.js";
import { findSessions } from "../../src/store/session.js";
import { compareSummary, readHosts, readUse, StoreTooOldError } from "../../src/store/summary.js";
import { toFormat10 } from "./old-store.js";
import { FIRST_AT, fillRandomStore, LAST_AT, type Rng, rngOf } from "./random-store.js";
import * as reference from "./reference-reads.js";

// Every figure read from the summary is the one the requests themselves give: the readers of the program before the summary
// (`reference-reads.ts`) and the ones of now are run on stores made from a seed, in zones whose offsets are whole, half and
// quarter hours, with windows that begin and end at any minute.

const FULL = process.env.METER_FULL_RANDOM === "1";
const SEEDS = FULL ? 200 : 30;
const ZONES = [
  "Europe/Warsaw",
  "Asia/Kathmandu",
  "Australia/Lord_Howe",
  "America/St_Johns",
  "Pacific/Kiritimati",
];

const newStore = (): Store => openStore(join(mkdtempSync(join(tmpdir(), "meter-summary-")), "m.db"));

/** Checks the summary after every transaction the store commits. */
function checkEveryCommit(store: Store): () => { commits: number; wrong: number } {
  const exec = store.db.exec.bind(store.db);
  let commits = 0;
  let wrong = 0;
  store.db.exec = (sql: string) => {
    exec(sql);
    if (sql !== "COMMIT") return;
    commits++;
    if (compareSummary(store.db) !== 0) wrong++;
  };
  return () => ({ commits, wrong });
}

const minuteIn = (rng: Rng): string =>
  new Date(Math.floor((FIRST_AT + rng() * (LAST_AT - FIRST_AT)) / 60_000) * 60_000).toISOString();

const sorted = <T>(rows: T[]): T[] =>
  [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

/** Requests per local day and hour, which is all the times of the requests are used for. */
function byHour(rows: { minute: string; requests: number }[], zone: string): [string, number][] {
  const sums = new Map<string, number>();
  for (const { minute, requests } of rows) {
    const at = `${minute}:00.000Z`;
    const key = `${localDay(at, zone)} ${localHour(at, zone)}`;
    sums.set(key, (sums.get(key) ?? 0) + requests);
  }
  return [...sums].sort();
}

function sameReads(store: Store, rng: Rng, label: string): void {
  const windows = Array.from({ length: 4 }, () => {
    const [from, to] = [minuteIn(rng), minuteIn(rng)].sort() as [string, string];
    return { from, to };
  });
  // one window of a few minutes, and one that ends on a quarter hour
  const short = minuteIn(rng);
  windows.push({ from: short, to: new Date(Date.parse(short) + rng.int(0, 20) * 60_000).toISOString() });
  windows.push({ from: "2026-10-01T10:15:00.000Z", to: "2026-10-20T00:00:00.000Z" });

  assert.deepEqual(
    sorted(readSessionModelTokens(store)),
    sorted(reference.readSessionModelTokens(store)),
    label,
  );
  assert.deepEqual(readProjectRoots(store), reference.readProjectRoots(store), label);
  assert.deepEqual(sorted(readProjectCwds(store)), sorted(reference.readProjectCwds(store)), label);
  const ids = reference.readSessionIdsBetween(store, "2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z");
  for (const { from, to } of windows) {
    assert.deepEqual(
      readSessionIdsBetween(store, from, to),
      reference.readSessionIdsBetween(store, from, to),
      `${label} ${from} ${to}`,
    );
  }
  const some = ids.filter(() => rng.chance(0.4));
  for (const beginning of [ids[0] ?? "s", "s", "fork", "next", "nothing"]) {
    const found = store.db
      .prepare(
        `SELECT session_id FROM sessions WHERE substr(session_id, 1, length(?)) = ?
         UNION SELECT session_id FROM requests WHERE substr(session_id, 1, length(?)) = ? ORDER BY session_id`,
      )
      .all(beginning, beginning, beginning, beginning)
      .map((row) => String(row.session_id));
    assert.deepEqual(findSessions(store, beginning), found.includes(beginning) ? [beginning] : found, label);
  }
  assert.deepEqual(
    readHosts(store.db),
    store.db
      .prepare("SELECT DISTINCT host_id FROM requests ORDER BY host_id")
      .all()
      .map((row) => String(row.host_id)),
    label,
  );
  // the models are read from the quarter hour of the time asked for, and that is the one difference
  const quarter = "2026-10-20T00:00:00.000Z";
  assert.deepEqual(
    readModelsSince(store, "2026-10-20T00:14:00.000Z"),
    store.db
      .prepare("SELECT DISTINCT model FROM requests WHERE ts_utc >= ? ORDER BY model")
      .all(quarter)
      .map((row) => String(row.model)),
    label,
  );

  for (const zone of ZONES) {
    const where = `${label} ${zone}`;
    const dayOf = (at: string): string => localDay(at, zone);
    assert.deepEqual(readSessionRows(store, dayOf), reference.readSessionRows(store, dayOf), where);
    assert.deepEqual(
      readSessionRows(store, dayOf, some),
      reference.readSessionRows(store, dayOf, some),
      where,
    );
    assert.deepEqual(readCwdRows(store, dayOf), reference.readCwdRows(store, dayOf), where);
    const day = dayOf(minuteIn(rng));
    const range = { from: zonedDayStartUtc(day, zone), to: zonedDayStartUtc(addDays(day, 3), zone) };
    assert.deepEqual(readCwdRows(store, dayOf, range), reference.readCwdRows(store, dayOf, range), where);
    assert.deepEqual(
      byHour(readRequestQuarters(store), zone),
      byHour(reference.readRequestMinutes(store), zone),
      where,
    );
    const snapshot = readCostSnapshot(store, zone, { assumeEmbeddedPrices: true });
    for (const window of windows) {
      const told = `${where} ${window.from} ${window.to}`;
      assert.deepEqual(
        windowRows(store, snapshot, window),
        reference.windowRows(store, { ...snapshot, dayCalibrations: new Map() }, window),
        told,
      );
      // the requests per hour of a window that begins and ends at any minute
      const inside = reference
        .readRequestMinutes(store)
        .filter((m) => m.minute >= window.from.slice(0, 16) && m.minute < window.to.slice(0, 16));
      assert.deepEqual(byHour(readRequestQuarters(store, window), zone), byHour(inside, zone), told);
    }
  }
}

test(`the reads from the summary are the reads of the requests, on ${SEEDS} stores in ${ZONES.length} zones`, () => {
  const first = Number(process.env.METER_SEED ?? 1);
  let commits = 0;
  for (let seed = first; seed < first + SEEDS; seed++) {
    const store = newStore();
    const checked = checkEveryCommit(store);
    fillRandomStore(store, seed);
    const { commits: made, wrong } = checked();
    assert.equal(wrong, 0, `seed ${seed}: the summary was wrong after ${wrong} of ${made} commits`);
    commits += made;
    sameReads(store, rngOf(seed * 7919), `seed ${seed}`);
    store.close();
  }
  process.stdout.write(
    `# seeds ${first}..${first + SEEDS - 1}, the summary checked after ${commits} commits\n`,
  );
});

const request: RequestInput = {
  tsUtc: "2026-10-01T10:15:00.000Z",
  tool: "claude_code",
  sessionId: "s1",
  model: "claude-opus-5-5",
  messageId: "m1",
  requestKey: "r1",
  input: 5,
  output: 7,
};

const quarters = (store: Store): unknown[] =>
  store.db
    .prepare("SELECT quarter, requests, input, output FROM usage_quarters ORDER BY quarter")
    .all()
    .map((row) => ({ ...row }));

test("a request whose later copy has an earlier time leaves its quarter hour for the one before", () => {
  const store = newStore();
  upsertRequests(store, [request]);
  assert.deepEqual(quarters(store), [{ quarter: "2026-10-01T10:15", requests: 1, input: 5, output: 7 }]);
  upsertRequests(store, [{ ...request, tsUtc: "2026-10-01T10:14:59.999Z", output: 9 }]);
  assert.deepEqual(quarters(store), [{ quarter: "2026-10-01T10:00", requests: 1, input: 5, output: 9 }]);
  store.close();
});

test("no folder and no project are a key of their own, in a whole quarter and in a cut one", () => {
  const store = newStore();
  upsertRequests(store, [request, { ...request, messageId: "m2", cwd: "/w", projectRoot: "/w" }]);
  const keys = ["project", "cwd", "model"] as const;
  const whole = sorted(readUse(store, { keys }));
  assert.deepEqual(
    whole.map((row) => [row.project_root, row.cwd, row.model, row.requests]),
    [
      ["/w", "/w", "claude-opus-5-5", 1],
      [null, null, "claude-opus-5-5", 1],
    ],
  );
  assert.deepEqual(sorted(readUse(store, { keys, cut: ["2026-10-01T10:20:00.000Z"] })), whole);
  store.close();
});

test("a window takes from a quarter hour that its edge lies inside of only the requests inside the window", () => {
  const store = newStore();
  upsertRequests(store, [
    { ...request, messageId: "a", tsUtc: "2026-10-01T10:14:59.999Z" },
    { ...request, messageId: "b", tsUtc: "2026-10-01T10:15:00.000Z" },
    { ...request, messageId: "c", tsUtc: "2026-10-01T10:20:00.000Z" },
  ]);
  const count = (from: string, to: string): number =>
    readUse(store, { keys: ["session"], from, to }).reduce((sum, row) => sum + row.requests, 0);
  assert.equal(count("2026-10-01T10:15:00.000Z", "2026-10-01T10:30:00.000Z"), 2);
  assert.equal(count("2026-10-01T10:16:00.000Z", "2026-10-01T10:30:00.000Z"), 1);
  assert.equal(count("2026-10-01T10:00:00.000Z", "2026-10-01T10:15:00.000Z"), 1);
  assert.equal(count("2026-10-01T10:00:00.000Z", "2026-10-01T10:16:00.000Z"), 2);
  assert.equal(count("2026-10-01T10:15:00.000Z", "2026-10-01T10:15:00.000Z"), 0);
  store.close();
});

test("the comparison finds a row that is missing, one that differs, one that is there twice and one too many", () => {
  const store = newStore();
  upsertRequests(store, [request, { ...request, messageId: "m2", tsUtc: "2026-10-02T00:00:00.000Z" }]);
  assert.equal(compareSummary(store.db), 0);
  const spoilt = (statement: string): number => {
    store.db.exec("BEGIN");
    store.db.exec(statement);
    const found = compareSummary(store.db);
    store.db.exec("ROLLBACK");
    return found;
  };
  assert.equal(spoilt("DELETE FROM usage_quarters WHERE quarter = '2026-10-01T10:15'"), 1);
  assert.equal(spoilt("UPDATE usage_quarters SET cache_w1h = 1 WHERE quarter = '2026-10-01T10:15'"), 1);
  assert.equal(spoilt("INSERT INTO usage_quarters SELECT * FROM usage_quarters LIMIT 1"), 1);
  assert.equal(
    spoilt("UPDATE usage_quarters SET quarter = '2026-10-03T00:00' WHERE quarter < '2026-10-02'"),
    2,
  );
  store.close();
});

test("a store of an older format gives no figure: the reads of the summary refuse it in words", () => {
  const store = newStore();
  upsertRequests(store, [request]);
  toFormat10(store.db);
  assert.throws(
    () => readUse(store, { keys: ["session"] }),
    (error: Error) =>
      error instanceof StoreTooOldError &&
      error.message ===
        "the history has the format of an older version of Meter. Run `meter sync` once: it makes a copy of it first, then brings it up to date",
  );
  assert.throws(() => findSessions(store, "s"), StoreTooOldError);
  assert.throws(() => readProjectRoots(store), StoreTooOldError);
  assert.deepEqual(readHosts(store.db), [store.hostId]);
  assert.deepEqual(readModelsSince(store, "2026-10-01T00:00:00.000Z"), ["claude-opus-5-5"]);
  store.close();
});
