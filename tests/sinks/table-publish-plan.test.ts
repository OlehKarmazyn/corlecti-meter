import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerEntry } from "../../src/store/table-ledger.js";
import { countsOf, hashValues, planSlot, type TablePlan } from "../../src/tables/table-plan.js";
import type { Cell, TableRow } from "../../src/tables/tables.js";

const ALLOW = "meter publish --allow-shrink";

function usage(date: string, project: string, requests: number, over: Record<string, Cell> = {}): TableRow {
  return {
    key: `${date}|testhost|claude_code|${project}|opus`,
    values: {
      date,
      host: "testhost",
      tool: "claude_code",
      project,
      model: "opus",
      requests,
      input: requests * 10,
      output: requests * 20,
      cache_read: 0,
      cache_write: 0,
      unpriced_tokens: 0,
      cost_usd: requests * 100,
      cost_logged_usd: null,
      cost_basis: "logged",
      ...over,
    },
  };
}

const entry = (row: TableRow): LedgerEntry => ({
  day: String(row.values.date),
  hash: hashValues(row.values),
  counts: countsOf("usage", row.values),
});

const ledgerOf = (...rows: TableRow[]): Map<string, LedgerEntry> =>
  new Map(rows.map((r) => [r.key, entry(r)]));

const DAYS = new Set(["2026-10-01", "2026-10-02", "2026-10-03"]);

function plan(
  produced: TableRow[],
  ledger: Map<string, LedgerEntry>,
  over: { covered?: Set<string>; allowShrink?: boolean } = {},
): TablePlan {
  return planSlot({
    slot: "usage",
    produced,
    ledger,
    covered: over.covered ?? DAYS,
    allowShrink: over.allowShrink ?? false,
  });
}

/** What the ledger holds after a plan was sent and answered. */
function applied(ledger: Map<string, LedgerEntry>, p: TablePlan): Map<string, LedgerEntry> {
  const next = new Map(ledger);
  for (const r of [...p.add, ...p.change])
    next.set(r.row.key, { day: r.day, hash: r.hash, counts: r.counts });
  for (const key of p.remove) next.delete(key);
  return next;
}

test("a row that is not in the ledger is added", () => {
  const a = usage("2026-10-01", "alpha", 5);
  const p = plan([a], new Map());
  assert.deepEqual(
    p.add.map((r) => r.row.key),
    [a.key],
  );
  assert.deepEqual([p.change, p.unchanged, p.remove, p.refused], [[], [], [], []]);
});

test("a row whose hash equals the ledger's is unchanged and not sent", () => {
  const a = usage("2026-10-01", "alpha", 5);
  const p = plan([a], ledgerOf(a));
  assert.deepEqual(p.unchanged, [a.key]);
  assert.deepEqual([p.add, p.change, p.remove], [[], [], []]);
});

test("a row with different values and higher counts is changed", () => {
  const before = usage("2026-10-01", "alpha", 5);
  const after = usage("2026-10-01", "alpha", 8);
  const p = plan([after], ledgerOf(before));
  assert.deepEqual(
    p.change.map((r) => r.row.key),
    [after.key],
  );
  assert.deepEqual(p.change[0]?.counts.requests, 8);
});

test("a change that moves only the cost cell is sent (cost is not a floored count)", () => {
  const before = usage("2026-10-01", "alpha", 5, { cost_usd: 500 });
  const after = usage("2026-10-01", "alpha", 5, { cost_usd: 450 });
  const p = plan([after], ledgerOf(before));
  assert.deepEqual(
    p.change.map((r) => r.row.key),
    [after.key],
  );
  assert.deepEqual(p.refused, []);
});

test("floor: a changed row with fewer requests is refused, not sent, and the line names the flag", () => {
  const before = usage("2026-10-01", "alpha", 8);
  const after = usage("2026-10-01", "alpha", 5);
  const p = plan([after], ledgerOf(before));
  assert.deepEqual(p.change, []);
  assert.equal(p.refused.length, 1);
  assert.equal(p.refused[0]?.date, "2026-10-01");
  assert.match(p.refused[0]?.reason ?? "", /requests/);
  assert.ok(p.refused[0]?.reason.includes(ALLOW));
});

