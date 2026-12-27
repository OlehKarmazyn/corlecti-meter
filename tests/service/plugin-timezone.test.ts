import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProgram } from "./plugin-program.js";

// The spark line of 7 days anchors its slots on today's date in the meter's zone (`timezone` of status.json). This process
// runs on a Mac in Los Angeles; the meter's zone is Kyiv, where it is already the next day.
process.env.TZ = "America/Los_Angeles";

const SPARK = " | color=#7A7570,#837E75 font=Menlo";
const program = loadProgram();

function sparkLines(timezone: string | undefined): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-10-09T22:30:00.000Z",
    ...(timezone === undefined ? {} : { timezone }),
    today: { cost_usd: 8 },
    last7: {
      cost_usd: 14,
      daily: [
        { date: "2026-10-04", cost_usd: 1 },
        { date: "2026-10-05", cost_usd: 1 },
        { date: "2026-10-06", cost_usd: 1 },
        { date: "2026-10-07", cost_usd: 1 },
        { date: "2026-10-08", cost_usd: 1 },
        { date: "2026-10-09", cost_usd: 1 },
        { date: "2026-10-10", cost_usd: 8 },
      ],
    },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-10-09T22:00:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    warnings: [],
    display: {
      title: { metric: "cost", window: "today", second: null },
      windows: ["last7"],
      show: ["spark"],
      tokens: "output",
    },
  };
  const argv = [
    JSON.stringify(status),
    "2026-10-09T22:31:00Z",
    "501",
    "com.corlecti.meter",
    "10800",
    "1",
    "1",
    "/x/log",
  ];
  return program.run(argv).split("\n");
}

test("spark: the slots end at today's date in the meter's zone, not the Mac's", () => {
  assert.ok(sparkLines("Europe/Kyiv").includes(`▂▂▂▂▂▂█${SPARK}`));
});

test("spark: without a zone the slots end at the later of the Mac's date and the last day of daily", () => {
  assert.ok(sparkLines(undefined).includes(`▂▂▂▂▂▂█${SPARK}`));
});

test("spark: a zone the platform rejects falls back the same way", () => {
  assert.ok(sparkLines("Not/AZone").includes(`▂▂▂▂▂▂█${SPARK}`));
});
