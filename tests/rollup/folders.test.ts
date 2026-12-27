import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { folderName, foldersByProject } from "../../src/rollup/folders.js";
import { periodFolders, rangeFolders } from "../../src/rollup/read.js";
import { localDay } from "../../src/rules/day.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { readCwdRows } from "../../src/store/rollup.js";

// The folder split: under one project name, one row per folder where the work happened. Cost is spread over the cwds of
// each allocated row by logged cost (the modelWeights rule), cents by largest remainder per project. Literals inline:
// 1 000 000 input tokens of claude-opus-5-5 cost $4.00; its cacheRead is $0.20 and its output $20 per million.

const NO_GROUPS = { aliases: {}, groups: {} };

// --- folderName -------------------------------------------------------------------------------------------------------

test("folders: folderName of a cwd under its absolute root is the root's own folder", () => {
  assert.equal(folderName("/x/Map/app", "/x/Map/app/src", undefined, null), "app");
});

test("folders: folderName of a live worktree beside the root is the worktree's folder", () => {
  assert.equal(folderName("/x/Map/app", "/x/Map/app-fix/src", undefined, null), "app-fix");
});

test("folders: folderName of a cwd outside the root's parent is the cwd's last segment", () => {
  assert.equal(folderName("/x/Map/app", "/elsewhere/wt", undefined, null), "wt");
});

test("folders: folderName of a null cwd is unknown", () => {
  assert.equal(folderName("/x/Map/app", null, undefined, null), "unknown");
});

test("folders: folderName of the home directory is home, never the user name", () => {
  assert.equal(folderName("/h/me", "/h/me/x", undefined, "/h/me"), "home");
});

test("folders: folderName of a slug root under a folder prefix is the top folder under the prefix", () => {
  const named = { name: "CorlectiMap", group: "CorlectiMap", prefix: "/x/Map", ungrouped: "landing" };
  assert.equal(folderName("-x-Map-landing", "/x/Map/landing/src", named, null), "landing");
});

test("folders: folderName of a slug root whose cwd equals its folder prefix is the prefix's last segment", () => {
  const named = { name: "CorlectiMap", group: "CorlectiMap", prefix: "/x/Map", ungrouped: "Map" };
  assert.equal(folderName("-x-Map", "/x/Map", named, null), "Map");
});

test("folders: folderName of a slug root under a star prefix is the segment holding the match", () => {
  const named = { name: "Meter", group: "Meter", prefix: "/x/Corlecti/Meter*", ungrouped: "src" };
  assert.equal(
    folderName("-x-Corlecti-Meter-om-03", "/x/Corlecti/Meter-om-03/src", named, null),
    "Meter-om-03",
  );
});

test("folders: folderName of a slug root under a star prefix ending in a slash is the next segment", () => {
  const named = { name: "CorlectiMap", group: "CorlectiMap", prefix: "/x/Map/*", ungrouped: "src" };
  assert.equal(folderName("-x-Map-app", "/x/Map/app/src", named, null), "app");
});

test("folders: folderName of a slug root whose cwd is outside its prefix is the cwd's last segment", () => {
  const named = { name: "CorlectiMap", group: "CorlectiMap", prefix: "/x/Map", ungrouped: "src" };
  assert.equal(folderName("-y-other", "/y/other/src", named, null), "src");
});

test("folders: folderName of a slug root in no group is the cwd's last segment", () => {
  const named = { name: "sub", group: null, prefix: null, ungrouped: "sub" };
  assert.equal(folderName("-y-thing-sub", "/y/thing/sub", named, null), "sub");
});

// --- foldersByProject -------------------------------------------------------------------------------------------------

