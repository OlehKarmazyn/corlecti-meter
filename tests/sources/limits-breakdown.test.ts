import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUsage } from "../../src/sources/limits/index.js";

// The week's split by product (`seven_day_breakdown`) beside the 7-day figure. Unofficial: a breakdown the parser does not
// understand is skipped and counted, never a failure of the answer (the 7-day figure is the module's contract).

test("breakdown: the recorded body gives the window, the as-of time and every product row", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: "2026-12-01T19:00:00+00:00" },
    seven_day: { utilization: 70, resets_at: "2026-12-02T20:00:00+00:00" },
    seven_day_breakdown: {
      as_of: "2026-12-01T15:37:34.236737+00:00",
      window_started_at: "2026-11-25T20:00:00.222491+00:00",
      rows: [
        { key: "claude_code", display_name: "Claude Code", percent: 77, percent_of_limit: 54 },
        { key: "chat", display_name: "Chats", percent: 0, percent_of_limit: 0 },
        { key: "cowork", display_name: "Cowork", percent: 23, percent_of_limit: 16 },
        { key: "other", display_name: "Other", percent: 0, percent_of_limit: 0 },
      ],
    },
  });
  assert.deepEqual(parsed.breakdown, {
    windowStartedAt: "2026-11-25T20:00:00.222Z",
    asOf: "2026-12-01T15:37:34.236Z",
    rows: [
      { key: "claude_code", displayName: "Claude Code", percent: 77, percentOfLimit: 54 },
      { key: "chat", displayName: "Chats", percent: 0, percentOfLimit: 0 },
      { key: "cowork", displayName: "Cowork", percent: 23, percentOfLimit: 16 },
      { key: "other", displayName: "Other", percent: 0, percentOfLimit: 0 },
    ],
  });
  assert.equal(parsed.breakdownSkipped, 0);
  assert.equal(parsed.ignored, 0);
});

test("breakdown: an answer without it has no breakdown, nothing skipped, the windows as before", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 63, resets_at: null },
  });
  assert.equal(parsed.breakdown, null);
  assert.equal(parsed.breakdownSkipped, 0);
  assert.deepEqual(parsed.windows, [
    { window: "five_hour", utilization: 12, resetsAt: null },
    { window: "seven_day", utilization: 63, resetsAt: null },
  ]);
});

test("breakdown: null is the same as absent", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 63, resets_at: null },
    seven_day_breakdown: null,
  });
  assert.equal(parsed.breakdown, null);
  assert.equal(parsed.breakdownSkipped, 0);
});

test("breakdown: a window start that is not a time skips the whole breakdown, counted once; the 7-day figure stays", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 70, resets_at: null },
    seven_day_breakdown: {
      as_of: "2026-12-01T15:37:34+00:00",
      window_started_at: "last tuesday",
      rows: [{ key: "claude_code", display_name: "Claude Code", percent: 77, percent_of_limit: 54 }],
    },
  });
  assert.equal(parsed.breakdown, null);
  assert.equal(parsed.breakdownSkipped, 1);
  assert.deepEqual(parsed.windows[1], { window: "seven_day", utilization: 70, resetsAt: null });
});

test("breakdown: rows that are not a list skip the whole breakdown, counted once", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 70, resets_at: null },
    seven_day_breakdown: {
      as_of: "2026-12-01T15:37:34+00:00",
      window_started_at: "2026-11-25T20:00:00+00:00",
      rows: { claude_code: 54 },
    },
  });
  assert.equal(parsed.breakdown, null);
  assert.equal(parsed.breakdownSkipped, 1);
});

test("breakdown: a breakdown that is a string skips it, counted once", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 70, resets_at: null },
    seven_day_breakdown: "soon",
  });
  assert.equal(parsed.breakdown, null);
  assert.equal(parsed.breakdownSkipped, 1);
});

test("breakdown: one malformed row is skipped and counted; the other rows stay", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 70, resets_at: null },
    seven_day_breakdown: {
      as_of: "2026-12-01T15:37:34+00:00",
      window_started_at: "2026-11-25T20:00:00+00:00",
      rows: [
        { key: "claude_code", display_name: "Claude Code", percent: 77, percent_of_limit: 54 },
        { key: "chat", display_name: "Chats", percent: "0", percent_of_limit: 0 },
        { key: "", display_name: "Nameless", percent: 1, percent_of_limit: 1 },
        { key: "cowork", display_name: "Cowork", percent: 23, percent_of_limit: -16 },
        null,
      ],
    },
  });
  assert.deepEqual(parsed.breakdown?.rows, [
    { key: "claude_code", displayName: "Claude Code", percent: 77, percentOfLimit: 54 },
  ]);
  assert.equal(parsed.breakdownSkipped, 4);
});

test("breakdown: an unknown product key is kept with its display name", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 70, resets_at: null },
    seven_day_breakdown: {
      as_of: "2026-12-01T15:37:34+00:00",
      window_started_at: "2026-11-25T20:00:00+00:00",
      rows: [
        { key: "claude_code", display_name: "Claude Code", percent: 60, percent_of_limit: 42 },
        { key: "duet", display_name: "Duet", percent: 40, percent_of_limit: 28 },
      ],
    },
  });
  assert.deepEqual(parsed.breakdown?.rows[1], {
    key: "duet",
    displayName: "Duet",
    percent: 40,
    percentOfLimit: 28,
  });
});

test("breakdown: a row without a display name shows its key", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12, resets_at: null },
    seven_day: { utilization: 70, resets_at: null },
    seven_day_breakdown: {
      as_of: "2026-12-01T15:37:34+00:00",
      window_started_at: "2026-11-25T20:00:00+00:00",
      rows: [{ key: "duet", percent: 40, percent_of_limit: 28 }],
    },
  });
  assert.deepEqual(parsed.breakdown?.rows, [
    { key: "duet", displayName: "duet", percent: 40, percentOfLimit: 28 },
  ]);
  assert.equal(parsed.breakdownSkipped, 0);
});
