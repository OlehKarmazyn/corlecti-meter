import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { pricingTable, tableAsWritten } from "../../src/pricing/cost.js";
import { HOWTO_BODY, ROOT_BODY } from "../../src/sinks/corlecti-map/agent-doc.js";
import {
  assertPublishable,
  HOWTO_TITLE,
  LAYOUT_VERSION,
  monthKeyOfTitle,
  PRICING_TITLE,
  ROOT_TITLE,
  renderActivity,
  renderHowTo,
  renderPlaceholder,
  renderPricing,
  renderRoot,
  renderSummary,
  renderUsage,
  renderUsagePeriod,
  restrictProjects,
  SUMMARY_TITLE,
  slotOf,
  textHash,
} from "../../src/sinks/corlecti-map/layout.js";
import { day, period, row } from "./fixtures.js";

function fencedJson(content: string): Record<string, unknown> {
  const match = content.match(/```json\n([\s\S]*?)\n```/);
  assert.ok(match, "the block has a fenced json part");
  return JSON.parse(match[1] ?? "");
}

test("layout: titles are the addresses the board is found by", () => {
  assert.equal(ROOT_TITLE, "AI Usage — Corlecti Meter");
  assert.equal(SUMMARY_TITLE, "Summary");
  assert.equal(HOWTO_TITLE, "How agents read this map");
  assert.equal(PRICING_TITLE, "Pricing & basis");
  assert.equal(
    renderUsagePeriod(period({ kind: "today", period: "2026-10-09" })).title,
    "Today · 2026-10-09",
  );
  assert.equal(renderUsagePeriod(period({ kind: "last7", period: "2026-10-03" })).title, "Last 7 days");
  assert.equal(renderUsagePeriod(period({ kind: "last30", period: "2026-09-10" })).title, "Last 30 days");
  assert.equal(renderUsagePeriod(period({ kind: "month", period: "2026-11" })).title, "November 2026");
  assert.equal(renderUsage().title, "Usage");
  assert.equal(monthKeyOfTitle("November 2026"), "month:2026-11");
  assert.equal(monthKeyOfTitle("Nov 2026"), null);
  assert.equal(monthKeyOfTitle("Usage"), null);
});

test("layout: the caption carries total, tokens, requests and the top project", () => {
  const object = period({
    totals: {
      ...period().totals,
      cost_usd: 3210.5,
      requests: 9800,
      tokens: { input: 1, output: 6_100_000, cache_read: 8_100_000_000, cache_write: 120_000_000 },
    },
    rows: [
      row({ project: "small", cost_usd: 10 }),
      row({ project: "corlecti-map", model: "claude-opus-5-5", cost_usd: 1000.25 }),
      row({ project: "corlecti-map", model: "claude-haiku-4-5", cost_usd: 200 }),
    ],
  });
  assert.equal(
    renderUsagePeriod(object).metaDescription,
    "≈ $3,210.50 API · 8.2B tokens · 9,800 requests · top: corlecti-map",
  );
});

test("layout: costs carry thousands separators in caption and header, like tokens and requests", () => {
  const object = period({
    totals: { ...period().totals, cost_usd: 18216.24, requests: 9800 },
    rows: [row({ project: "alpha", cost_usd: 1234567.5 }), row({ project: "beta", cost_usd: 999.99 })],
  });
  const block = renderUsagePeriod(object);
  assert.match(block.metaDescription, /^≈ \$18,216\.24 API · /);
  assert.match(block.content, /\n≈ \$18,216\.24 API-equivalent · 9,800 requests/);
  assert.ok(!/\$\d{4,}/.test(block.metaDescription + block.content), "no bare 4-digit cost");
});

test("layout: the layout version is 5, so the one-line headlines of version 4 are rewritten with their tables", () => {
  assert.equal(LAYOUT_VERSION, "5");
});

