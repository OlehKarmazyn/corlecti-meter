import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fiveHourMarks,
  type LimitSource,
  type SegmentReading,
  segmentReadings,
} from "../../src/store/limits.js";

// The status line of an idle session repeats the figure it saw last, however old. So several of them can print any mix of
// figures the week has had, in any order, and none of it means that points of the limit were given back. What an idle session
// cannot do is climb: a session at work prints one new figure after another.

const SOURCES: Record<string, LimitSource> = { s: "statusline", o: "oauth", t: "manual" };

/** `"s60 s10 o25"`: a status line at 60, one at 10, the endpoint at 25, `stepMinutes` apart. */
function week(readings: string, stepMinutes = 20): SegmentReading[] {
  return readings.split(" ").map((word, i) => ({
    at: new Date(Date.parse("2026-12-19T08:00:00.000Z") + i * stepMinutes * 60_000).toISOString(),
    pct: Number(word.slice(1)),
    source: SOURCES[word[0] ?? ""] as LimitSource,
  }));
}

/** The level and the grants as `60>20`. */
function read(readings: SegmentReading[]): string {
  const { level, grants } = segmentReadings(readings);
  return [String(level), ...grants.map((g) => `${g.beforePct}>${g.afterPct}`)].join(" ");
}

test("two idle sessions with old figures give no points back", () => {
  assert.equal(read(week("s10 s25 s60 s10 s25")), "60");
  assert.equal(read(week("s10 s25 s60 s25 s10")), "60");
  assert.equal(read(week("s20 s21 s60 s20 s21")), "60");
});

test("five idle sessions looked at within minutes give no points back, though their figures climb", () => {
  assert.equal(read(week("s20 s21 s22 s23 s24 s60 s20 s21 s22 s23 s24", 1)), "60");
});

test("a figure over the old level is the proof that nothing was given back, also after a climb", () => {
  assert.equal(read(week("s20 s21 s22 s23 s24 s60 s20 s21 s22 s23 s24")), "24 60>20");
  assert.equal(read(week("s20 s21 s22 s23 s24 s60 s20 s21 s22 s23 s24 s61")), "61");
  assert.equal(read(week("s20 s21 s22 s23 s24 s60 s20 s21 s22 s23 s24 o60")), "60");
});

test("a session at work after points were given back shows it by its climb, from the first figure of it", () => {
  assert.equal(read(week("s64 s66 s19 s20 s21 s22 s23")), "23 66>19");
  const { grants } = segmentReadings(week("s64 s66 s19 s20 s21 s22 s23"));
  assert.equal(grants[0]?.at, "2026-12-19T08:40:00.000Z");
});

test("fewer figures, or an idle session between them, are no proof yet", () => {
  assert.equal(read(week("s64 s66 s19 s20 s21 s22")), "66");
  assert.equal(read(week("s64 s66 s19 s20 s21 s66 s22 s23")), "66");
  assert.equal(read(week("s64 s66 s19 s20 s21 s66 s22 s23 s24 s25 s26")), "26 66>22");
});

test("the same figure again, ten minutes later, neither helps nor breaks a climb", () => {
  assert.equal(read(week("s66 s19 s19 s20 s20 s20 s21")), "66");
  assert.equal(read(week("s66 s19 s19 s20 s20 s21 s22 s22 s23")), "23 66>19");
});

test("several sessions at work print a point out of order now and then: the climb goes on", () => {
  assert.equal(read(week("s66 s19 s20 s19 s21 s20 s22 s21 s23")), "23 66>19");
  assert.equal(
    read(week("s66 s19 s20 s21 s20 s21 s20 s21 s20 s21")),
    "66",
    "two figures in turn are no climb",
  );
  assert.equal(read(week("s66 s19 s20 s21 s22 s20 s23")), "66", "two points lower ends it");
});

test("the climb goes on past the old level: the points given back stay given back", () => {
  assert.equal(read(week("s28 s30 s20 s21 s22 s23 s24 s25 s26 s27 s28 s29 s30 s31 s32")), "32 30>20");
});

test("the endpoint and a typed figure are believed at once, and bear a status line out", () => {
  assert.equal(read(week("o66 o19")), "19 66>19");
  assert.equal(read(week("s66 t19")), "19 66>19");
  assert.equal(read(week("s66 s19 o20")), "20 66>19");
});

test("after points were given back, two idle sessions with figures of before do not bring the old level back", () => {
  assert.equal(read(week("s64 o66 o19 s66 s64 o21")), "21 66>19");
  assert.equal(read(week("s64 o65.6 o19 s66 s64 o21")), "21 65.6>19");
});

test("after points were given back, a jump over new figures counts, and so does a climb over old ones", () => {
  assert.equal(read(week("o66 o19 s40 s41")), "41 66>19");
  assert.equal(read(week("s40 s41 s42 s43 s44 o66 o19 s40 s41")), "19 66>19");
  assert.equal(read(week("s40 s41 s42 s43 s44 o66 o19 s40 s41 s42 s43 s44")), "44 66>19");
});

test("5 hours: the endpoint's 79.6 and the status line's 80 are one figure of before", () => {
  const marks = fiveHourMarks(week("o79.6 o20 s80 s81", 5));
  assert.deepEqual(
    marks.map((m) => m.level),
    [79.6, 20],
  );
});

/** A fixed row of numbers in [0, 1) for a seed (mulberry32), so a failing mix can be run again. */
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A made-up week: one session at work, up to 12 idle ones that each repeat one figure of the past, `share` of the lines theirs. */
function mix(seed: number, grantAt: number | null): SegmentReading[] {
  const next = numbers(seed);
  const share = next() * 0.7;
  const idle: number[] = [];
  const readings: SegmentReading[] = [];
  let level = Math.floor(next() * 10);
  let at = Date.parse("2026-12-17T08:00:00.000Z");
  for (let i = 0; i < 160; i++) {
    at += (1 + next() * 40) * 60_000;
    if (i === grantAt) level = Math.max(0, level - 30);
    if (idle.length > 0 && next() < share) {
      const pct = idle[Math.floor(next() * idle.length)] as number;
      readings.push({ at: new Date(at).toISOString(), pct, source: "statusline" });
      continue;
    }
    if (next() < 0.7) level = Math.min(100, level + 1);
    readings.push({ at: new Date(at).toISOString(), pct: level, source: "statusline" });
    // a session stops here and keeps this figure
    if (next() < 0.15) idle.push(level);
    if (idle.length > 12) idle.shift();
  }
  return readings;
}

test("400 made-up weeks of idle sessions and one at work: no points given back that nobody gave", () => {
  const wrong: number[] = [];
  for (let seed = 1; seed <= 400; seed++) {
    if (segmentReadings(mix(seed, null)).grants.length > 0) wrong.push(seed);
  }
  assert.deepEqual(wrong, []);
});

test("200 made-up weeks with 30 points given back: found in most, never twice, never another amount", () => {
  let found = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const readings = mix(seed, 70);
    const top = Math.max(...readings.slice(0, 70).map((r) => r.pct));
    const { grants } = segmentReadings(readings);
    if (top < 31) continue;
    assert.ok(grants.length <= 1, `seed ${seed}: ${JSON.stringify(grants)}`);
    if (grants.length === 0) continue;
    found++;
    assert.equal(grants[0]?.beforePct, top, `seed ${seed}`);
    assert.ok((grants[0]?.afterPct ?? 100) <= top - 5, `seed ${seed}`);
  }
  assert.ok(found >= 100, `found in ${found} of 200`);
});