test("floor: any single token count below the ledger's refuses the row", () => {
  const before = usage("2026-10-01", "alpha", 5, { cache_read: 900 });
  const after = usage("2026-10-01", "alpha", 5, { cache_read: 100 });
  const p = plan([after], ledgerOf(before));
  assert.deepEqual(p.change, []);
  assert.match(p.refused[0]?.reason ?? "", /cache_read/);
});

test("floor: --allow-shrink lifts it", () => {
  const before = usage("2026-10-01", "alpha", 8);
  const after = usage("2026-10-01", "alpha", 5);
  const p = plan([after], ledgerOf(before), { allowShrink: true });
  assert.deepEqual(
    p.change.map((r) => r.row.key),
    [after.key],
  );
  assert.deepEqual(p.refused, []);
});

test("floor: a null count against a ledger number is a lowering", () => {
  const before = {
    key: "2026-10-01|testhost",
    values: { date: "2026-10-01", host: "testhost", prompts: 3, requests: 9 },
  };
  const after = { key: before.key, values: { ...before.values, requests: null } };
  const p = planSlot({
    slot: "activity",
    produced: [after],
    ledger: new Map([
      [
        before.key,
        { day: "2026-10-01", hash: hashValues(before.values), counts: countsOf("activity", before.values) },
      ],
    ]),
    covered: DAYS,
    allowShrink: false,
  });
  assert.deepEqual(p.change, []);
  assert.equal(p.refused.length, 1);
});

test("a stale key on a covered date is removed when the date's counts are conserved (alias change)", () => {
  const old = usage("2026-10-01", "alpha", 5);
  const renamed = usage("2026-10-01", "renamed", 5);
  const p = plan([renamed], ledgerOf(old));
  assert.deepEqual(
    p.add.map((r) => r.row.key),
    [renamed.key],
  );
  assert.deepEqual(p.remove, [old.key]);
  assert.deepEqual(p.refused, []);
});

test("an alias change deletes the old keys once: the next plan has nothing left to do", () => {
  const old = usage("2026-10-01", "alpha", 5);
  const renamed = usage("2026-10-01", "renamed", 5);
  const first = plan([renamed], ledgerOf(old));
  const second = plan([renamed], applied(ledgerOf(old), first));
  assert.deepEqual(
    [second.add, second.change, second.remove, second.refused, second.deferred],
    [[], [], [], [], []],
  );
  assert.deepEqual(second.unchanged, [renamed.key]);
});

test("a project list that folds two projects into other keeps the day's sum and removes both old keys", () => {
  const a = usage("2026-10-01", "alpha", 3);
  const b = usage("2026-10-01", "beta", 2);
  const other = usage("2026-10-01", "other", 5);
  const p = plan([other], ledgerOf(a, b));
  assert.deepEqual([...p.remove].sort(), [a.key, b.key].sort());
  assert.deepEqual(
    p.add.map((r) => r.row.key),
    [other.key],
  );
});

test("a stale key on a date the store does not cover is kept", () => {
  const old = usage("2026-09-01", "alpha", 5);
  const today = usage("2026-10-01", "alpha", 1);
  const p = plan([today], ledgerOf(old), { covered: new Set(["2026-10-01"]) });
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.refused, []);
});

test("conservation: a date whose produced sum of one field is below the ledger's keeps its stale keys and sends nothing", () => {
  const a = usage("2026-10-01", "alpha", 5, { output: 500 });
  const b = usage("2026-10-01", "beta", 5, { output: 500 });
  // the new rows hold the same requests but 100 fewer output tokens in total
  const merged = usage("2026-10-01", "other", 10, { input: 100, output: 900 });
  const p = plan([merged], ledgerOf(a, b));
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.add, [], "nothing is added on a refused date: the old rows stay and would double");
  assert.equal(p.refused.length, 1);
  assert.match(p.refused[0]?.reason ?? "", /output/);
  assert.ok(p.refused[0]?.reason.includes(ALLOW));
});