test("layout: a null cost reads n/a in caption and header, never $0; unpriced tokens are shown", () => {
  const object = period({
    totals: { ...period().totals, cost_usd: null, cost_logged_usd: null, unpriced_tokens: 1000 },
    rows: [
      row({
        project: "alpha",
        model: "mystery-model",
        cost_usd: null,
        cost_logged_usd: null,
        unpriced_tokens: 1000,
      }),
    ],
  });
  const block = renderUsagePeriod(object);
  assert.match(block.metaDescription, /^≈ n\/a API · /);
  assert.ok(!block.metaDescription.includes("top:"), "no top project when nothing is priced");
  assert.match(block.content, /\n≈ n\/a API-equivalent · /);
  assert.match(block.content, / · 1,000 unpriced tokens\n/);
  assert.ok(!/\$0\b/.test(block.metaDescription + block.content), "no $0");
});

test("layout: a period is a title, a figures line, the table by project and the largest rows: no json, no clock", () => {
  const object = period({ kind: "last7", period: "2026-10-03" });
  const { content } = renderUsagePeriod(object);
  assert.equal(
    content,
    "# Last 7 days\n≈ $5.00 API-equivalent · 10 requests · 3 prompts · 1.0K tokens · cost basis cc_allocated\n\n## By project\n\n| Project | Requests | API cost | Input | Output | Cache read | Cache write |\n|---|---:|---:|---:|---:|---:|---:|\n| alpha | 10 | $5.00 | 100 | 200 | 300 | 400 |\n\n## Largest rows (project × model)\n\n| Project | Model | Requests | API cost | Input | Output | Cache read | Cache write |\n|---|---|---:|---:|---:|---:|---:|---:|\n| alpha | claude-opus-5-5 | 10 | $5.00 | 100 | 200 | 300 | 400 |\n\nEvery day, project and model is in the tables `Usage by day` and `Activity by day` on this board.\n",
  );
  assert.equal(renderUsagePeriod({ ...object, generated_at: "2031-01-01T00:00:00.000Z" }).content, content);
});

test("layout: the largest rows stop at ten, sorted by cost, and name the table that holds the rest", () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    row({ model: `model-${String(i).padStart(2, "0")}`, cost_usd: i }),
  );
  const { content } = renderUsagePeriod(period({ rows }));
  const largest = content.split("## Largest rows")[1] ?? "";
  assert.match(largest, /\| alpha \| model-11 \| 10 \| \$11\.00 \|/);
  assert.ok(!largest.includes("model-01"), "the two cheapest rows are left out");
  assert.match(content, /_2 more rows in `Usage by day`\._/);
  const eleven = renderUsagePeriod(period({ rows: rows.slice(1) })).content;
  assert.match(eleven, /_1 more row in `Usage by day`\._/);
});

test("layout: Activity lists prompts, requests and active days per month, the newest month first", () => {
  const block = renderActivity({
    schema: "corlecti-meter/period@1",
    period: "2026-09",
    kind: "activity",
    tz: "UTC",
    days: [
      { date: "2026-09-29", prompts: 4, requests: 0 },
      { date: "2026-09-30", prompts: 0, requests: 2 },
      { date: "2026-10-01", prompts: 1500, requests: 30 },
    ],
    generated_at: "2026-10-09T12:00:00.000Z",
  });
  assert.equal(block.title, "Activity since September 2026");
  assert.equal(block.metaDescription, "1,504 prompts on 2 active days since September 2026");
  assert.equal(
    block.content,
    "# Activity since September 2026\n1,504 prompts on 2 active days · 32 requests\n\n| Month | Prompts | Requests | Active days |\n|---|---:|---:|---:|\n| 2026-10 | 1,500 | 30 | 1 |\n| 2026-09 | 4 | 2 | 1 |\n\nEvery day is in the table `Activity by day` on this board.\n",
  );
});

test("layout: a headline of a restricted period never names a hidden project, and `other` is never the top", () => {
  const object = period({
    rows: [
      row({ project: "alpha", cost_usd: 4 }),
      row({ project: "secret-name", cost_usd: 30 }),
      row({ project: "hidden-two", cost_usd: 20 }),
    ],
    days: [
      day("2026-10-01", [
        row({ project: "alpha", cost_usd: 4 }),
        row({ project: "secret-name", cost_usd: 30 }),
        row({ project: "hidden-two", cost_usd: 20 }),
      ]),
    ],
  });
  const block = renderUsagePeriod(restrictProjects(object, ["alpha"]) as PeriodObject);
  assert.ok(!(block.metaDescription + block.content).includes("secret-name"));
  assert.ok(!(block.metaDescription + block.content).includes("hidden-two"));
  assert.match(block.metaDescription, /top: alpha$/);
});

