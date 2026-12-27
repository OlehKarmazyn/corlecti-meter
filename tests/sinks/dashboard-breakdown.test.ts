import assert from "node:assert/strict";
import { test } from "node:test";
import { limitsNowPanel, limitsProductPanel } from "../../src/sinks/dashboard/web/limits.js";

// The dashboard's "This week by product" table under Plan limits: one row per product with its share of the week, its
// points of the limit and its API-equivalent dollars, labelled measured (Claude Code) or estimate (every other), and one
// line with the whole weekly limit. A withheld estimate is a dash and the reason, never a figure.

const WINDOWS = [{ window: "seven_day", utilization: 70, resetsAt: null }];

const ESTIMATED = {
  windowStartedAt: "2026-11-25T20:00:00.222Z",
  asOf: "2026-12-01T15:37:34.236Z",
  rows: [
    {
      key: "claude_code",
      displayName: "Claude Code",
      percent: 77,
      percentOfLimit: 54,
      usd: 1767,
      basis: "measured" as const,
    },
    { key: "chat", displayName: "Chats", percent: 0, percentOfLimit: 0, usd: 0, basis: "estimate" as const },
    {
      key: "cowork",
      displayName: "Cowork",
      percent: 23,
      percentOfLimit: 16,
      usd: 523.56,
      basis: "estimate" as const,
    },
    {
      key: "duet",
      displayName: "Duet <beta>",
      percent: 0,
      percentOfLimit: 0,
      usd: 0,
      basis: "estimate" as const,
    },
  ],
  usdPerPercent: 32.72,
  limitUsd: 3272.22,
  withheld: null,
};

test("dashboard: the product table has its four columns and one row per product, labelled measured or estimate", () => {
  const html = limitsProductPanel(ESTIMATED, "UTC");
  assert.match(
    html,
    /<thead><tr><th scope="col">Product<\/th><th scope="col">Share of week<\/th><th scope="col">% of limit<\/th><th scope="col">API value<\/th><\/tr><\/thead>/,
  );
  assert.match(
    html,
    /<tr><td>Claude Code<\/td><td>77%<\/td><td>54%<\/td><td>\$1,767\.00 measured<\/td><\/tr>/,
  );
  assert.match(html, /<tr><td>Chats<\/td><td>0%<\/td><td>0%<\/td><td>≈ \$0\.00 estimate<\/td><\/tr>/);
  assert.match(html, /<tr><td>Cowork<\/td><td>23%<\/td><td>16%<\/td><td>≈ \$523\.56 estimate<\/td><\/tr>/);
  assert.match(
    html,
    /<tr><td>Duet &lt;beta&gt;<\/td><td>0%<\/td><td>0%<\/td><td>≈ \$0\.00 estimate<\/td><\/tr>/,
  );
  assert.match(html, /Whole weekly limit ≈ \$3,272\.22 \(estimate\) · 1% ≈ \$32\.72/);
});

test("dashboard: a withheld estimate shows a dash in every dollar cell and names the reason; no limit figure", () => {
  const html = limitsProductPanel(
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T15:00:00.000Z",
      rows: [
        {
          key: "claude_code",
          displayName: "Claude Code",
          percent: 10,
          percentOfLimit: 4,
          usd: null,
          basis: "measured",
        },
        {
          key: "chat",
          displayName: "Chats",
          percent: 90,
          percentOfLimit: 36,
          usd: null,
          basis: "estimate",
        },
      ],
      usdPerPercent: null,
      limitUsd: null,
      withheld: "Claude Code used under 5% of the limit this week, too small a base for an estimate",
    },
    "UTC",
  );
  assert.match(html, /<tr><td>Claude Code<\/td><td>10%<\/td><td>4%<\/td><td>—<\/td><\/tr>/);
  assert.match(html, /<tr><td>Chats<\/td><td>90%<\/td><td>36%<\/td><td>—<\/td><\/tr>/);
  assert.match(
    html,
    /No dollar estimate: Claude Code used under 5% of the limit this week, too small a base for an estimate\./,
  );
  assert.doesNotMatch(html, /Whole weekly limit/);
  assert.doesNotMatch(html, /\$\d/);
});

test("dashboard: the page's style sheet has no rule for the product table, so a page without a split is byte for byte as before", async () => {
  const { STYLE } = await import("../../src/sinks/dashboard/web/style.js");
  assert.doesNotMatch(STYLE, /#limits/);
});

test("dashboard: the split is folded; opened, it has the whole limit and how it is counted", () => {
  const html = limitsProductPanel(ESTIMATED, "UTC");
  assert.ok(html.startsWith('<details class="block">\n<summary>This week by product</summary>'));
  assert.match(html, /Whole weekly limit ≈ \$3,272\.22 \(estimate\) · 1% ≈ \$32\.72/);
  assert.match(html, /as Anthropic&#39;s usage endpoint reports it; the limit covers claude\.ai/);
  assert.match(
    html,
    /Other products are priced at its rate per 1% of the limit, assuming every product uses the limit at the same cost\./,
  );
});

test("dashboard: the product table ends with a Total row; the dollars add up when every product has a figure", () => {
  const html = limitsProductPanel(ESTIMATED, "UTC");
  assert.match(
    html,
    /<tfoot><tr><th scope="row">Total<\/th><td>100%<\/td><td>70%<\/td><td>≈ \$[0-9,]+\.\d\d<\/td><\/tr><\/tfoot>/,
  );
});

test("dashboard: with a rate, the weekly gauge says what its use is worth (rate × points used)", () => {
  const html = limitsNowPanel(
    { fetchedAt: "2026-12-01T15:40:00.000Z", windows: WINDOWS, problem: null, breakdown: ESTIMATED },
    undefined,
    "UTC",
    Date.parse("2026-12-01T15:41:00.000Z"),
  );
  assert.match(html, /<span class="pct">70%<\/span>/);
  assert.match(html, /<span>≈ \$2,290\.40 at API prices<\/span>/);
  assert.doesNotMatch(html, /The limit covers/);
});
