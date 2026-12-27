import assert from "node:assert/strict";
import { test } from "node:test";

// The history keeps its totals per quarter hour of UTC and folds them into local days and hours. That is exact only while every
// zone is a whole number of quarter hours from UTC and every change of a clock falls on one. It runs on every Node of CI, so new
// zone data that breaks the rule turns red here.

const DAY_MS = 86_400_000;
const QUARTER_MS = 900_000;
const FIRST = Date.UTC(2023, 11, 31);
const LAST = Date.UTC(2036, 0, 2);

/** `GMT`, `GMT+05:45`, `GMT-00:44:30`: the last word of a time formatted with the zone's offset. */
function offsetsOf(zone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
    hour: "numeric",
    hourCycle: "h23",
  });
  return (ms) => format.format(ms).split(" ").pop() ?? "";
}

const onQuarter = (offset: string): boolean => /^GMT([+-]\d\d:(00|15|30|45))?$/.test(offset);

test("every zone of 2024 to 2035 is whole quarter hours from UTC, and changes its clock on a quarter hour", () => {
  const off: string[] = [];
  let changes = 0;
  const zones = Intl.supportedValuesOf("timeZone");
  for (const zone of zones) {
    const offsetAt = offsetsOf(zone);
    let before = offsetAt(FIRST);
    if (!onQuarter(before)) off.push(`${zone} ${before}`);
    for (let day = FIRST + DAY_MS; day <= LAST; day += DAY_MS) {
      const now = offsetAt(day);
      if (now === before) continue;
      // day by day, then halve down to the second
      let lo = day - DAY_MS;
      let hi = day;
      while (hi - lo > 1000) {
        const middle = lo + Math.floor((hi - lo) / 2000) * 1000;
        if (offsetAt(middle) === before) lo = middle;
        else hi = middle;
      }
      changes++;
      if (hi % QUARTER_MS !== 0 || !onQuarter(now))
        off.push(`${zone} ${now} at ${new Date(hi).toISOString()}`);
      before = now;
    }
  }
  assert.deepEqual(off, []);
  // the search itself works: there are hundreds of zones and thousands of changes of a clock in these years
  assert.ok(zones.length > 300 && changes > 1000, `${zones.length} zones, ${changes} changes`);
});