test("layout: an empty period is a figures line of zeros and no table", () => {
  const object = period({
    totals: {
      ...period().totals,
      cost_usd: 0,
      requests: 0,
      prompts: 0,
      tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    },
    rows: [],
    days: [],
  });
  const lines = renderUsagePeriod(object).content.split("\n");
  assert.equal(
    lines[1],
    "≈ $0.00 API-equivalent · 0 requests · 0 prompts · 0 tokens · cost basis cc_allocated",
  );
  assert.equal(lines[3], "_No usage rows in this period._");
});

test("layout: the root and how-agents bodies are the embedded agent doc, verbatim", () => {
  assert.equal(renderRoot().title, ROOT_TITLE);
  assert.equal(renderRoot().content, ROOT_BODY);
  assert.equal(renderHowTo().title, HOWTO_TITLE);
  assert.equal(renderHowTo().content, HOWTO_BODY);
});

test("layout: summary names Usage and the tables, and the placeholder says the first publish fills it", () => {
  assert.equal(renderSummary().title, "Summary");
  assert.match(renderSummary().content, /under `Usage`/);
  assert.match(renderSummary().content, /`Usage by day` and `Activity by day`/);
  assert.equal(renderPlaceholder("Last 7 days").title, "Last 7 days");
  assert.equal(
    renderPlaceholder("Today").content,
    "No usage published yet. `meter publish` fills this block.\n",
  );
});

test("layout: pricing & basis is rendered from the embedded price table", () => {
  const table = pricingTable();
  const block = renderPricing(table);
  assert.equal(block.title, "Pricing & basis");
  assert.equal(
    block.metaDescription,
    `price table ${table.version} · ${Object.keys(table.models).length} models`,
  );
  for (const model of Object.keys(table.models)) assert.ok(block.content.includes(model), model);
  assert.match(block.content, /cc_allocated/);
  assert.match(block.content, /logged_calibrated/);
  assert.deepEqual(fencedJson(block.content), JSON.parse(JSON.stringify(tableAsWritten(table))));
});

test("layout: slots put the rolling views and the guides under Summary, months under Usage, newest first", () => {
  assert.deepEqual(slotOf("root"), {
    parent: null,
    depth: 0,
    order: 0,
    role: "root",
    titlePrefix: null,
    placeholderTitle: null,
    width: 400,
  });
  assert.equal(slotOf("summary").parent, "root");
  for (const key of ["today", "last7", "last30", "howto", "pricing"]) {
    assert.equal(slotOf(key).parent, "summary", key);
    assert.equal(slotOf(key).depth, 2, key);
  }
  assert.equal(slotOf("today").titlePrefix, "Today · ");
  assert.equal(slotOf("today").placeholderTitle, "Today");
  assert.equal(slotOf("usage").parent, "root");
  assert.equal(slotOf("activity").parent, "root");
  assert.equal(slotOf("activity").titlePrefix, "Activity since ");
  assert.equal(slotOf("activity").placeholderTitle, "Activity");
  assert.equal(slotOf("month:2026-10").parent, "usage");
  assert.equal(slotOf("month:2026-10").depth, 2);
  assert.ok(slotOf("month:2026-11").order < slotOf("month:2026-10").order, "a newer month sorts first");
  assert.ok(slotOf("month:2027-01").order < slotOf("month:2026-12").order, "across a year too");
  for (const key of ["month:2026-13", "nonsense"]) {
    assert.throws(() => slotOf(key), /unknown slot/, key);
  }
});

test("layout: the text hash follows the text and includes the layout version", () => {
  assert.equal(textHash("x"), textHash("x"));
  assert.notEqual(textHash("x"), textHash("y"));
  assert.notEqual(
    textHash("x"),
    createHash("sha256").update("x").digest("hex"),
    "salted with LAYOUT_VERSION",
  );
});

