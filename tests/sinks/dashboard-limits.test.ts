import assert from "node:assert/strict";
import { test } from "node:test";
import { limitsNowPanel } from "../../src/sinks/dashboard/web/limits.js";

const NOW = Date.parse("2026-12-01T12:30:00.000Z");

/** The gauges of the panel: the label, the figure, and the lines under the bar. */
function gauges(html: string): string[][] {
  return [...html.matchAll(/<div class="gauge[^>]*>(.*?)<\/small><\/div>/g)].map((m) =>
    (m[1] ?? "")
      .replace(/<div class="track">.*?<\/div>/, "")
      .split(/<\/span>/)
      .map((t) => t.replace(/<[^>]*>/g, ""))
      .filter((t) => t !== ""),
  );
}

test("dashboard: each window with its use and reset time, and the fetch time", () => {
  const html = limitsNowPanel(
    {
      fetchedAt: "2026-12-01T12:00:00.000Z",
      windows: [
        { window: "five_hour", utilization: 12.4, resetsAt: "2026-12-01T15:00:00.000Z" },
        { window: "seven_day", utilization: 63, resetsAt: null },
      ],
      problem: null,
    },
    undefined,
    "UTC",
    NOW,
  );
  // the weekly one first; the 5-hour one also has the line that stands after its reset
  assert.deepEqual(gauges(html), [
    ["This week", "63%", "No reset time"],
    ["5-hour window", "12%", "Resets Tue 1 Dec, 15:00"],
    ["5-hour window", "–", "Reset since the last reading"],
  ]);
  assert.match(html, /Read <span data-on="2026-12-01">1 Dec,<\/span> 12:00/);
  assert.match(html, /The limit covers claude\.ai, Claude Code and every other channel\./);
  assert.doesNotMatch(html, /Not current/);
});

test("dashboard: a problem says the figures are not current, with its reason (escaped)", () => {
  const html = limitsNowPanel(
    {
      fetchedAt: "2026-12-01T10:00:00.000Z",
      windows: [{ window: "seven_day", utilization: 63, resetsAt: null }],
      problem: { reason: "HTTP <401>", since: "2026-12-01T11:00:00.000Z" },
    },
    undefined,
    "UTC",
    NOW,
  );
  assert.match(
    html,
    /Not current: HTTP &lt;401&gt; since [^<]*11:00[^<]*\. The figures below are the last good ones\./,
  );
});

test("dashboard: no figures yet says so", () => {
  const html = limitsNowPanel({ fetchedAt: null, windows: [], problem: null }, undefined, "UTC", NOW);
  assert.match(html, /There is <em>no weekly reading<\/em> yet/);
  assert.doesNotMatch(html, /%/);
});

test("dashboard: a reset time is shown rounded to the nearest minute (19:59:59.589Z in Warsaw is 21:00, as claude.ai shows it)", () => {
  const html = limitsNowPanel(
    {
      fetchedAt: "2026-12-01T15:51:32.000Z",
      windows: [
        { window: "five_hour", utilization: 12, resetsAt: "2026-12-01T19:59:29.000Z" },
        { window: "seven_day", utilization: 70, resetsAt: "2026-12-02T19:59:59.589Z" },
      ],
      problem: null,
    },
    undefined,
    "Europe/Warsaw",
    NOW,
  );
  assert.deepEqual(
    gauges(html).map((g) => [g[0], g[2]]),
    [
      ["This week", "Resets Wed 2 Dec, 21:00"],
      ["This week", undefined],
      ["5-hour window", "Resets Tue 1 Dec, 20:59"],
      ["5-hour window", undefined],
    ].map(([label, text]) => [label, text ?? "Reset since the last reading"]),
  );
});

test("dashboard: another limit at 100% is named beside a weekly limit that lasts, until it opens again", () => {
  const html = limitsNowPanel(
    {
      fetchedAt: "2026-12-05T20:00:00.000Z",
      windows: [
        { window: "five_hour", utilization: 100, resetsAt: "2026-12-05T22:00:00.000Z" },
        { window: "seven_day", utilization: 20, resetsAt: "2026-12-09T20:00:00.000Z" },
        { window: "seven_day_opus", utilization: 100, resetsAt: "2026-12-09T20:00:00.000Z" },
        { window: "seven_day_sonnet", utilization: 99.6, resetsAt: "2026-12-09T20:00:00.000Z" },
      ],
      problem: null,
    },
    undefined,
    "UTC",
    Date.parse("2026-12-05T20:10:00.000Z"),
  );
  assert.deepEqual(
    [...html.matchAll(/<p class="also"([^>]*)>(.*?)<\/p>/g)].map((m) => [m[2], m[1]?.trim()]),
    [
      [
        "<b>The 5-hour limit is used up.</b> It opens again on Sat 5 Dec, 22:00.",
        'data-before="2026-12-05T22:00:00.000Z"',
      ],
      [
        "<b>The weekly limit of Opus is used up.</b> It opens again on Wed 9 Dec, 20:00.",
        'data-before="2026-12-09T20:00:00.000Z"',
      ],
    ],
  );
  // 99.6% is not 100%, in the gauge as in the sentence
  assert.deepEqual(
    gauges(html)
      .filter((g) => g[0] === "This week · Sonnet")
      .map((g) => g[1]),
    ["99%", "–"],
  );
});

test("dashboard: a scoped weekly window is labelled This week · its scope; any other unknown window by its key", () => {
  const html = limitsNowPanel(
    {
      fetchedAt: "2026-12-19T12:00:00.000Z",
      windows: [
        { window: "seven_day_fable", utilization: 12.2, resetsAt: null },
        { window: "seven_day_deep_think", utilization: 3, resetsAt: null },
        { window: "monthly", utilization: 5, resetsAt: null },
      ],
      problem: null,
    },
    undefined,
    "UTC",
    NOW,
  );
  assert.deepEqual(
    gauges(html).map((g) => g.slice(0, 2)),
    [
      ["This week · Fable", "12%"],
      ["This week · Deep think", "3%"],
      ["monthly", "5%"],
    ],
  );
});
