import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { artifactPage } from "../../src/sinks/dashboard/artifact.js";
import { FONT_FACES } from "../../src/sinks/dashboard/fonts.js";
import { day, period } from "./fixtures.js";
import { type DashboardInput, renderDashboard } from "./page-input.js";

// The page carries its two typefaces: no server is asked for them, in the local page and in the artifact alike.

const BOARD = "00000000-0000-4000-8000-000000000001";

function input(): DashboardInput {
  const own = (kind: "day" | "last7" | "last30", label: string) => ({
    period: period({ kind, period: label, days: [day("2026-10-09")] }),
    prompts: new Map<string, number>(),
    modelPrompts: new Map<string, number>(),
  });
  return {
    days: [own("day", "2026-10-09")],
    last7: own("last7", "2026-10-03"),
    last30: own("last30", "2026-09-10"),
    months: [],
    generatedAt: "2026-10-09T12:00:00Z",
    lastIngestAt: "2026-10-09T11:30:00Z",
    tz: "UTC",
    host: "testhost",
  };
}

test("fonts: the embedded rules hold the files of fonts/ byte for byte", () => {
  const embedded = [...FONT_FACES.matchAll(/url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/g)].map((m) =>
    Buffer.from(m[1] as string, "base64"),
  );
  assert.equal(embedded.length, 2);
  assert.ok(embedded[0]?.equals(readFileSync("fonts/dm-sans-latin-wght-normal.woff2")));
  assert.ok(embedded[1]?.equals(readFileSync("fonts/jetbrains-mono-latin-wght-normal.woff2")));
});

test("fonts: both shells carry the two families in their style element, once, and never in the script", () => {
  for (const page of [renderDashboard(input()), artifactPage(BOARD)]) {
    const style = page.slice(page.indexOf("<style>"), page.indexOf("</style>"));
    assert.ok(style.includes("font-family:'DM Sans'"));
    assert.ok(style.includes("font-family:'JetBrains Mono'"));
    assert.equal(page.match(/@font-face/g)?.length, 2);
    assert.equal(page.match(/font\/woff2/g)?.length, 2);
  }
});

test("fonts: the local page's policy lets a font come from the page itself and from nowhere else", () => {
  const page = renderDashboard(input());
  assert.match(page, /http-equiv="Content-Security-Policy" content="[^"]*; img-src data:; font-src data:">/);
});

test("fonts: no serif is named, and the two families are the only ones named before the system's own", () => {
  const page = renderDashboard(input());
  assert.ok(!/Fraunces|Georgia/.test(page));
  assert.ok(page.includes("--ui:'DM Sans',system-ui,sans-serif"));
  assert.ok(page.includes("--mono:'JetBrains Mono',ui-monospace,Menlo,monospace"));
});

test("fonts: the notice names both projects with their copyright and holds the licence text", () => {
  const notice = readFileSync("THIRD_PARTY_NOTICES", "utf8");
  assert.ok(notice.includes("Copyright 2014 The DM Sans Project Authors"));
  assert.ok(notice.includes("Copyright 2020 The JetBrains Mono Project Authors"));
  assert.ok(notice.includes("SIL OPEN FONT LICENSE Version 1.1"));
});