test("folders: one row of $4.00 over two cwds is split 3:1 by logged cost", () => {
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/work/app",
          model: "claude-opus-5-5",
          at: "",
          requests: 2,
          input: 1_000_000,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 4,
          costBasis: "logged",
          unpricedTokens: 0,
        },
      ],
      cwdRows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/work/app",
          model: "claude-opus-5-5",
          cwd: "/work/app/src",
          at: "",
          requests: 1,
          input: 750_000,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
        },
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/work/app",
          model: "claude-opus-5-5",
          cwd: "/work/app-fix",
          at: "",
          requests: 1,
          input: 250_000,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
        },
      ],
      projectCwds: [],
      projectCents: new Map([["app", 400]]),
    },
    NO_GROUPS,
    null,
  );
  assert.deepEqual(folders, [
    {
      project: "app",
      folders: [
        { folder: "app", cost: 3, unpricedTokens: 0, tokens: 750_000, requests: 1 },
        { folder: "app-fix", cost: 1, unpricedTokens: 0, tokens: 250_000, requests: 1 },
      ],
    },
  ]);
});

test("folders: a spare cent goes to the first folder by name", () => {
  const part = (cwd: string) => ({
    sessionId: "s1",
    day: "2026-10-01",
    projectRoot: "/x/p",
    model: "claude-opus-5-5",
    cwd,
    at: "",
    requests: 1,
    input: 1,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
  });
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          at: "",
          requests: 3,
          input: 3,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 0.1,
          costBasis: "cc_allocated",
          unpricedTokens: 0,
        },
      ],
      cwdRows: [part("/x/c"), part("/x/a"), part("/x/b")],
      projectCwds: [],
      projectCents: new Map([["p", 10]]),
    },
    NO_GROUPS,
    null,
  );
  assert.deepEqual(
    folders[0]?.folders.map((f) => [f.folder, f.cost]),
    [
      ["a", 0.04],
      ["b", 0.03],
      ["c", 0.03],
    ],
  );
});

test("folders: parts with no tokens are weighed by their requests", () => {
  const part = (cwd: string, requests: number) => ({
    sessionId: "s1",
    day: "2026-10-01",
    projectRoot: "/x/p",
    model: "claude-opus-5-5",
    cwd,
    at: "",
    requests,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
  });
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          at: "",
          requests: 4,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 0.4,
          costBasis: "cc_allocated",
          unpricedTokens: 0,
        },
      ],
      cwdRows: [part("/x/a", 1), part("/x/b", 3)],
      projectCwds: [],
      projectCents: new Map([["p", 40]]),
    },
    NO_GROUPS,
    null,
  );
  assert.deepEqual(
    folders[0]?.folders.map((f) => [f.folder, f.cost, f.requests]),
    [
      ["b", 0.3, 3],
      ["a", 0.1, 1],
    ],
  );
});

test("folders: parts are weighed by logged cost, not by tokens (cache reads and output priced 100x apart)", () => {
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          at: "",
          requests: 2,
          input: 0,
          output: 10_000,
          cacheRead: 1_000_000,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 0.4,
          costBasis: "logged",
          unpricedTokens: 0,
        },
      ],
      cwdRows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          cwd: "/x/a",
          at: "",
          requests: 1,
          input: 0,
          output: 0,
          cacheRead: 1_000_000,
          cacheW5m: 0,
          cacheW1h: 0,
        },
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          cwd: "/x/b",
          at: "",
          requests: 1,
          input: 0,
          output: 10_000,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
        },
      ],
      projectCwds: [],
      projectCents: new Map([["p", 40]]),
    },
    NO_GROUPS,
    null,
  );
  assert.deepEqual(
    folders[0]?.folders.map((f) => [f.folder, f.cost]),
    [
      ["a", 0.2],
      ["b", 0.2],
    ],
  );
});

test("folders: a row with no cwd row (a cost-state with no requests) goes whole to folder unknown", () => {
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "unplaced",
          at: "",
          requests: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 1.5,
          costBasis: "cc_allocated",
          unpricedTokens: 0,
        },
      ],
      cwdRows: [],
      projectCwds: [],
      projectCents: new Map([["p", 150]]),
    },
    NO_GROUPS,
    null,
  );
  assert.deepEqual(folders, [
    { project: "p", folders: [{ folder: "unknown", cost: 1.5, unpricedTokens: 0, tokens: 0, requests: 0 }] },
  ]);
});

