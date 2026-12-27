import assert from "node:assert/strict";
import { test } from "node:test";
import { limitsNowPanel } from "../../src/sinks/dashboard/web/limits.js";

// Anthropic's holiday offer: from 21 December 2026, 11:00 Pacific (19:00 UTC), to 3 January 2027, 16:00 Pacific (midnight UTC), use
// counts half toward both limits. The card says so while it holds and for the rest of the week that it ends in.

/** The sentence about the offer on the card at `at`, for a week that ends at `resetsAt`; null: none is on show. */
function offerAt(at: string, resetsAt: string, tz = "UTC"): string | null {
  const html = limitsNowPanel(
    { fetchedAt: at, windows: [{ window: "seven_day", utilization: 20, resetsAt }], problem: null },
    undefined,
    tz,
    Date.parse(at),
  );
  const shown = [...html.matchAll(/<p class="note"([^>]*)>([^<]*holiday offer[^<]*)<\/p>/g)].filter(
    (m) => !(m[1] ?? "").includes(" hidden"),
  );
  assert.ok(shown.length <= 1, html);
  return shown[0]?.[2]?.replaceAll("&#39;", "'") ?? null;
}

const LAST_WEEK = "2027-01-06T20:00:00.000Z";

test("the holiday offer is one sentence with its end, from its first minute to its last", () => {
  const says =
    "Anthropic's holiday offer: until Mon 4 Jan 2027, 00:00 use counts half toward both limits. After that the same work takes twice as much.";
  assert.equal(offerAt("2026-12-21T18:59:00.000Z", "2026-12-23T20:00:00.000Z"), null);
  assert.equal(offerAt("2026-12-21T19:00:00.000Z", "2026-12-23T20:00:00.000Z"), says);
  assert.equal(offerAt("2026-12-28T12:00:00.000Z", "2026-12-30T20:00:00.000Z"), says);
  assert.match(
    offerAt("2027-01-03T23:59:00.000Z", LAST_WEEK, "America/Los_Angeles") ?? "",
    /until Sun 3 Jan, 16:00 use counts half/,
  );
});

test("after its end the week it ended in says that its pace is too low, and the next week says nothing", () => {
  assert.equal(
    offerAt("2027-01-04T00:00:00.000Z", LAST_WEEK),
    "Anthropic's holiday offer ended on Mon 4 Jan, 00:00: use counted half until then. The same work now takes twice as much, so the pace so far says too little.",
  );
  assert.equal(offerAt("2027-01-07T12:00:00.000Z", "2027-01-13T20:00:00.000Z"), null);
  assert.equal(offerAt("2026-12-09T12:00:00.000Z", "2026-12-09T20:00:00.000Z"), null);
});
