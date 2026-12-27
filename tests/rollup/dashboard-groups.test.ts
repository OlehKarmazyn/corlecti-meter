import assert from "node:assert/strict";
import { test } from "node:test";
import { groupRows } from "../../src/rollup/view.js";
import { dashboardGroups } from "../../src/sinks/dashboard/web/view.js";
import { period, row } from "../sinks/fixtures.js";

test("groups by project with cost, requests, prompts and the four token kinds, most expensive first", () => {
  const groups = dashboardGroups(
    period({
      rows: [
        row({
          project: "alpha",
          model: "m1",
          cost_usd: 1.5,
          requests: 3,
          input: 1,
          output: 2,
          cache_read: 3,
          cache_write: 4,
        }),
        row({
          project: "alpha",
          model: "m2",
          cost_usd: 0.25,
          requests: 2,
          input: 10,
          output: 20,
          cache_read: 30,
          cache_write: 40,
        }),
        row({
          project: "beta",
          model: "m1",
          cost_usd: 9,
          requests: 1,
          input: 5,
          output: 5,
          cache_read: 5,
          cache_write: 5,
        }),
      ],
    }),
    "project",
    new Map([["alpha", 7]]),
  );
  assert.deepEqual(groups, [
    { name: "beta", cost: 9, requests: 1, prompts: 0, input: 5, output: 5, cacheRead: 5, cacheWrite: 5 },
    {
      name: "alpha",
      cost: 1.75,
      requests: 5,
      prompts: 7,
      input: 11,
      output: 22,
      cacheRead: 33,
      cacheWrite: 44,
    },
  ]);
});

test("a project that has prompts but no rows is listed with its prompts and zeros", () => {
  const groups = dashboardGroups(
    period({ rows: [row({ project: "alpha", cost_usd: 2 })] }),
    "project",
    new Map([["quiet", 4]]),
  );
  assert.deepEqual(groups[1], {
    name: "quiet",
    cost: 0,
    requests: 0,
    prompts: 4,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
});

test("a group with no requests, no prompts and a cost of exactly 0 is not listed; a non-zero one stays", () => {
  const zero = dashboardGroups(
    period({
      rows: [
        row({ model: "claude-opus-5-5", cost_usd: 3, requests: 4 }),
        row({
          model: "unplaced",
          cost_usd: 0,
          requests: 0,
          input: 0,
          output: 0,
          cache_read: 0,
          cache_write: 0,
        }),
      ],
    }),
    "model",
  );
  assert.deepEqual(
    zero.map((g) => g.name),
    ["claude-opus-5-5"],
  );
  const placed = dashboardGroups(
    period({
      rows: [
        row({ model: "claude-opus-5-5", cost_usd: 3, requests: 4 }),
        row({
          model: "unplaced",
          cost_usd: 0.4,
          requests: 0,
          input: 0,
          output: 0,
          cache_read: 0,
          cache_write: 0,
        }),
      ],
    }),
    "model",
  );
  assert.deepEqual(
    placed.map((g) => g.name),
    ["claude-opus-5-5", "unplaced"],
  );
});

test("an unpriced group stays and its cost is null, never 0", () => {
  const groups = dashboardGroups(
    period({ rows: [row({ model: "mystery", cost_usd: null, requests: 2, unpriced_tokens: 900 })] }),
    "model",
  );
  assert.equal(groups[0]?.cost, null);
});

test("groupRows, which status.json uses, keeps its shape", () => {
  assert.deepEqual(
    groupRows(period({ rows: [row({ project: "alpha", cost_usd: 5, requests: 10 })] }), "project"),
    [{ name: "alpha", cost: 5, requests: 10 }],
  );
});

test("groups by model carry the prompts each model answered; prompts no request answered are a group of their own", () => {
  const groups = dashboardGroups(
    period({
      rows: [
        row({ model: "claude-opus-5-5", cost_usd: 3, requests: 4 }),
        row({ model: "claude-haiku-4-5", cost_usd: 1, requests: 2 }),
      ],
    }),
    "model",
    new Map([
      ["claude-opus-5-5", 6],
      ["", 2],
    ]),
  );
  assert.deepEqual(
    groups.map((g) => [g.name, g.cost, g.prompts, g.requests]),
    [
      ["claude-opus-5-5", 3, 6, 4],
      ["claude-haiku-4-5", 1, 0, 2],
      ["", 0, 2, 0],
    ],
  );
});
