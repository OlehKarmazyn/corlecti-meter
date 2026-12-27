import assert from "node:assert/strict";
import { test } from "node:test";
import type { Slot } from "../../src/contract/dashboard.js";
import { cellOf } from "../../src/sinks/corlecti-map/table-publish.js";
import { decodeCell } from "../../src/sinks/dashboard/web/decode.js";
import { NEEDS } from "../../src/sinks/dashboard/web/needs.js";
import { type ColumnSpec, TABLE_SPECS_FOR_TEST, type TableSlot } from "./web-specs.js";

// what the page has of its own beside the publisher, pinned to the publisher over literal inputs

// the two slot type names are the same set (a mismatch is a compile error here)
const sameSlots: Slot = "usage" as TableSlot;
const sameTableSlots: TableSlot = sameSlots;

test("the web slot names are the publisher's slot names", () => {
  assert.equal(sameTableSlots, "usage");
});

test("every need is in the frozen spec with the same type, and required plus optional is the whole spec", () => {
  for (const slot of Object.keys(TABLE_SPECS_FOR_TEST) as TableSlot[]) {
    const spec = TABLE_SPECS_FOR_TEST[slot];
    const needs = NEEDS[slot];
    assert.ok(needs !== undefined, slot);
    const wanted = [...needs.required, ...needs.optional];
    assert.deepEqual(
      wanted.map((n) => n.id).sort(),
      spec.map((c) => c.id).sort(),
      `${slot}: the same columns`,
    );
    for (const need of wanted) {
      assert.equal(need.type, spec.find((c) => c.id === need.id)?.type, `${slot}.${need.id}`);
    }
  }
});

test("the optional columns are exactly the ones appended after their table first shipped", () => {
  assert.deepEqual(
    Object.fromEntries(
      (Object.keys(NEEDS) as Slot[]).map((slot) => [slot, NEEDS[slot].optional.map((n) => n.id)]),
    ),
    {
      usage: [],
      activity: ["sessions"],
      prompts: [],
      hours: [],
      limits: [
        "plan",
        "delta_pct",
        "pace_pct",
        "staleness_h",
        "first_reading_at",
        "plan_origin",
        "level_pct",
        "granted_pct",
      ],
      limitsNow: ["plan_origin"],
      limitCurve: ["granted_pct"],
    },
  );
});

const CELLS: [unknown, ColumnSpec["type"]][] = [
  [null, "integer"],
  [5, "integer"],
  [5.5, "integer"],
  ["12", "integer"],
  ["-12", "integer"],
  ["1.5", "integer"],
  ["abc", "integer"],
  [2 ** 60, "integer"],
  ["9007199254740993", "integer"],
  [true, "boolean"],
  ["true", "boolean"],
  [1.5, "number"],
  [Number.NaN, "number"],
  [Number.POSITIVE_INFINITY, "number"],
  ["1.5", "number"],
  ["x", "text"],
  [5, "text"],
  ["2026-10-09", "date"],
  [7, "date"],
  [null, "datetime"],
  ["2026-10-09T10:00:00.000Z", "datetime"],
  ["100", "money"],
  [100, "money"],
  [undefined, "text"],
  [{}, "text"],
];

test("decodeCell gives what the publisher's cellOf gives, over 25 inputs and every type", () => {
  for (const [raw, type] of CELLS) {
    const spec: ColumnSpec =
      type === "money"
        ? { id: "c", name: "C", type: "money", currency: "USD" }
        : { id: "c", name: "C", type };
    assert.equal(decodeCell(raw, type), cellOf(raw, spec), `${String(raw)} as ${type}`);
  }
});