test("layout: an allowlist folds other projects into other, in rows and in day rows, before the hash", () => {
  const object = period({
    rows: [
      row({ project: "alpha", model: "m1", requests: 1, cost_usd: 1 }),
      row({ project: "secret-one", model: "m1", requests: 2, cost_usd: 2 }),
      row({ project: "secret-two", model: "m1", requests: 4, cost_usd: null }),
    ],
    days: [
      day("2026-10-01", [
        row({ project: "alpha", model: "m1", requests: 1, cost_usd: 1 }),
        row({ project: "secret-one", model: "m1", requests: 2, cost_usd: 2 }),
        row({ project: "other", model: "other", requests: 3, cost_usd: 3 }),
      ]),
    ],
    warnings: ['display name "secret-one" is shared by 2 projects; their usage is summed', "period is large"],
  });
  const kept = restrictProjects(object, ["alpha"]) as PeriodObject;
  assert.deepEqual(
    kept.rows.map((r) => [r.project, r.model, r.requests, r.cost_usd]),
    [
      ["alpha", "m1", 1, 1],
      ["other", "m1", 6, 2],
    ],
  );
  assert.deepEqual(
    kept.days[0]?.rows.map((r) => [r.project, r.model, r.requests, r.cost_usd]),
    [
      ["alpha", "m1", 1, 1],
      ["other", "m1", 2, 2],
      ["other", "other", 3, 3],
    ],
  );
  assert.deepEqual(kept.warnings, ["period is large"]);
  assert.ok(!JSON.stringify(kept).includes("secret"));
  assert.equal(restrictProjects(object, "all"), object);
});

test("layout: publishing refuses an unknown schema, a path in a project name, a mismatched kind and an unknown key", () => {
  const good = { key: "today", object: period({ kind: "today", period: "2026-10-09" }) };
  assert.doesNotThrow(() => assertPublishable([good]));
  const unknown = {
    ...period({ kind: "today" }),
    schema: "corlecti-meter/period@2",
  } as unknown as PeriodObject;
  assert.throws(() => assertPublishable([{ key: "today", object: unknown }]), /schema/);
  assert.throws(
    () =>
      assertPublishable([
        { key: "last7", object: period({ kind: "last7", rows: [row({ project: "/Users/you/repo" })] }) },
      ]),
    /path/,
  );
  assert.throws(
    () =>
      assertPublishable([
        {
          key: "last30",
          object: period({
            kind: "last30",
            days: [day("2026-10-01", [row({ project: "-Users-you-repo" })])],
          }),
        },
      ]),
    /path/,
  );
  assert.throws(() => assertPublishable([{ key: "today", object: period({ kind: "month" }) }]), /kind/);
  assert.doesNotThrow(() => assertPublishable([{ key: "month:2026-10", object: period() }]));
  assert.throws(
    () => assertPublishable([{ key: "month:2026-10", object: period({ kind: "today" }) }]),
    /kind/,
  );
  assert.throws(() => assertPublishable([{ key: "activity", object: period() }]), /kind/);
  assert.throws(() => assertPublishable([{ key: "week:2026-41", object: period() }]), /unknown period key/);
  assert.throws(
    () =>
      assertPublishable([
        { key: "month:2026-10", object: period({ rows: [row({ project: "/Users/you/repo" })] }) },
      ]),
    /path/,
  );
});

test("layout: a project or model name cannot break its table row or become markup", () => {
  const { content } = renderUsagePeriod(
    period({
      kind: "last7",
      period: "2026-10-03",
      rows: [
        row({ project: "a\\|b", model: "claude-opus-5" }),
        row({ project: "[x](javascript:1)", model: "`<img>`" }),
      ],
    }),
  );
  assert.ok(content.includes("| a\\\\\\|b |"), content);
  assert.ok(content.includes("| \\[x\\](javascript:1) |"), content);
  assert.ok(content.includes("| \\`\\<img>\\` |"), content);
});
