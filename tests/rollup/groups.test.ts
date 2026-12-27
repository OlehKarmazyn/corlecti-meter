import assert from "node:assert/strict";
import { test } from "node:test";
import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { groupOf, nameRoots, projectNames } from "../../src/rollup/names.js";
import { type RollupInputs, rollup } from "../../src/rollup/rollup.js";

test("groups: a folder prefix names the folder itself", () => {
  const names = projectNames(["/x/Map/app"], [], { aliases: {}, groups: { CorlectiMap: ["/x/Map/app"] } });
  assert.equal(names.get("/x/Map/app"), "CorlectiMap");
});

test("groups: a folder prefix names a folder under it", () => {
  const names = projectNames(["/x/Map/app/sub"], [], {
    aliases: {},
    groups: { CorlectiMap: ["/x/Map/app"] },
  });
  assert.equal(names.get("/x/Map/app/sub"), "CorlectiMap");
});

test("groups: a folder prefix does not catch a sibling that only starts with its text", () => {
  const names = projectNames(["/x/Map/app-x"], [], { aliases: {}, groups: { CorlectiMap: ["/x/Map/app"] } });
  assert.equal(names.get("/x/Map/app-x"), "app-x");
});

test("groups: a trailing * prefix catches a sibling that starts with its text", () => {
  const names = projectNames(["/x/Map/app-x"], [], { aliases: {}, groups: { CorlectiMap: ["/x/Map/app*"] } });
  assert.equal(names.get("/x/Map/app-x"), "CorlectiMap");
});

test("groups: /x/Meter* names a worktree /x/Meter-om-03", () => {
  const names = projectNames(["/x/Meter-om-03"], [], { aliases: {}, groups: { Meter: ["/x/Meter*"] } });
  assert.equal(names.get("/x/Meter-om-03"), "Meter");
});

test("groups: the longest matching literal wins (/x/Map/app over /x/Map*)", () => {
  const naming = { aliases: {}, groups: { Everything: ["/x/Map*"], App: ["/x/Map/app"] } };
  const names = projectNames(["/x/Map/app/src", "/x/Map/landing"], [], naming);
  assert.equal(names.get("/x/Map/app/src"), "App");
  assert.equal(names.get("/x/Map/landing"), "Everything");
});

test("groups: an exact alias beats a matching prefix and leaves the root outside the group", () => {
  const naming = { aliases: { "/x/Map/app": "MapApp" }, groups: { CorlectiMap: ["/x/Map*"] } };
  const named = nameRoots(["/x/Map/app"], [], naming).get("/x/Map/app");
  assert.deepEqual(named, { name: "MapApp", group: null, prefix: null, ungrouped: "MapApp" });
});

test("groups: a slug root is matched by its most frequent full cwd", () => {
  const named = nameRoots(
    ["-x-Map-app-fix"],
    [
      { root: "-x-Map-app-fix", cwd: "/x/Map/app-fix", count: 5 },
      { root: "-x-Map-app-fix", cwd: "/elsewhere/tool", count: 2 },
    ],
    { aliases: {}, groups: { CorlectiMap: ["/x/Map*"] } },
  ).get("-x-Map-app-fix");
  assert.deepEqual(named, {
    name: "CorlectiMap",
    group: "CorlectiMap",
    prefix: "/x/Map*",
    ungrouped: "app-fix",
  });
});

test("groups: a tie between full cwds of a slug root is broken alphabetically", () => {
  const names = projectNames(
    ["-slug"],
    [
      { root: "-slug", cwd: "/z/outside", count: 2 },
      { root: "-slug", cwd: "/a/inside", count: 2 },
    ],
    { aliases: {}, groups: { Inside: ["/a"] } },
  );
  assert.equal(names.get("-slug"), "Inside");
});

test("groups: a slug root follows the full-cwd tally where the basename tally disagrees", () => {
  // basename tally: app = 2 + 2 = 4 beats tool = 3; full-cwd tally: /y/tool = 3 beats /x/one/app = 2 and /x/two/app = 2
  const named = nameRoots(
    ["-slug"],
    [
      { root: "-slug", cwd: "/x/one/app", count: 2 },
      { root: "-slug", cwd: "/x/two/app", count: 2 },
      { root: "-slug", cwd: "/y/tool", count: 3 },
    ],
    { aliases: {}, groups: { Apps: ["/x"], Tools: ["/y"] } },
  ).get("-slug");
  assert.deepEqual(named, { name: "Tools", group: "Tools", prefix: "/y", ungrouped: "app" });
});

