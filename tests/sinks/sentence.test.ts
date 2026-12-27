import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatusLimits } from "../../src/contract/status.js";
import { limitsStartPanel } from "../../src/sinks/dashboard/web/limits.js";
import type { WeekView } from "../../src/sinks/dashboard/web/model.js";
import { sentence } from "../../src/sinks/dashboard/web/sentence.js";

// The sentence at the top of the page. The week runs from Wed 2 Dec 2026 20:00 to Wed 9 Dec 20:00 UTC. Every state is
// written into the page with the instants it holds between; `shownAt` reads the one on show at a moment.

const RESET = "2026-12-09T20:00:00.000Z";

function week(over: Partial<WeekView>): WeekView {
  return {
    weekEnd: "2026-12-09",
    weekStart: "2026-12-02",
    peakPct: 20,
    costUsd: 400,
    usdPerPct: 20,
    complete: false,
    readings: 5,
    lastReadingAt: "2026-12-05T20:00:00.000Z",
    plan: null,
    firstReadingAt: "2026-12-02T22:00:00.000Z",
    deltaPct: null,
    pacePct: null,
    stalenessH: null,
    planOrigin: null,
    curve: [
      { hour: 2, pct: 1 },
      { hour: 72, pct: 20 },
    ],
    startsAt: "2026-12-02T20:00:00.000Z",
    ...over,
  };
}

function limits(utilization: number, fetchedAt: string, resetsAt: string | null = RESET): StatusLimits {
  return { fetchedAt, windows: [{ window: "seven_day", utilization, resetsAt }], problem: null };
}

/** What the sentence says at `at`: its heading, its second line, and whether it is red or teal. */
function shownAt(
  at: string,
  now: StatusLimits | undefined,
  weeks: WeekView[] | undefined,
): { text: string; more: string; tone: string } {
  const html = sentence(now, weeks, "UTC", Date.parse(at));
  const all = [
    ...html.matchAll(
      /<div class="verdict(?: (hot|fine))?"[^>]*?( hidden)?><h2>(.*?)<\/h2><p class="sub">(.*?)<\/p><\/div>/g,
    ),
  ].filter((m) => m[2] === undefined);
  assert.equal(all.length, 1, html);
  const plain = (s = ""): string => s.replace(/<[^>]*>/g, "");
  return { text: plain(all[0]?.[3]), more: plain(all[0]?.[4]), tone: all[0]?.[1] ?? "" };
}

test("a pace that leads to under 90%: it should last, and about where it ends, in tens", () => {
  // 20% at hour 72 of 168: 46.7% at the reset
  const said = shownAt("2026-12-05T20:10:00.000Z", limits(20, "2026-12-05T20:00:00.000Z"), [week({})]);
  assert.deepEqual(said, {
    text: "The weekly limit should last until the reset",
    more: "20% used, 43% of the week gone. At this pace you reach about 50% by Wed 9 Dec, 20:00.",
    tone: "fine",
  });
});

