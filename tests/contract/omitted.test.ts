import assert from "node:assert/strict";
import { test } from "node:test";
import { day, period, row } from "../sinks/fixtures.js";
import { loadSchema, validate } from "./validate.js";

function withoutDayRows(rows: unknown[] = []): unknown {
  const object = period({ days: [day("2026-10-01"), day("2026-10-02")] }) as unknown as Record<
    string,
    unknown
  >;
  return {
    ...object,
    days: (object.days as Record<string, unknown>[]).map(({ rows: _rows, ...rest }) => rest),
    ...(rows.length > 0 ? { omitted: rows } : {}),
  };
}

test("period@1: days without rows are valid when omitted names days[].rows", () => {
  assert.deepEqual(validate(loadSchema("period"), withoutDayRows(["days[].rows"])), []);
});

test("period@1: days without rows and without omitted are invalid", () => {
  const errors = validate(loadSchema("period"), withoutDayRows());
  assert.ok(
    errors.some((e) => /missing required "rows"/.test(e)),
    errors.join("; "),
  );
});

test("period@1: an omitted list that does not name days[].rows does not excuse missing day rows", () => {
  const errors = validate(loadSchema("period"), withoutDayRows(["something else"]));
  assert.ok(
    errors.some((e) => /missing required "rows"/.test(e)),
    errors.join("; "),
  );
});

test("period@1: omitted must be an array of strings", () => {
  const object = { ...(period() as unknown as Record<string, unknown>), omitted: [1] };
  assert.ok(validate(loadSchema("period"), object).length > 0);
  const text = { ...(period() as unknown as Record<string, unknown>), omitted: "days[].rows" };
  assert.ok(validate(loadSchema("period"), text).length > 0);
});

test("period@1: a complete object with day rows stays valid with or without omitted", () => {
  assert.deepEqual(validate(loadSchema("period"), period({ days: [day("2026-10-01", [row()])] })), []);
  const marked = { ...(period() as unknown as Record<string, unknown>), omitted: ["days[].rows"] };
  assert.deepEqual(validate(loadSchema("period"), marked), []);
});

test("validator: contains requires one array item to match", () => {
  const schema = { type: "array", contains: { const: "x" } };
  assert.deepEqual(validate(schema, ["a", "x"]), []);
  assert.equal(validate(schema, ["a"]).length, 1);
  assert.equal(validate(schema, []).length, 1);
});