test("conservation compares every count field, not only requests", () => {
  const a = usage("2026-10-01", "alpha", 5, { cache_write: 70 });
  const renamed = usage("2026-10-01", "renamed", 5, { cache_write: 10 });
  const p = plan([renamed], ledgerOf(a));
  assert.deepEqual(p.remove, []);
  assert.match(p.refused[0]?.reason ?? "", /cache_write/);
});

test("zone change without the flag: refused, nothing deleted, the line names --allow-shrink", () => {
  // 3 requests that were on the 1st are now on the 2nd
  const was1 = usage("2026-10-01", "alpha", 3);
  const was2 = usage("2026-10-02", "alpha", 4);
  const now2 = usage("2026-10-02", "alpha", 7);
  const p = plan([now2], ledgerOf(was1, was2));
  assert.deepEqual(p.remove, []);
  assert.equal(p.refused.length, 1);
  assert.equal(p.refused[0]?.date, "2026-10-01");
  assert.ok(p.refused[0]?.reason.includes(ALLOW));
});

test("zone change with the flag: re-keyed, the old key is deleted once, no doubled row", () => {
  const was1 = usage("2026-10-01", "alpha", 3);
  const was2 = usage("2026-10-02", "alpha", 4);
  const now2 = usage("2026-10-02", "alpha", 7);
  const first = plan([now2], ledgerOf(was1, was2), { allowShrink: true });
  assert.deepEqual(first.remove, [was1.key]);
  assert.deepEqual(
    first.change.map((r) => r.row.key),
    [now2.key],
  );
  const after = applied(ledgerOf(was1, was2), first);
  assert.deepEqual([...after.keys()], [now2.key]);
  const second = plan([now2], after, { allowShrink: true });
  assert.deepEqual(
    [second.add, second.change, second.remove, second.refused, second.deferred],
    [[], [], [], [], []],
  );
});

test("a rebuilding run deletes nothing and defers a date that holds a stale key, sending nothing for it", () => {
  const old = usage("2026-10-01", "alpha", 5);
  const renamed = usage("2026-10-01", "renamed", 5);
  const elsewhere = usage("2026-10-02", "alpha", 1);
  const p = planSlot({
    slot: "usage",
    produced: [renamed, elsewhere],
    ledger: ledgerOf(old),
    covered: DAYS,
    allowShrink: false,
    rebuilding: true,
  });
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.deferred, ["2026-10-01"]);
  assert.deepEqual(
    p.add.map((r) => r.row.key),
    [elsewhere.key],
    "a date without a stale key is planned as usual",
  );
});

test("the hash is the sha256 of the canonical JSON of the values, whatever their key order", () => {
  assert.equal(hashValues({ b: 1, a: "x" }), hashValues({ a: "x", b: 1 }));
  assert.notEqual(hashValues({ a: 1 }), hashValues({ a: 2 }));
  assert.match(hashValues({ a: 1 }), /^[0-9a-f]{64}$/);
});

test("counts: usage keeps five, activity keeps requests and prompts, the rest are null", () => {
  assert.deepEqual(countsOf("usage", usage("2026-10-01", "alpha", 5).values), {
    requests: 5,
    input: 50,
    output: 100,
    cacheRead: 0,
    cacheWrite: 0,
    prompts: null,
  });
  assert.deepEqual(countsOf("activity", { date: "2026-10-01", host: "h", prompts: 4, requests: null }), {
    requests: null,
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    prompts: 4,
    extra: { sessions: null },
  });
});

test("conservation looks at the stale keys: a date whose replacement already holds their counts may delete them", () => {
  const alpha = usage("2026-10-01", "alpha", 5);
  const bravo = usage("2026-10-01", "bravo", 5);
  const p = plan([bravo], ledgerOf(alpha, bravo));
  assert.deepEqual(p.remove, [alpha.key]);
  assert.deepEqual(p.refused, []);
});

test("conservation: a stale key whose counts are nowhere in the produced rows is kept (a fresh store that knows less)", () => {
  const p = plan([usage("2026-10-01", "renamed", 4)], ledgerOf(usage("2026-10-01", "alpha", 10)));
  assert.deepEqual(p.remove, []);
  assert.equal(p.refused.length, 1);
});

