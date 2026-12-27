import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSchema, validate } from "./validate.js";

// `settings` {tz, host, projects} is an optional, additive top-level field of period@1 (usage kinds and activity).

test("the period schema accepts an activity record with settings and one without", () => {
  const activity = {
    schema: "corlecti-meter/period@1",
    period: "2026-03",
    kind: "activity",
    tz: "UTC",
    days: [{ date: "2026-03-05", prompts: 3, requests: 5 }],
    generated_at: "2026-10-09T12:00:00.000Z",
  };
  assert.deepEqual(validate(loadSchema("period"), activity), []);
  assert.deepEqual(
    validate(loadSchema("period"), {
      ...activity,
      settings: { tz: "UTC", host: "studio", projects: "3fa91c0b7d2e" },
    }),
    [],
  );
});

test("the period schema rejects settings without projects, and a host that is not a string", () => {
  const activity = {
    schema: "corlecti-meter/period@1",
    period: "2026-03",
    kind: "activity",
    tz: "UTC",
    days: [{ date: "2026-03-05", prompts: 3, requests: 5 }],
    generated_at: "2026-10-09T12:00:00.000Z",
  };
  const missing = validate(loadSchema("period"), { ...activity, settings: { tz: "UTC", host: "studio" } });
  assert.ok(
    missing.some((e) => e.includes('"projects"')),
    missing.join("\n"),
  );
  const wrong = validate(loadSchema("period"), {
    ...activity,
    settings: { tz: "UTC", host: 7, projects: "3fa91c0b7d2e" },
  });
  assert.ok(wrong.length > 0);
});

test("the period schema describes settings for agents", () => {
  const schema = loadSchema("period") as { properties: { settings?: { description?: string } } };
  assert.match(schema.properties.settings?.description ?? "", /time zone/);
  assert.match(schema.properties.settings?.description ?? "", /host/);
});
