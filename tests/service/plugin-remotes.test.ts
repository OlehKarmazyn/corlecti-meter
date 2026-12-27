import assert from "node:assert/strict";
import { test } from "node:test";
import { loadProgram } from "./plugin-program.js";

const RED = " | color=#C0473D,#E08C82";
const GREY = " | color=#7A7570,#837E75";
const program = loadProgram();

function menu(extra: Record<string, unknown>): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-10-09T22:30:00.000Z",
    timezone: "UTC",
    today: { cost_usd: 8 },
    last7: { cost_usd: 14 },
    last30: { cost_usd: 14 },
    lastIngestAt: "2026-10-09T22:00:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    warnings: [],
    ...extra,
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

test("a remote that was not reached gets a grey line with the time of its first failure; the title stays calm", () => {
  const lines = menu({ remotes: [{ label: "workstation", since: "2026-10-09T08:05:00.000Z" }] });
  assert.ok(lines.includes(`workstation: not reached since 9 Oct 08:05${GREY}`));
  assert.equal(lines[0]?.endsWith(RED), false);
});

test("without remotes in the file the menu has no remote line and the title is not red", () => {
  const lines = menu({});
  assert.equal(
    lines.some((line) => line.includes("not reached")),
    false,
  );
  assert.equal(lines[0]?.endsWith(RED), false);
});

test("an entry without a readable time is left out", () => {
  const lines = menu({ remotes: [{ label: "workstation", since: "soon" }] });
  assert.equal(
    lines.some((line) => line.includes("not reached")),
    false,
  );
});