test("folders: a folder of only unpriced tokens has cost null and keeps its unpriced tokens", () => {
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          at: "",
          requests: 1,
          input: 250_000,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 1,
          costBasis: "logged",
          unpricedTokens: 0,
        },
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "mystery-model",
          at: "",
          requests: 1,
          input: 390,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 0,
          costBasis: "logged",
          unpricedTokens: 390,
        },
      ],
      cwdRows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          cwd: "/x/a",
          at: "",
          requests: 1,
          input: 250_000,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
        },
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "mystery-model",
          cwd: "/x/b",
          at: "",
          requests: 1,
          input: 390,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
        },
      ],
      projectCwds: [],
      projectCents: new Map([["p", 100]]),
    },
    NO_GROUPS,
    null,
  );
  assert.deepEqual(folders[0]?.folders, [
    { folder: "a", cost: 1, unpricedTokens: 0, tokens: 250_000, requests: 1 },
    { folder: "b", cost: null, unpricedTokens: 390, tokens: 390, requests: 1 },
  ]);
});

test("folders: folder cents sum to the project's cents even when they differ from the unrounded sum", () => {
  const part = (cwd: string) => ({
    sessionId: "s1",
    day: "2026-10-01",
    projectRoot: "/x/p",
    model: "claude-opus-5-5",
    cwd,
    at: "",
    requests: 1,
    input: 1,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
  });
  const folders = foldersByProject(
    {
      rows: [
        {
          sessionId: "s1",
          day: "2026-10-01",
          projectRoot: "/x/p",
          model: "claude-opus-5-5",
          at: "",
          requests: 3,
          input: 3,
          output: 0,
          cacheRead: 0,
          cacheW5m: 0,
          cacheW1h: 0,
          costUsd: 0.1,
          costBasis: "cc_allocated",
          unpricedTokens: 0,
        },
      ],
      cwdRows: [part("/x/a"), part("/x/b"), part("/x/c")],
      projectCwds: [],
      projectCents: new Map([["p", 11]]),
    },
    NO_GROUPS,
    null,
  );
  assert.equal(
    folders[0]?.folders.reduce((a, f) => a + Math.round((f.cost ?? 0) * 100), 0),
    11,
  );
});

test("folders: a project missing from the project cents throws", () => {
  assert.throws(() =>
    foldersByProject(
      {
        rows: [
          {
            sessionId: "s1",
            day: "2026-10-01",
            projectRoot: "/x/p",
            model: "unplaced",
            at: "",
            requests: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheW5m: 0,
            cacheW1h: 0,
            costUsd: 1,
            costBasis: "cc_allocated",
            unpricedTokens: 0,
          },
        ],
        cwdRows: [],
        projectCwds: [],
        projectCents: new Map([["q", 100]]),
      },
      NO_GROUPS,
      null,
    ),
  );
});

// --- readCwdRows ------------------------------------------------------------------------------------------------------

function freshStore() {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-folders-")), "m.db"));
}

function request(id: string, tsUtc: string, cwd: string) {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId: "s1",
    model: "claude-opus-5-5",
    messageId: `msg_${id}`,
    requestKey: `req_${id}`,
    input: 100,
    output: 0,
    projectRoot: "/work/app",
    cwd,
  };
}

test("folders: readCwdRows folds two minutes of one cwd on one day into one row", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("a", "2026-10-01T10:00:00.000Z", "/work/app/src"),
    request("b", "2026-10-01T10:05:00.000Z", "/work/app/src"),
  ]);
  assert.deepEqual(
    readCwdRows(store, (ts) => localDay(ts, "UTC")),
    [
      {
        sessionId: "s1",
        day: "2026-10-01",
        projectRoot: "/work/app",
        model: "claude-opus-5-5",
        cwd: "/work/app/src",
        at: "",
        requests: 2,
        input: 200,
        output: 0,
        cacheRead: 0,
        cacheW5m: 0,
        cacheW1h: 0,
      },
    ],
  );
  store.close();
});