test("groups: a slug root with no cwd keeps its default name", () => {
  const named = nameRoots(["-x-Map-gone"], [], { aliases: {}, groups: { CorlectiMap: ["/x/Map*"] } }).get(
    "-x-Map-gone",
  );
  assert.equal(named?.group, null);
  assert.match(named?.name as string, /^project-[0-9a-f]{6}$/);
});

test("groups: ungrouped is the name the root gets under groups {}", () => {
  const named = nameRoots(["/x/Map/app"], [], { aliases: {}, groups: { CorlectiMap: ["/x/Map/app"] } }).get(
    "/x/Map/app",
  );
  const bare = projectNames(["/x/Map/app"], [], { aliases: {}, groups: {} }).get("/x/Map/app");
  assert.equal(named?.ungrouped, "app");
  assert.equal(bare, "app");
});

test("groups: a trailing / on the root or the prefix changes nothing", () => {
  assert.deepEqual(groupOf("/x/Map/app/", { CorlectiMap: ["/x/Map/app"] }), {
    group: "CorlectiMap",
    prefix: "/x/Map/app",
  });
  assert.deepEqual(groupOf("/x/Map/app", { CorlectiMap: ["/x/Map/app/"] }), {
    group: "CorlectiMap",
    prefix: "/x/Map/app/",
  });
  assert.equal(groupOf("/x/Map/app-x", { CorlectiMap: ["/x/Map/app/"] }), null);
});

test("groups: the home directory under a prefix takes the group name", () => {
  const names = projectNames(
    ["/Users/you"],
    [],
    { aliases: {}, groups: { Mine: ["/Users*"] } },
    "/Users/you",
  );
  assert.equal(names.get("/Users/you"), "Mine");
});

test("groups: a null root stays unknown", () => {
  const named = nameRoots([null], [], { aliases: {}, groups: { All: ["/*"] } }).get(null);
  assert.deepEqual(named, { name: "unknown", group: null, prefix: null, ungrouped: "unknown" });
});

const NOW = "2026-10-09T12:00:00.000Z";

function row(projectRoot: string): AllocatedRow {
  return {
    sessionId: "s1",
    day: "2026-10-09",
    projectRoot,
    model: "claude-opus-5-5",
    at: "",
    requests: 1,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
    costUsd: 1,
    costBasis: "cc_allocated",
    unpricedTokens: 0,
  };
}

function inputs(rows: AllocatedRow[]): RollupInputs {
  return {
    rows,
    requestMinutes: [],
    promptMinutes: [],
    rateLimitHits: [],
    projectCwds: [],
    calibration: {
      overall: null,
      window: { from: "2026-09-10T00:00:00.000Z", to: "2026-10-10T00:00:00.000Z" },
      byModel: {},
    },
    pricingVersion: "2026-10-08",
    firstDay: "2025-01-01",
  };
}

test("groups: two members of a group raise no shared-name warning", () => {
  const result = rollup(
    inputs([row("/x/Map/app"), row("/x/Map/landing")]),
    {
      kind: "month",
      period: "2026-10",
      tz: "UTC",
      host: "mbp",
      aliases: {},
      groups: { CorlectiMap: ["/x/Map"] },
    },
    { now: NOW },
  );
  assert.deepEqual(
    result.rows.map((r) => r.project),
    ["CorlectiMap"],
  );
  assert.deepEqual(
    (result.warnings ?? []).filter((w) => w.includes("is shared by")),
    [],
  );
});

test("groups: a member plus an outside root aliased to the group name keep the warning", () => {
  const result = rollup(
    inputs([row("/x/Map/app"), row("/y/other")]),
    {
      kind: "month",
      period: "2026-10",
      tz: "UTC",
      host: "mbp",
      aliases: { "/y/other": "CorlectiMap" },
      groups: { CorlectiMap: ["/x/Map"] },
    },
    { now: NOW },
  );
  assert.deepEqual(
    (result.warnings ?? []).filter((w) => w.includes("is shared by")),
    ['display name "CorlectiMap" is shared by 2 projects; their usage is summed'],
  );
});
