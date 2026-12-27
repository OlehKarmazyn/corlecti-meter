import assert from "node:assert/strict";
import { test } from "node:test";
import { fiveHourMarks, type LimitSource } from "../../src/store/limits.js";

// Which readings of one 5-hour window count. Several sessions write the status line, and one that has not asked for a while
// repeats its old figure; the usage endpoint (`oauth`) and a typed reading (`manual`) speak for the account.

const SOURCES: Record<string, LimitSource> = { s: "statusline", o: "oauth", t: "manual" };

/** `"s10 o25 t60"`: a status line at 10, the endpoint at 25, a typed 60, a minute apart; the marks as `level` or `level<before`. */
function marks(readings: string): string {
  const list = readings.split(" ").map((word, i) => ({
    at: `2026-12-01T10:${String(i).padStart(2, "0")}:00.000Z`,
    pct: Number(word.slice(1)),
    source: SOURCES[word[0] ?? ""] as LimitSource,
  }));
  return fiveHourMarks(list)
    .map(({ level, grant }) => (grant === null ? String(level) : `${level}<${grant.beforePct}`))
    .join(" ");
}

test("a status line below the level is an idle session: it does not count and gives nothing back", () => {
  assert.equal(marks("s10 s25 s60 s10 s25 s62 s64"), "10 25 60 62 64");
});

test("the endpoint or a typed figure gives points back", () => {
  assert.equal(marks("o80 o20 o35"), "80 20<80 35");
  assert.equal(marks("s80 t20 s24"), "80 20<80 24");
  assert.equal(marks("o60 s62 o20"), "60 62 20<62");
});

test("a small dip of the endpoint is no gift: the level stays, and the reading counts", () => {
  assert.equal(marks("o50 o48 o53"), "50 50 53");
});

test("the endpoint behind a newer status line gives nothing back", () => {
  assert.equal(marks("s45 o30 s45 s46"), "45 45 45 46");
  assert.equal(marks("o40 s62 o50 s64"), "40 62 62 64");
});

test("after points were given back, a figure of before is an idle session's, whatever follows it", () => {
  assert.equal(marks("o80 o20 s80 o26"), "80 20<80 26");
  assert.equal(marks("s80 t20 s80 s24 s40 s70 s71"), "80 20<80 24 40 70 71");
});

test("after points were given back, use that passes a figure of before point by point counts", () => {
  assert.equal(marks("s20 s21 s22 s23 t10 s11 s14 s18 s20 s21 s22"), "20 21 22 23 10<23 11 14 18 20 21 22");
});

test("after points were given back, two idle sessions with their old figures bear nothing out", () => {
  assert.equal(marks("o70 o20 s68 s70"), "70 20<70");
});

test("after points were given back, a jump of the status line counts once a later figure bears it out", () => {
  assert.equal(marks("o80 o20 s78 s78 o26"), "80 20<80 26");
  assert.equal(marks("o80 o20 s78"), "80 20<80");
  assert.equal(marks("o80 o20 s31 o33"), "80 20<80 31 33");
});