test("folders: readCwdRows with a range leaves out a request outside it", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("a", "2026-10-01T10:00:00.000Z", "/work/app"),
    request("b", "2026-10-02T10:00:00.000Z", "/work/app"),
  ]);
  const rows = readCwdRows(store, (ts) => localDay(ts, "UTC"), {
    from: "2026-10-01T00:00:00.000Z",
    to: "2026-10-02T00:00:00.000Z",
  });
  assert.deepEqual(
    rows.map((r) => [r.day, r.requests]),
    [["2026-10-01", 1]],
  );
  store.close();
});

test("folders: readCwdRows puts a request at 23:30Z on the next local day in Europe/Berlin", () => {
  const store = freshStore();
  upsertRequests(store, [request("a", "2026-10-31T23:30:00.000Z", "/work/app")]);
  assert.deepEqual(
    readCwdRows(store, (ts) => localDay(ts, "Europe/Berlin")).map((r) => r.day),
    ["2026-11-01"],
  );
  store.close();
});

// --- periodFolders and rangeFolders -----------------------------------------------------------------------------------

function twoDayStore() {
  const store = freshStore();
  ensurePricingVersion(store);
  upsertRequests(store, [
    { ...request("d1", "2026-10-01T10:00:00.000Z", "/work/app"), sessionId: "s-d1", input: 1_500 },
    { ...request("d2", "2026-10-02T10:00:00.000Z", "/work/app"), sessionId: "s-d2", input: 1_500 },
  ]);
  return store;
}

const CONFIG = { timezone: "UTC", hostLabel: "h", aliases: {}, groups: {} };

test("folders: rangeFolders sums each day's own cents over the range ($0.006 a day is 1 cent a day)", () => {
  const store = twoDayStore();
  const ranges = rangeFolders(
    store,
    CONFIG,
    { m: { start: "2026-10-01", end: "2026-10-02" } },
    { now: "2026-10-03T12:00:00.000Z", home: "/h/me" },
  );
  assert.deepEqual(ranges, {
    m: [
      {
        project: "app",
        folders: [{ folder: "app", cost: 0.02, unpricedTokens: 0, tokens: 3_000, requests: 2 }],
      },
    ],
  });
  store.close();
});

test("folders: periodFolders adds up the rounded days of the month ($0.006 a day is 1 cent a day)", () => {
  const store = twoDayStore();
  const { folders } = periodFolders(store, CONFIG, "2026-10", {
    now: "2026-10-03T12:00:00.000Z",
    home: "/h/me",
  });
  assert.deepEqual(folders, [
    {
      project: "app",
      folders: [{ folder: "app", cost: 0.02, unpricedTokens: 0, tokens: 3_000, requests: 2 }],
    },
  ]);
  store.close();
});

// --- the claim: the split stays local ---------------------------------------------------------------------------------

const FOLDER_SYMBOLS = /foldersByProject|periodFolders|rangeFolders|readCwdRows|rollup\/folders/;

function tsFiles(path: string): string[] {
  if (statSync(path).isFile()) return path.endsWith(".ts") ? [path] : [];
  return readdirSync(path).flatMap((name) => tsFiles(join(path, name)));
}

function namingFiles(paths: string[]): string[] {
  return paths
    .flatMap(tsFiles)
    .filter((file) => file !== "src/sinks/dashboard/local.ts" && file !== "src/contract/dashboard.ts")
    .filter((file) => FOLDER_SYMBOLS.test(readFileSync(file, "utf8")));
}

test("folders: the scan finds the folder split where it is read (positive control)", () => {
  assert.deepEqual(namingFiles(["src/cli/query.ts"]), ["src/cli/query.ts"]);
});

test("folders: no module on the publishing path names the folder split", () => {
  assert.deepEqual(
    namingFiles([
      "src/tables",
      "src/sinks",
      "src/contract",
      "src/statusline",
      "src/cli/status.ts",
      "src/cli/publish.ts",
      "src/cli/sync.ts",
    ]),
    [],
  );
});

test("folders: under src/cli the folder split is read by projects.ts (--roots) and query.ts (--by folder) only", () => {
  assert.deepEqual(namingFiles(["src/cli"]).sort(), ["src/cli/projects.ts", "src/cli/query.ts"]);
});
