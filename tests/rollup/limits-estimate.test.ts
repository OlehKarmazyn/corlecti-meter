import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateBreakdown } from "../../src/rollup/limits.js";

// The API-equivalent dollars of the week's split: Claude Code's measured cost over the split's window, divided by Claude
// Code's points of the weekly limit, is the price of one point; every other product is an estimate at that price.
// Rounding: every dollar figure is rounded to the cent once, from the unrounded price of a point.

const SPLIT = {
  windowStartedAt: "2026-11-25T20:00:00.222Z",
  asOf: "2026-12-01T15:37:34.236Z",
  rows: [
    { key: "claude_code", displayName: "Claude Code", percent: 77, percentOfLimit: 54 },
    { key: "chat", displayName: "Chats", percent: 0, percentOfLimit: 0 },
    { key: "cowork", displayName: "Cowork", percent: 23, percentOfLimit: 16 },
    { key: "other", displayName: "Other", percent: 0, percentOfLimit: 0 },
  ],
};

test("estimate: Claude Code 54% at $1,767.00 is $32.72 per point; Cowork 16% ≈ $523.56; the limit ≈ $3,272.22", () => {
  const estimate = estimateBreakdown(SPLIT, {
    costUsd: 1767,
    firstRequestAt: "2026-10-01T08:00:00.000Z",
    unpricedTokens: 0,
  });
  assert.deepEqual(estimate, {
    windowStartedAt: "2026-11-25T20:00:00.222Z",
    asOf: "2026-12-01T15:37:34.236Z",
    rows: [
      {
        key: "claude_code",
        displayName: "Claude Code",
        percent: 77,
        percentOfLimit: 54,
        usd: 1767,
        basis: "measured",
      },
      { key: "chat", displayName: "Chats", percent: 0, percentOfLimit: 0, usd: 0, basis: "estimate" },
      {
        key: "cowork",
        displayName: "Cowork",
        percent: 23,
        percentOfLimit: 16,
        usd: 523.56,
        basis: "estimate",
      },
      { key: "other", displayName: "Other", percent: 0, percentOfLimit: 0, usd: 0, basis: "estimate" },
    ],
    usdPerPercent: 32.72,
    limitUsd: 3272.22,
    withheld: null,
  });
});

test("withheld: Claude Code at 4% of the limit is too small a base; no dollar anywhere, the reason named", () => {
  const estimate = estimateBreakdown(
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T15:00:00.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 10, percentOfLimit: 4 },
        { key: "chat", displayName: "Chats", percent: 90, percentOfLimit: 36 },
      ],
    },
    { costUsd: 120, firstRequestAt: "2026-10-01T08:00:00.000Z", unpricedTokens: 0 },
  );
  assert.equal(estimate.usdPerPercent, null);
  assert.equal(estimate.limitUsd, null);
  assert.deepEqual(
    estimate.rows.map((r) => r.usd),
    [null, null],
  );
  assert.equal(
    estimate.withheld,
    "Claude Code used under 5% of the limit this week, too small a base for an estimate",
  );
});

test("estimate: Claude Code at exactly 5% of the limit is enough", () => {
  const estimate = estimateBreakdown(
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T15:00:00.000Z",
      rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 5 }],
    },
    { costUsd: 150, firstRequestAt: "2026-10-01T08:00:00.000Z", unpricedTokens: 0 },
  );
  assert.equal(estimate.usdPerPercent, 30);
  assert.equal(estimate.limitUsd, 3000);
  assert.equal(estimate.withheld, null);
});

test("withheld: the meter's records start after the window began, so its cost is not the whole window", () => {
  const estimate = estimateBreakdown(SPLIT, {
    costUsd: 1767,
    firstRequestAt: "2026-11-26T09:00:00.000Z",
    unpricedTokens: 0,
  });
  assert.equal(estimate.usdPerPercent, null);
  assert.deepEqual(
    estimate.rows.map((r) => r.usd),
    [null, null, null, null],
  );
  assert.equal(estimate.withheld, "the meter's records start after this week's window began");
});

test("withheld: a store with no request at all has no coverage of the window", () => {
  const estimate = estimateBreakdown(SPLIT, { costUsd: 0, firstRequestAt: null, unpricedTokens: 0 });
  assert.equal(estimate.withheld, "the meter's records start after this week's window began");
});

test("withheld: tokens of a model without a price make the measured cost a floor, not a figure", () => {
  const estimate = estimateBreakdown(SPLIT, {
    costUsd: 1767,
    firstRequestAt: "2026-10-01T08:00:00.000Z",
    unpricedTokens: 5000,
  });
  assert.equal(estimate.usdPerPercent, null);
  assert.equal(estimate.withheld, "this week has tokens of a model without a price");
});

test("withheld: no Claude Code row in the split", () => {
  const estimate = estimateBreakdown(
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T15:00:00.000Z",
      rows: [{ key: "chat", displayName: "Chats", percent: 100, percentOfLimit: 40 }],
    },
    { costUsd: 0, firstRequestAt: "2026-10-01T08:00:00.000Z", unpricedTokens: 0 },
  );
  assert.equal(estimate.withheld, "the split has no Claude Code row");
  assert.deepEqual(
    estimate.rows.map((r) => r.usd),
    [null],
  );
});

test("withheld: no store, so no measured cost", () => {
  const estimate = estimateBreakdown(SPLIT, null);
  assert.equal(estimate.withheld, "no store, so no measured cost");
  assert.equal(estimate.limitUsd, null);
});

test("an unknown product key is kept with its name and priced like the others", () => {
  const estimate = estimateBreakdown(
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T15:00:00.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 60, percentOfLimit: 30 },
        { key: "duet", displayName: "Duet", percent: 40, percentOfLimit: 20 },
      ],
    },
    { costUsd: 900, firstRequestAt: "2026-10-01T08:00:00.000Z", unpricedTokens: 0 },
  );
  assert.deepEqual(estimate.rows[1], {
    key: "duet",
    displayName: "Duet",
    percent: 40,
    percentOfLimit: 20,
    usd: 600,
    basis: "estimate",
  });
  assert.equal(estimate.limitUsd, 3000);
});

test("withheld: the meter measured no Claude Code cost in the window though Claude Code used the limit", () => {
  const estimate = estimateBreakdown(SPLIT, {
    costUsd: 0,
    firstRequestAt: "2026-10-01T08:00:00.000Z",
    unpricedTokens: 0,
  });
  assert.equal(estimate.usdPerPercent, null);
  assert.deepEqual(
    estimate.rows.map((r) => r.usd),
    [null, null, null, null],
  );
  assert.equal(estimate.withheld, "the meter measured no Claude Code cost in this week's window");
});