test("a pace that leads to 90 to 110%: it will be close, and no colour", () => {
  // 43% at hour 72: 100.3% at the reset
  const said = shownAt("2026-12-05T20:10:00.000Z", limits(43, "2026-12-05T20:00:00.000Z"), [
    week({ peakPct: 43 }),
  ]);
  assert.deepEqual(said, {
    text: "The weekly limit: it will be close",
    more: "43% used, 43% of the week gone. At this pace it is about used up when the week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
});

/** The heading for a week that is at `used` percent at `hour` of its 168. */
function headingAt(hour: number, used: number, tz = "UTC"): string {
  const at = Date.parse("2026-12-02T20:00:00.000Z") + hour * 3_600_000;
  const read = new Date(at).toISOString();
  const running = week({
    peakPct: used,
    lastReadingAt: read,
    curve: [
      { hour: 2, pct: 1 },
      { hour: Math.floor(hour), pct: used },
    ],
  });
  const html = sentence(limits(used, read), [running], tz, at + 60_000);
  const shown = /<div class="verdict[^"]*"(?![^>]* hidden)[^>]*><h2>(.*?)<\/h2>/.exec(html);
  return (shown?.[1] ?? "").replace(/<[^>]*>/g, "");
}

test("a pace that leads over 110%: no time before the fifth day, then the day, from the sixth its part, never an hour", () => {
  // each time the pace leads to 100% at about hour 134.5 of the week, Tue 8 Dec 10:30
  assert.equal(headingAt(72, 53.5), "The weekly limit may not last");
  assert.equal(headingAt(95.9, 71.3), "The weekly limit may not last");
  assert.equal(headingAt(96, 71.4), "The weekly limit may run out on Tue 8 Dec");
  assert.equal(headingAt(119.9, 89.1), "The weekly limit may run out on Tue 8 Dec");
  assert.equal(headingAt(120, 89.2), "The weekly limit may run out on Tue 8 Dec in the morning");
});

test("the part of the day is the one of the page's zone, and a night belongs to the day it ends in", () => {
  // 90% at hour 120: 100% at hour 133.3, Tue 8 Dec 09:18 UTC
  assert.equal(headingAt(120, 90), "The weekly limit may run out on Tue 8 Dec in the morning");
  assert.equal(
    headingAt(120, 90, "Asia/Karachi"),
    "The weekly limit may run out on Tue 8 Dec in the afternoon",
  );
  assert.equal(headingAt(120, 90, "Asia/Tokyo"), "The weekly limit may run out on Tue 8 Dec in the evening");
  assert.equal(
    headingAt(120, 90, "America/New_York"),
    "The weekly limit may run out in the night to Tue 8 Dec",
  );
});

test("a week that may not last is red, with the pace and the reset beside it", () => {
  const said = shownAt("2026-12-05T20:10:00.000Z", limits(60, "2026-12-05T20:00:00.000Z"), [
    week({ peakPct: 60 }),
  ]);
  assert.deepEqual(said, {
    text: "The weekly limit may not last",
    more: "60% used, 43% of the week gone. At this pace it is used up before the week resets on Wed 9 Dec, 20:00.",
    tone: "hot",
  });
});

test("points given back this week are said beside the pace that counts them, in every state that has a pace", () => {
  // 78% at hour 144 after 47 points came back: 125 used in 144 hours, so the last 22 are gone at hour 169.3, after the reset
  const back = {
    peakPct: 90,
    levelPct: 78,
    grantedPct: 47,
    lastReadingAt: "2026-12-08T20:00:00.000Z",
    curve: [
      { hour: 2, pct: 1 },
      { hour: 90, pct: 90 },
      { hour: 92, pct: 43, granted: 47 },
      { hour: 144, pct: 78 },
    ],
  };
  const now = limits(78, "2026-12-08T20:00:00.000Z");
  assert.equal(
    shownAt("2026-12-08T20:10:00.000Z", now, [week(back)]).more,
    "78% used, 86% of the week gone. At this pace it is about used up when the week resets on Wed 9 Dec, 20:00. 47 points were given back this week; the pace still counts them as used.",
  );
  // with 150 points given back the pace leads to 116%
  const hot = shownAt("2026-12-08T20:10:00.000Z", now, [week({ ...back, grantedPct: 150 })]);
  assert.equal(hot.tone, "hot");
  assert.match(hot.more, /150 points were given back this week; the pace still counts them as used\.$/);
  const later = shownAt("2026-12-08T22:00:00.000Z", now, [week({ ...back, grantedPct: 1 })]);
  assert.match(
    later.more,
    /^At the last reading .* 1 point was given back this week; the pace still counts it as used\.$/,
  );
});

test("no points given back, or no pace to explain: nothing is said about them", () => {
  const now = limits(20, "2026-12-05T20:00:00.000Z");
  assert.doesNotMatch(shownAt("2026-12-05T20:10:00.000Z", now, [week({ grantedPct: 0 })]).more, /given back/);
  const full = limits(100, "2026-12-05T20:00:00.000Z");
  const said = shownAt("2026-12-05T20:10:00.000Z", full, [week({ peakPct: 100, grantedPct: 30 })]);
  assert.equal(said.more, "It opens again at the reset on Wed 9 Dec, 20:00.");
});

test("the limit is used up: said as a fact, with the reset", () => {
  const said = shownAt("2026-12-05T20:10:00.000Z", limits(100, "2026-12-05T20:00:00.000Z"), [
    week({ peakPct: 100 }),
  ]);
  assert.deepEqual(said, {
    text: "The weekly limit is used up",
    more: "It opens again at the reset on Wed 9 Dec, 20:00.",
    tone: "hot",
  });
});

test("a reading of a day ago or older gives no verdict: it says its time and no pace", () => {
  const now = limits(60, "2026-12-05T20:00:00.000Z");
  const weeks = [week({ peakPct: 60 })];
  assert.equal(shownAt("2026-12-06T19:59:59.000Z", now, weeks).tone, "hot");
  assert.deepEqual(shownAt("2026-12-06T20:00:00.000Z", now, weeks), {
    text: "The last reading is too old to judge",
    more: "It is from Sat 5 Dec, 20:00: 60% used then. The week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
});

test("the share of the week that is gone is the reading's own, and an hour later it says so", () => {
  const more = (at: string, used: number): string =>
    shownAt(at, limits(used, "2026-12-05T20:00:00.000Z"), [week({ peakPct: used })]).more;
  assert.match(more("2026-12-05T20:59:00.000Z", 20), /^20% used, 43% of the week gone\. At this pace/);
  // at hour 91 of 168 the week is 54% gone; the pace was judged at 43%
  assert.match(
    more("2026-12-06T15:00:00.000Z", 20),
    /^At the last reading 20% was used and 43% of the week was gone\. At this pace/,
  );
  assert.match(
    more("2026-12-06T15:00:00.000Z", 60),
    /^At the last reading 60% was used and 43% of the week was gone\. At this pace/,
  );
});

test("the verdict turns at 90% and over 110% at the reset", () => {
  const text = (used: number): string =>
    shownAt("2026-12-05T20:10:00.000Z", limits(used, "2026-12-05T20:00:00.000Z"), [week({ peakPct: used })])
      .text;
  // at hour 72 of 168 one percent used is 2.33 at the reset: 89.8, 90.1, 109.9, 110.1
  assert.equal(text(38.5), "The weekly limit should last until the reset");
  assert.equal(text(38.6), "The weekly limit: it will be close");
  assert.equal(text(47.1), "The weekly limit: it will be close");
  assert.equal(text(47.2), "The weekly limit may not last");
});

test("the time the pace led to has come without a new reading: the last figure and its time, and no guess", () => {
  // 95% at hour 72: 100% at hour 75.8, 23:48, long before the reading is a day old
  const now = limits(95, "2026-12-05T20:00:00.000Z");
  const weeks = [week({ peakPct: 95 })];
  assert.equal(shownAt("2026-12-05T23:47:00.000Z", now, weeks).text, "The weekly limit may not last");
  assert.deepEqual(shownAt("2026-12-05T23:48:00.000Z", now, weeks), {
    text: "95% was used at the last reading",
    more: "It is from Sat 5 Dec, 20:00, and no newer one has come. The week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
  assert.equal(shownAt("2026-12-06T20:00:00.000Z", now, weeks).text, "The last reading is too old to judge");
});

test("nothing used since the reading: the figure stands, the pace is the one of the time the logs were read, until a day after that", () => {
  // 60% read at hour 72, and the logs hold no use up to hour 86
  const now = {
    ...limits(60, "2026-12-05T20:00:00.000Z"),
    idle: { since: "2026-12-05T20:00:00.000Z", until: "2026-12-06T10:00:00.000Z" },
  };
  const weeks = [week({ peakPct: 60 })];
  assert.deepEqual(shownAt("2026-12-06T10:10:00.000Z", now, weeks), {
    text: "The weekly limit may not last",
    more: "60% used, nothing since Sat 5 Dec, 20:00 as far as this Mac knows. 51% of the week is gone. At this pace it is used up before the week resets on Wed 9 Dec, 20:00.",
    tone: "hot",
  });
  // the page stays open: what it says is as of the time the logs were read
  assert.equal(
    shownAt("2026-12-06T21:00:00.000Z", now, weeks).more,
    "When the logs were last read, on Sun 6 Dec, 10:00, 60% was used, nothing since Sat 5 Dec, 20:00, and 51% of the week was gone. At this pace it is used up before the week resets on Wed 9 Dec, 20:00.",
  );
  assert.equal(shownAt("2026-12-07T10:00:00.000Z", now, weeks).text, "The last reading is too old to judge");
});

test("nothing used: said as it is, whatever the readings, and not as too early", () => {
  const said = shownAt("2026-12-05T20:10:00.000Z", limits(0, "2026-12-05T20:00:00.000Z"), [
    week({
      peakPct: 0,
      curve: [
        { hour: 2, pct: 0 },
        { hour: 72, pct: 0 },
      ],
    }),
  ]);
  assert.deepEqual(said, {
    text: "Nothing of the limit is used yet",
    more: "A forecast starts with the first use. The week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
});

test("0% from a reading that newer ones failed to follow is said as of that reading, not as nothing used", () => {
  const read = limits(0, "2026-12-05T20:00:00.000Z");
  const now = { ...read, problem: { reason: "endpoint unreachable", since: "2026-12-05T20:10:00.000Z" } };
  const said = shownAt("2026-12-05T20:40:00.000Z", now, [
    week({ peakPct: 0, curve: [{ hour: 72, pct: 0 }] }),
  ]);
  assert.deepEqual(said, {
    text: "0% was used at the last reading",
    more: "It is from Sat 5 Dec, 20:00; newer figures could not be read. The week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
});

test("0% read after the endpoint began to fail is current: nothing used, as said without a failure", () => {
  const read = limits(0, "2026-12-05T20:00:00.000Z");
  const now = { ...read, problem: { reason: "Keychain refused", since: "2026-12-05T09:00:00.000Z" } };
  const said = shownAt("2026-12-05T20:10:00.000Z", now, [
    week({ peakPct: 0, curve: [{ hour: 72, pct: 0 }] }),
  ]);
  assert.equal(said.text, "Nothing of the limit is used yet");
});

test("the first reading came late in the week: it says when readings began, not that the week is young", () => {
  const said = shownAt("2026-12-07T14:10:00.000Z", limits(40, "2026-12-07T14:00:00.000Z"), [
    week({
      peakPct: 40,
      firstReadingAt: "2026-12-07T08:00:00.000Z",
      lastReadingAt: "2026-12-07T14:00:00.000Z",
      curve: [
        { hour: 108, pct: 38 },
        { hour: 114, pct: 40 },
      ],
    }),
  ]);
  assert.deepEqual(said, {
    text: "There are too few readings to judge",
    more: "40% used so far. Readings began on Mon 7 Dec, 08:00; a forecast needs a day of them. The week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
});

test("the reset has passed since the reading: the old week is not judged", () => {
  const said = shownAt(RESET, limits(60, "2026-12-09T18:00:00.000Z"), [
    week({ peakPct: 60, lastReadingAt: "2026-12-09T18:00:00.000Z" }),
  ]);
  assert.deepEqual(said, {
    text: "The week has reset since the last reading",
    more: "The reset was on Wed 9 Dec, 20:00. The next reading starts a new forecast.",
    tone: "",
  });
});

test("too early in the week: the use is said, the forecast is not", () => {
  const said = shownAt("2026-12-03T02:10:00.000Z", limits(9, "2026-12-03T02:00:00.000Z"), [
    week({
      peakPct: 9,
      lastReadingAt: "2026-12-03T02:00:00.000Z",
      curve: [
        { hour: 2, pct: 1 },
        { hour: 6, pct: 9 },
      ],
    }),
  ]);
  assert.deepEqual(said, {
    text: "It is too early in the week to judge",
    more: "9% used so far. A forecast needs readings at least a day apart. The week resets on Wed 9 Dec, 20:00.",
    tone: "",
  });
});

test("a week without hourly readings has a figure and no forecast", () => {
  const said = shownAt("2026-12-05T20:10:00.000Z", limits(40, "2026-12-05T20:00:00.000Z"), undefined);
  assert.equal(said.text, "40% of the weekly limit is used");
  assert.match(said.more, /there is no forecast/);
});

test("no weekly reading: nothing is claimed", () => {
  const said = shownAt("2026-12-05T20:10:00.000Z", { fetchedAt: null, windows: [], problem: null }, []);
  assert.equal(said.text, "There is no weekly reading yet");
});

test("limits that are not connected say so, with the first step", () => {
  const html = limitsStartPanel(true);
  assert.match(html, /<h2>Plan limits are <em>not connected<\/em><\/h2>/);
  assert.match(
    html,
    /<p>Let Claude Code report your limits as you work: <code>meter statusline install<\/code><\/p>\n<p class="note">Or let <code>meter setup<\/code> do it for you, or type a reading yourself: <code>meter limits record &lt;percent&gt;<\/code>/,
  );
  assert.match(limitsStartPanel(false), /<h2>Plan limits are <em>off<\/em><\/h2>/);
});

test("the status line is connected and no reading came yet: nobody is told to connect it again", () => {
  const html = limitsStartPanel(true, true);
  assert.match(html, /<h2>Plan limits: <em>no reading yet<\/em><\/h2>/);
  assert.match(html, /A reading comes with its next answer, on a Pro, Max or Ultra plan/);
  assert.doesNotMatch(html, /not connected|statusline install/);
  assert.match(limitsStartPanel(false, true), /<h2>Plan limits are <em>off<\/em><\/h2>/);
});

test("the states follow one another without a gap: one is on show at every moment", () => {
  const now = limits(60, "2026-12-05T20:00:00.000Z");
  for (
    let at = Date.parse("2026-12-05T20:00:00.000Z");
    at < Date.parse("2026-12-11T00:00:00.000Z");
    at += 3_600_000
  )
    shownAt(new Date(at).toISOString(), now, [week({ peakPct: 60 })]);
});

test("a use under half a percent is under 1%, never 0%", () => {
  const now = limits(0.3, "2026-12-05T20:00:00.000Z");
  const weeks = [week({ peakPct: 0.3 })];
  assert.deepEqual(shownAt("2026-12-05T20:10:00.000Z", now, weeks), {
    text: "The weekly limit should last until the reset",
    more: "Under 1% used, 43% of the week gone. At this pace you stay under 10% by Wed 9 Dec, 20:00.",
    tone: "fine",
  });
  assert.match(
    shownAt("2026-12-05T22:00:00.000Z", now, weeks).more,
    /^At the last reading under 1% was used/,
  );
  assert.match(shownAt("2026-12-06T21:00:00.000Z", now, weeks).more, /: under 1% used then\./);
  const young = [
    week({ peakPct: 0.3, curve: [{ hour: 2, pct: 0.3 }], lastReadingAt: "2026-12-02T22:00:00.000Z" }),
  ];
  const early = limits(0.3, "2026-12-02T22:00:00.000Z");
  assert.match(shownAt("2026-12-02T22:10:00.000Z", early, young).more, /^Under 1% used so far\./);
});

test("the newest reading names a reset no week here has: the readings of another week give no forecast for it", () => {
  const now = limits(60, "2026-12-05T20:00:00.000Z", "2026-12-09T17:00:00.000Z");
  const said = shownAt("2026-12-05T20:10:00.000Z", now, [week({ peakPct: 60 })]);
  assert.equal(said.text, "60% of the weekly limit is used");
  assert.match(said.more, /no hourly readings of this week here.*resets on Wed 9 Dec, 17:00\./);
});
