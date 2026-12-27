import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUsage } from "../../src/sources/limits/index.js";

// Scoped weekly limits from the answer's `limits` list (a model's own weekly limit, such as Fable's). Unofficial, so read
// softly like the breakdown: a bad entry is skipped and counted, never a failure of the answer.

const MAIN = {
  five_hour: { utilization: 12, resets_at: "2026-12-19T15:00:00+00:00" },
  seven_day: { utilization: 34, resets_at: "2026-12-23T20:00:00+00:00" },
};

test("scoped: the recorded limits list gives seven_day_fable at its precise percent; weekly_all is not read", () => {
  const parsed = parseUsage({
    ...MAIN,
    limits: [
      {
        kind: "weekly_all",
        group: "weekly",
        percent: 34,
        percent_precise: 34,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope: null,
        is_active: true,
      },
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 13,
        percent_precise: 12.2,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope: { model: { id: null, display_name: "Fable" }, surface: null },
        is_active: false,
        scope_key: "fable",
      },
    ],
  });
  assert.deepEqual(parsed.windows, [
    { window: "five_hour", utilization: 12, resetsAt: "2026-12-19T15:00:00.000Z" },
    { window: "seven_day", utilization: 34, resetsAt: "2026-12-23T20:00:00.000Z" },
    { window: "seven_day_fable", utilization: 12.2, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  assert.equal(parsed.scopedSkipped, 0);
  assert.equal(parsed.ignored, 0);
});

test("scoped: without percent_precise the percent is read", () => {
  const parsed = parseUsage({
    ...MAIN,
    limits: [
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 13,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope_key: "fable",
      },
    ],
  });
  assert.equal(parsed.windows.find((w) => w.window === "seven_day_fable")?.utilization, 13);
});

test("scoped: a bad entry is skipped and counted; the good one stays", () => {
  const parsed = parseUsage({
    ...MAIN,
    limits: [
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 13,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope_key: "Fable!",
      },
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 140,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope_key: "big",
      },
      { kind: "weekly_scoped", group: "weekly", percent: 10, resets_at: "soon", scope_key: "late" },
      "not an entry",
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 13,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope_key: "fable",
      },
    ],
  });
  assert.deepEqual(
    parsed.windows.map((w) => w.window),
    ["five_hour", "seven_day", "seven_day_fable"],
  );
  assert.equal(parsed.scopedSkipped, 4);
});

test("scoped: a limits value that is not a list is skipped, counted once; the main windows stay", () => {
  const parsed = parseUsage({ ...MAIN, limits: { kind: "weekly_scoped" } });
  assert.deepEqual(
    parsed.windows.map((w) => w.window),
    ["five_hour", "seven_day"],
  );
  assert.equal(parsed.scopedSkipped, 1);
});

test("scoped: a top-level window of the same name that is not null wins over the list's entry", () => {
  const parsed = parseUsage({
    ...MAIN,
    seven_day_opus: { utilization: 40, resets_at: "2026-12-23T20:00:00+00:00" },
    limits: [
      {
        kind: "weekly_scoped",
        group: "weekly",
        percent: 9,
        resets_at: "2026-12-23T20:00:00+00:00",
        scope_key: "opus",
      },
    ],
  });
  assert.deepEqual(
    parsed.windows.filter((w) => w.window === "seven_day_opus"),
    [{ window: "seven_day_opus", utilization: 40, resetsAt: "2026-12-23T20:00:00.000Z" }],
  );
  assert.equal(parsed.scopedSkipped, 0);
});

test("scoped: no limits list is no scoped window and nothing skipped", () => {
  const parsed = parseUsage(MAIN);
  assert.deepEqual(
    parsed.windows.map((w) => w.window),
    ["five_hour", "seven_day"],
  );
  assert.equal(parsed.scopedSkipped, 0);
});