test("any refusal in a slot holds the whole slot: nothing is added, changed or deleted (zone change, no flag)", () => {
  const d1 = usage("2026-10-01", "alpha", 10);
  const p = plan([usage("2026-10-01", "alpha", 6), usage("2026-10-02", "alpha", 4)], ledgerOf(d1));
  assert.deepEqual([p.add, p.change, p.remove], [[], [], []]);
  assert.ok(p.refused[0]?.reason.includes(ALLOW));
});

test("the same zone change with --allow-shrink re-keys: the first day changed, the second added", () => {
  const d1 = usage("2026-10-01", "alpha", 10);
  const p = plan([usage("2026-10-01", "alpha", 6), usage("2026-10-02", "alpha", 4)], ledgerOf(d1), {
    allowShrink: true,
  });
  assert.equal(p.change.length, 1);
  assert.equal(p.add.length, 1);
  assert.deepEqual(p.refused, []);
});

function prompts(name: string, count: number): TableRow {
  return {
    key: `2026-10-01|testhost|model|${name}`,
    values: {
      date: "2026-10-01",
      host: "testhost",
      kind: "model",
      name: name === "" ? null : name,
      prompts: count,
    },
  };
}

const promptLedger = (...rows: TableRow[]): Map<string, LedgerEntry> =>
  new Map(
    rows.map((r) => [
      r.key,
      { day: "2026-10-01", hash: hashValues(r.values), counts: countsOf("prompts", r.values) },
    ]),
  );

const promptPlan = (produced: TableRow[], ledger: Map<string, LedgerEntry>): TablePlan =>
  planSlot({ slot: "prompts", produced, ledger, covered: DAYS, allowShrink: false });

test("prompts that got a reply since leave the no-reply row lower, and that is sent", () => {
  const p = promptPlan(
    [prompts("", 1), prompts("opus", 12)],
    promptLedger(prompts("", 3), prompts("opus", 10)),
  );
  assert.deepEqual(p.refused, []);
  assert.deepEqual(
    p.change.map((r) => [r.row.values.name, r.row.values.prompts]),
    [
      [null, 1],
      ["opus", 12],
    ],
  );
});

test("a lower no-reply row is refused when the date's model rows lose prompts", () => {
  const p = promptPlan(
    [prompts("", 1), prompts("opus", 11)],
    promptLedger(prompts("", 3), prompts("opus", 10)),
  );
  assert.equal(p.refused.length, 1);
  assert.deepEqual(p.change, []);
});

test("a request that moved from one project to another on a date: the lower row is sent with the higher one", () => {
  const p = plan(
    [usage("2026-10-01", "alpha", 4), usage("2026-10-01", "beta", 4)],
    ledgerOf(usage("2026-10-01", "alpha", 5), usage("2026-10-01", "beta", 3)),
  );
  assert.deepEqual(p.refused, []);
  assert.deepEqual(
    p.change.map((r) => [r.row.values.project, r.row.values.requests]),
    [
      ["alpha", 4],
      ["beta", 4],
    ],
  );
});

test("a lower row is still refused when the date's rows together lose that count", () => {
  const p = plan(
    [usage("2026-10-01", "alpha", 4), usage("2026-10-01", "beta", 3)],
    ledgerOf(usage("2026-10-01", "alpha", 5), usage("2026-10-01", "beta", 3)),
  );
  assert.equal(p.refused.length, 1);
  assert.match(p.refused[0]?.reason ?? "", /requests/);
  assert.deepEqual([p.add, p.change, p.remove], [[], [], []]);
});

test("a move is judged per count: the date keeps its requests but loses cache_read, so the row is refused", () => {
  const p = plan(
    [
      usage("2026-10-01", "alpha", 4, { cache_read: 100 }),
      usage("2026-10-01", "beta", 4, { cache_read: 100 }),
    ],
    ledgerOf(usage("2026-10-01", "alpha", 5, { cache_read: 900 }), usage("2026-10-01", "beta", 3)),
  );
  assert.equal(p.refused.length, 1);
  assert.match(p.refused[0]?.reason ?? "", /cache_read/);
  assert.deepEqual(p.change, []);
});

