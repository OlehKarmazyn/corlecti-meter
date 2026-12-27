import assert from "node:assert/strict";
import { test } from "node:test";
import { carriedAt } from "../../src/rules/curve.js";

const HOURS = [0, 1, 2, 4, 5, 10, 49, 50, 166, 167];

test("carriedAt carries the highest reading forward, a grant lowers it, and nothing is known before the first", () => {
  const cases: [Parameters<typeof carriedAt>[0], (number | null)[]][] = [
    [[], [null, null, null, null, null, null, null, null, null, null]],
    [[{ hour: 0, pct: 3 }], [3, 3, 3, 3, 3, 3, 3, 3, 3, 3]],
    [
      [
        { hour: 2, pct: 12 },
        { hour: 5, pct: 8 },
        { hour: 50, pct: 30 },
      ],
      [null, null, 12, 12, 12, 12, 12, 30, 30, 30],
    ],
    [
      [
        { hour: 10, pct: 0 },
        { hour: 167, pct: 100 },
      ],
      [null, null, null, null, null, 0, 0, 0, 0, 100],
    ],
    [
      [
        { hour: 2, pct: 60 },
        { hour: 5, pct: 19, granted: 47 },
        { hour: 10, pct: 20 },
        { hour: 50, pct: 34 },
      ],
      [null, null, 60, 60, 19, 20, 20, 34, 34, 34],
    ],
  ];
  for (const [curve, expected] of cases) {
    assert.deepEqual(
      HOURS.map((hour) => carriedAt(curve, hour)),
      expected,
      JSON.stringify(curve),
    );
  }
});
