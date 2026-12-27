import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calibrationWindow,
  localHour,
  PeriodError,
  parsePeriod,
  periodWindow,
  zonedDayStartUtc,
} from "../../src/rollup/time.js";
import { addDays, localDay } from "../../src/rules/day.js";

test("addDays crosses month and year ends", () => {
  assert.equal(addDays("2026-10-31", 1), "2026-11-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("the local start of a day in Europe/Warsaw is 2 hours (summer) or 1 hour (winter) before UTC midnight", () => {
  assert.equal(zonedDayStartUtc("2026-10-24", "Europe/Warsaw"), "2026-10-23T22:00:00.000Z");
  assert.equal(zonedDayStartUtc("2026-10-26", "Europe/Warsaw"), "2026-10-25T23:00:00.000Z");
  assert.equal(zonedDayStartUtc("2026-10-09", "UTC"), "2026-10-09T00:00:00.000Z");
});

test("Warsaw 2026-10-25 is a 25-hour day: its UTC range is 25 hours long", () => {
  const start = Date.parse(zonedDayStartUtc("2026-10-25", "Europe/Warsaw"));
  const end = Date.parse(zonedDayStartUtc("2026-10-26", "Europe/Warsaw"));
  assert.equal((end - start) / 3_600_000, 25);
});

test("localHour is the clock hour in the zone; the repeated DST hour reads 2 twice", () => {
  assert.equal(localHour("2026-10-09T23:30:00.000Z", "Europe/Warsaw"), 1);
  assert.equal(localHour("2026-10-25T00:30:00.000Z", "Europe/Warsaw"), 2);
  assert.equal(localHour("2026-10-25T01:30:00.000Z", "Europe/Warsaw"), 2);
  assert.equal(localHour("2026-10-09T23:30:00.000Z", "UTC"), 23);
});

test("a month window covers the month and its previous period is the previous month", () => {
  const w = periodWindow({ kind: "month", period: "2026-10", tz: "UTC" }, "2026-10-09T12:00:00.000Z");
  assert.equal(w.label, "2026-10");
  assert.equal(w.start, "2026-10-01");
  assert.equal(w.end, "2026-10-31");
  assert.equal(w.previous.label, "2026-09");
  assert.equal(w.previous.start, "2026-09-01");
  assert.equal(w.previous.end, "2026-09-30");
  assert.equal(w.startUtc, "2026-10-01T00:00:00.000Z");
  assert.equal(w.endUtc, "2026-11-01T00:00:00.000Z");
});

test("last7 ends at the end of today in the zone and is labelled by its start date", () => {
  // 2026-10-09T23:30Z is already 2026-10-10 in Warsaw
  const w = periodWindow({ kind: "last7", tz: "Europe/Warsaw" }, "2026-10-09T23:30:00.000Z");
  assert.equal(w.end, "2026-10-10");
  assert.equal(w.start, "2026-10-04");
  assert.equal(w.label, "2026-10-04");
  assert.equal(w.previous.start, "2026-09-27");
  assert.equal(w.previous.end, "2026-10-03");
  assert.equal(w.previous.label, "2026-09-27");
});

test("last30, today and day windows", () => {
  const last30 = periodWindow({ kind: "last30", tz: "UTC" }, "2026-10-09T12:00:00.000Z");
  assert.equal(last30.start, "2026-09-10");
  assert.equal(last30.end, "2026-10-09");
  assert.equal(last30.previous.start, "2026-08-11");
  assert.equal(last30.previous.end, "2026-09-09");
  const today = periodWindow({ kind: "today", tz: "UTC" }, "2026-10-09T12:00:00.000Z");
  assert.equal(today.label, "2026-10-09");
  assert.equal(today.previous.label, "2026-10-08");
  const day = periodWindow({ kind: "day", period: "2026-10-01", tz: "UTC" }, "2026-10-09T12:00:00.000Z");
  assert.equal(day.start, "2026-10-01");
  assert.equal(day.end, "2026-10-01");
  assert.equal(day.previous.label, "2026-09-30");
});

test("a malformed day or month is a PeriodError", () => {
  assert.throws(
    () => periodWindow({ kind: "day", period: "2026-13-01", tz: "UTC" }, "2026-10-09T00:00:00Z"),
    PeriodError,
  );
  assert.throws(
    () => periodWindow({ kind: "month", period: "2026-1", tz: "UTC" }, "2026-10-09T00:00:00Z"),
    PeriodError,
  );
  assert.throws(() => periodWindow({ kind: "day", tz: "UTC" }, "2026-10-09T00:00:00Z"), PeriodError);
});

test("the calibration window is the 30 days ending at the period's end", () => {
  const w = periodWindow({ kind: "month", period: "2026-10", tz: "UTC" }, "2026-10-09T12:00:00.000Z");
  assert.deepEqual(calibrationWindow(w, "UTC"), {
    from: "2026-10-02T00:00:00.000Z",
    to: "2026-11-01T00:00:00.000Z",
  });
});

test("parsePeriod reads the --period argument", () => {
  assert.deepEqual(parsePeriod("2026-10-09"), { kind: "day", period: "2026-10-09" });
  assert.deepEqual(parsePeriod("2026-10"), { kind: "month", period: "2026-10" });
  assert.deepEqual(parsePeriod("today"), { kind: "today" });
  assert.deepEqual(parsePeriod("last7"), { kind: "last7" });
  assert.deepEqual(parsePeriod("last30"), { kind: "last30" });
  assert.deepEqual(parsePeriod("activity"), { kind: "activity" });
  assert.throws(() => parsePeriod("lastweek"), PeriodError);
});

test("a zone whose DST jump is at local midnight starts the day at the first instant of that date: Santiago 2026-09-06", () => {
  const start = zonedDayStartUtc("2026-09-06", "America/Santiago");
  assert.equal(start, "2026-09-06T04:00:00.000Z");
  assert.equal(localDay(start, "America/Santiago"), "2026-09-06");
  assert.equal(localDay(new Date(Date.parse(start) - 1).toISOString(), "America/Santiago"), "2026-09-05");
});

test("Havana 2026-03-08 (midnight does not exist) starts at the first instant of that date", () => {
  const start = zonedDayStartUtc("2026-03-08", "America/Havana");
  assert.equal(localDay(start, "America/Havana"), "2026-03-08");
  assert.equal(localDay(new Date(Date.parse(start) - 1).toISOString(), "America/Havana"), "2026-03-07");
});

test("every day of 2026 starts at the first instant of its date in zones with DST at midnight", () => {
  for (const zone of ["America/Santiago", "America/Havana", "Europe/Warsaw", "Australia/Lord_Howe"]) {
    for (let day = "2026-01-01"; day < "2027-01-01"; day = addDays(day, 1)) {
      const start = zonedDayStartUtc(day, zone);
      assert.equal(localDay(start, zone), day, `${zone} ${day}`);
      assert.notEqual(localDay(new Date(Date.parse(start) - 1).toISOString(), zone), day, `${zone} ${day}`);
    }
  }
});
