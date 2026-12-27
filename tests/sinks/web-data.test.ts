import assert from "node:assert/strict";
import { test } from "node:test";
import { DASHBOARD_SCHEMA, emptyData } from "../../src/sinks/dashboard/web/data.js";
import { model } from "../../src/sinks/dashboard/web/model.js";

test("the schema name is corlecti-meter/dashboard@1", () => {
  assert.equal(DASHBOARD_SCHEMA, "corlecti-meter/dashboard@1");
});

test("empty data has no row in any slot, nothing read, and models to one empty day with unknown costs", () => {
  const data = emptyData("Europe/Warsaw", "2026-10-09");
  assert.deepEqual(data, {
    schema: "corlecti-meter/dashboard@1",
    tz: "Europe/Warsaw",
    today: "2026-10-09",
    asOf: { source: "board", at: null },
    usage: [],
    skipped: {},
    refused: {},
  });
  const page = model(data);
  assert.equal(page.days.length, 1);
  assert.equal(page.days[0]?.period.totals.cost_usd, null);
});
