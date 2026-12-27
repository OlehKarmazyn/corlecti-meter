import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, localDay, monthOf } from "../../src/rules/day.js";

const INSTANTS: [string, string, string][] = [
  ["2026-03-29T00:30:00.000Z", "Europe/Warsaw", "2026-03-29"],
  ["2026-03-29T01:30:00.000Z", "Europe/Warsaw", "2026-03-29"],
  ["2026-03-28T23:30:00.000Z", "Europe/Warsaw", "2026-03-29"],
  ["2026-10-24T22:30:00.000Z", "Europe/Warsaw", "2026-10-25"],
  ["2026-10-25T22:59:00.000Z", "Europe/Warsaw", "2026-10-25"],
  ["2026-12-31T23:30:00.000Z", "Europe/Warsaw", "2027-01-01"],
  ["2026-03-08T04:59:00.000Z", "America/New_York", "2026-03-07"],
  ["2026-03-08T05:00:00.000Z", "America/New_York", "2026-03-08"],
  ["2026-11-01T03:59:00.000Z", "America/New_York", "2026-10-31"],
  ["2026-11-01T04:00:00.000Z", "America/New_York", "2026-11-01"],
  ["2026-06-30T18:14:59.000Z", "Asia/Kathmandu", "2026-06-30"],
  ["2026-06-30T18:15:00.000Z", "Asia/Kathmandu", "2026-07-01"],
];

test("localDay gives the local day over 12 instants at DST edges and in a +05:45 zone", () => {
  for (const [iso, tz, expected] of INSTANTS) assert.equal(localDay(iso, tz), expected, `${iso} ${tz}`);
});

test("addDays crosses month ends and a leap day, and says `invalid` for an unreadable date", () => {
  const cases: [string, number, string][] = [
    ["2026-02-28", 1, "2026-03-01"],
    ["2028-02-28", 1, "2028-02-29"],
    ["2026-01-01", -1, "2025-12-31"],
    ["2026-12-31", 1, "2027-01-01"],
    ["2026-10-09", -29, "2026-09-10"],
    ["nope", 1, "invalid"],
  ];
  for (const [date, n, expected] of cases) assert.equal(addDays(date, n), expected, `${date} ${n}`);
});

test("monthOf is the first seven characters of a date", () => {
  assert.equal(monthOf("2026-10-09"), "2026-10");
});