test("a count never moves between hosts: one host's loss beside another host's growth on that date is refused", () => {
  const mac = (requests: number): TableRow => usage("2026-10-01", "alpha", requests, { host: "mac" });
  const pc = (requests: number): TableRow => usage("2026-10-01", "alpha", requests, { host: "pc" });
  const p = plan(
    [
      { key: "2026-10-01|mac|claude_code|alpha|opus", values: mac(2).values },
      { key: "2026-10-01|pc|claude_code|alpha|opus", values: pc(8).values },
    ],
    ledgerOf(
      { key: "2026-10-01|mac|claude_code|alpha|opus", values: mac(5).values },
      { key: "2026-10-01|pc|claude_code|alpha|opus", values: pc(5).values },
    ),
  );
  assert.equal(p.refused.length, 1);
  assert.deepEqual([p.add, p.change], [[], []]);
});

test("a count never moves between models: one model's loss beside another model's growth on that date is refused", () => {
  const p = plan(
    [usage("2026-10-01", "alpha", 2), usage("2026-10-01", "alpha", 8, { model: "sonnet" })].map((r) => ({
      key: `2026-10-01|testhost|claude_code|alpha|${r.values.model}`,
      values: r.values,
    })),
    ledgerOf(
      ...[usage("2026-10-01", "alpha", 5), usage("2026-10-01", "alpha", 5, { model: "sonnet" })].map((r) => ({
        key: `2026-10-01|testhost|claude_code|alpha|${r.values.model}`,
        values: r.values,
      })),
    ),
  );
  assert.equal(p.refused.length, 1);
  assert.deepEqual(p.change, []);
});

test("activity rows have nothing to move to: a lower row of one host is refused beside another host's growth", () => {
  const row = (host: string, requests: number): TableRow => ({
    key: `2026-10-01|${host}`,
    values: { date: "2026-10-01", host, requests, prompts: requests, sessions: 1 },
  });
  const held = (r: TableRow): [string, LedgerEntry] => [
    r.key,
    { day: "2026-10-01", hash: hashValues(r.values), counts: countsOf("activity", r.values) },
  ];
  const p = planSlot({
    slot: "activity",
    produced: [row("mac", 2), row("pc", 8)],
    ledger: new Map([held(row("mac", 5)), held(row("pc", 5))]),
    covered: DAYS,
    allowShrink: false,
  });
  assert.equal(p.refused.length, 1);
  assert.deepEqual(p.change, []);
});

test("a moved count never turns a number into null: a row whose count is now null is refused", () => {
  const p = plan(
    [
      usage("2026-10-01", "alpha", 5, { cache_read: null }),
      usage("2026-10-01", "beta", 5, { cache_read: 50 }),
    ],
    ledgerOf(usage("2026-10-01", "alpha", 5, { cache_read: 10 }), usage("2026-10-01", "beta", 5)),
  );
  assert.equal(p.refused.length, 1);
  assert.match(p.refused[0]?.reason ?? "", /cache_read/);
});

test("conservation: an hour column that the rows now built for a date hold less of keeps the date's stale row", () => {
  const hours = (project: string, h03: number): TableRow => ({
    key: `2026-10-01|testhost|${project}`,
    values: { date: "2026-10-01", host: "testhost", project, h03, h04: 1 },
  });
  const old = hours("alpha", 5);
  const ledger = new Map<string, LedgerEntry>([
    [old.key, { day: "2026-10-01", hash: hashValues(old.values), counts: countsOf("hours", old.values) }],
  ]);
  const less = planSlot({
    slot: "hours",
    produced: [hours("bravo", 3)],
    ledger,
    covered: DAYS,
    allowShrink: false,
  });
  assert.deepEqual([less.add, less.remove], [[], []]);
  assert.match(less.refused[0]?.reason ?? "", /hold less than the table's \(h03\)/);
  const all = planSlot({
    slot: "hours",
    produced: [hours("bravo", 5)],
    ledger,
    covered: DAYS,
    allowShrink: false,
  });
  assert.deepEqual(all.remove, [old.key]);
});
