import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import type { StatusObject } from "../../src/contract/status.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { groupRows } from "../../src/rollup/view.js";
import { buildLocalData } from "../../src/sinks/dashboard/local.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { run, tempEnv } from "../cli/rollup-helpers.js";

test("the menu bar and the page show the same cost for today, 7 and 30 days, by project and by model", async () => {
  const env = tempEnv();
  const store = openStore(env.db);
  ensurePricingVersion(store);
  // 60 days to 9 October, each 1.4 cents of alpha and 2.24 cents of beta: 3.64 cents, 4 when the day is rounded (2 and 2)
  for (let i = 0; i < 60; i++) {
    const date = new Date(Date.parse("2026-10-09T10:00:00.000Z") - i * 86_400_000).toISOString();
    upsertRequests(store, [
      {
        tsUtc: date,
        tool: "claude_code",
        sessionId: `alpha-${i}`,
        model: "claude-opus-5-5",
        messageId: `msg-alpha-${i}`,
        requestKey: `req-alpha-${i}`,
        input: 3_500,
        output: 0,
        projectRoot: "/work/alpha",
      },
      {
        tsUtc: date,
        tool: "claude_code",
        sessionId: `beta-${i}`,
        model: "claude-opus-5-5",
        messageId: `msg-beta-${i}`,
        requestKey: `req-beta-${i}`,
        input: 5_600,
        output: 0,
        projectRoot: "/work/beta",
      },
    ]);
  }
  store.close();

  const written = await run(["status", "--dry-run", "--config", env.config, "--db", env.db], env);
  assert.equal(written.code, 0, written.err);
  const status = JSON.parse(written.out) as StatusObject;
  const reader = openReader(env.db);
  assert.ok(reader);
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const data = buildLocalData(reader, config, "2026-10-09T12:00:00.000Z", env.dir);
  reader.close();
  // the rows are written straight to the store, so the time of the last ingest run is given here
  const page = model({ ...data, asOf: { source: "ingest", at: "2026-10-09T12:00:00.000Z" } });
  const today = page.days[page.days.length - 1];
  assert.ok(today);

  assert.equal(today.period.totals.cost_usd, 0.04);
  assert.equal(page.last7.period.totals.cost_usd, 0.28);
  assert.equal(page.last30.period.totals.cost_usd, 1.2);
  assert.equal(status.today.cost_usd, 0.04);
  assert.equal(status.last7.cost_usd, 0.28);
  assert.equal(status.last30.cost_usd, 1.2);
  for (const [menu, window] of [
    [status.today, today],
    [status.last7, page.last7],
    [status.last30, page.last30],
  ] as const) {
    for (const [top, by] of [
      [menu.top_projects, "project"],
      [menu.top_models, "model"],
    ] as const) {
      assert.deepEqual(
        top?.map((g) => [g.name, g.cost_usd]),
        // the grouping the menu uses, over the page's own rows
        groupRows({ rows: window.period.rows } as Parameters<typeof groupRows>[0], by).map((g) => [
          g.name,
          g.cost,
        ]),
      );
    }
  }
  assert.deepEqual(
    status.last7.top_projects?.map((g) => [g.name, g.cost_usd]),
    [
      ["alpha", 0.14],
      ["beta", 0.14],
    ],
  );
  assert.equal(status.last7.trend?.previous_cost_usd, page.last7.period.trend.cost_usd);
});
