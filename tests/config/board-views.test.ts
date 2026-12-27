import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFile, defaultConfig } from "../../src/config/schema.js";
import { boardViews } from "../../src/config/settings.js";

// boardViews: what each board receives, as the code of `collectTables` decides it.

const HOME = "/home/test";

function config(file: unknown) {
  return applyFile(defaultConfig(HOME, "UTC"), file, HOME);
}

function item(view: ReturnType<typeof boardViews>[number], label: string) {
  const found = view.items.find((i) => i.label === label);
  assert.ok(found, label);
  return found;
}

test("board views: an all-projects board with everything on sends every table when limits are published", () => {
  const [view] = boardViews(
    config({ hostLabel: "mac", limits: { publish: true }, publish: [{ name: "work", boardId: "b-1" }] }),
  );
  assert.equal(view?.name, "work");
  assert.equal(view?.kind, "corlecti-map");
  assert.equal(view?.enabled, true);
  assert.equal(view?.projects, "all");
  assert.equal(view?.host, "mac");
  assert.deepEqual(
    view?.items.map((i) => [i.label, i.sent, i.why]),
    [
      ["Cost and tokens by day", true, null],
      ["Prompts by day", true, null],
      ["Requests by hour of day", true, null],
      ["Plan limits by week", true, null],
      ["Plan limits now", true, null],
      ["Plan limit by hour of week", true, null],
    ],
  );
});

test("board views: the first item has no key, the others carry full dotted keys", () => {
  const [view] = boardViews(config({ publish: [{ name: "work", boardId: "b-1" }] }));
  assert.deepEqual(
    view?.items.map((i) => i.key),
    [
      null,
      "publish.work.tables.prompts",
      "publish.work.tables.hours",
      "publish.work.tables.limits",
      "publish.work.tables.limitsNow",
      "publish.work.tables.limitCurve",
    ],
  );
  assert.equal(view?.items[0]?.on, null);
  assert.equal(view?.items[1]?.on, true);
});

test("board views: limits stay on this Mac without limits.publish, and the why says which switch", () => {
  const [view] = boardViews(config({ publish: [{ name: "work", boardId: "b-1" }] }));
  const limits = item(view as never, "Plan limits by week");
  assert.equal(limits.on, true);
  assert.equal(limits.sent, false);
  assert.equal(limits.why, 'Plan limits stay on this Mac: turn on "Send plan limits to boards".');
});

test("board views: limits.enabled off beats limits.publish off", () => {
  const [view] = boardViews(
    config({ limits: { enabled: false, publish: false }, publish: [{ name: "work", boardId: "b-1" }] }),
  );
  assert.equal(
    item(view as never, "Plan limits now").why,
    "Plan limits are not read (limits.enabled is off).",
  );
});

test("board views: a project-list board sends neither hours nor limits, though the switches are on", () => {
  const [view] = boardViews(
    config({
      limits: { publish: true },
      publish: [{ name: "public", boardId: "b-2", projects: ["a", "b"] }],
    }),
  );
  assert.deepEqual(view?.projects, ["a", "b"]);
  for (const label of [
    "Requests by hour of day",
    "Plan limits by week",
    "Plan limits now",
    "Plan limit by hour of week",
  ]) {
    const i = item(view as never, label);
    assert.equal(i.on, true, label);
    assert.equal(i.sent, false, label);
    assert.equal(i.why, "Only a board with all projects gets it.", label);
  }
  assert.equal(item(view as never, "Prompts by day").sent, true);
});

test("board views: a project-list board says the rest is counted as other on the first two items", () => {
  const [view] = boardViews(config({ publish: [{ name: "public", boardId: "b-2", projects: ["a"] }] }));
  assert.equal(
    item(view as never, "Cost and tokens by day").what,
    'Cost, tokens and requests per day, project and model: the core of the board. Projects outside the list are counted as "other".',
  );
  assert.ok(
    item(view as never, "Prompts by day").what.endsWith('Projects outside the list are counted as "other".'),
  );
  assert.ok(!item(view as never, "Requests by hour of day").what.includes("other"));
});

test("board views: an all-projects board does not mention other", () => {
  const [view] = boardViews(config({ publish: [{ name: "work", boardId: "b-1" }] }));
  assert.ok(!item(view as never, "Prompts by day").what.includes("other"));
});

test("board views: a switch that is off says Switched off.", () => {
  const [view] = boardViews(
    config({
      limits: { publish: true },
      publish: [{ name: "work", boardId: "b-1", tables: { prompts: false, limits: false } }],
    }),
  );
  const prompts = item(view as never, "Prompts by day");
  assert.equal(prompts.on, false);
  assert.equal(prompts.sent, false);
  assert.equal(prompts.why, "Switched off.");
  assert.equal(item(view as never, "Plan limits by week").why, "Switched off.");
  assert.equal(item(view as never, "Plan limits now").sent, true);
});

test("board views: byHour off holds the hours back and names it as the reason", () => {
  const [view] = boardViews(config({ publish: [{ name: "work", boardId: "b-1", byHour: false }] }));
  const hours = item(view as never, "Requests by hour of day");
  assert.equal(hours.on, true);
  assert.equal(hours.sent, false);
  assert.equal(hours.why, "Hours are off for this board (byHour is false).");
});

test("board views: tables.hours off says Switched off.", () => {
  const [view] = boardViews(
    config({ publish: [{ name: "work", boardId: "b-1", tables: { hours: false } }] }),
  );
  assert.equal(item(view as never, "Requests by hour of day").why, "Switched off.");
});

test("board views: byHour is no item of its own", () => {
  const [view] = boardViews(config({ publish: [{ name: "work", boardId: "b-1" }] }));
  assert.equal(
    view?.items.some((i) => i.key === "publish.work.byHour"),
    false,
  );
});

test("board views: a disabled board sends nothing, with the one reason", () => {
  const [view] = boardViews(config({ publish: [{ name: "work", boardId: "b-1", enabled: false }] }));
  assert.equal(view?.enabled, false);
  for (const i of view?.items ?? []) {
    assert.equal(i.sent, false, i.label);
    assert.equal(i.why, "Publishing to this board is off.", i.label);
  }
});

test("board views: the host is the target's own hostLabel, else the global one", () => {
  const views = boardViews(
    config({
      hostLabel: "mac",
      publish: [
        { name: "work", boardId: "b-1" },
        { name: "public", boardId: "b-2", hostLabel: "public" },
      ],
    }),
  );
  assert.deepEqual(
    views.map((v) => v.host),
    ["mac", "public"],
  );
});

test("board views: a file target is a folder", () => {
  const [view] = boardViews(config({ publish: [{ name: "file", kind: "file", dir: "~/export" }] }));
  assert.equal(view?.kind, "file");
});

test("board views: a target without a board id says board false and sends nothing", () => {
  const [view] = boardViews(config({}));
  assert.equal(view?.board, false);
  assert.deepEqual(
    view?.items.map((i) => [i.sent, i.why]),
    [
      [false, "No board is configured."],
      [false, "No board is configured."],
      [false, "No board is configured."],
      [false, "No board is configured."],
      [false, "No board is configured."],
      [false, "No board is configured."],
    ],
  );
});

test("board views: a target with a board, or a folder, has no board key", () => {
  const views = boardViews(
    config({
      publish: [
        { name: "work", boardId: "b-1" },
        { name: "file", kind: "file", dir: "~/export" },
      ],
    }),
  );
  assert.deepEqual(
    views.map((v) => "board" in v),
    [false, false],
  );
});
