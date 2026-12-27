import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import type { DashboardData } from "../../src/contract/dashboard.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { rangeFolders, readSnapshot } from "../../src/rollup/read.js";
import { artifactPage } from "../../src/sinks/dashboard/artifact.js";
import { buildLocalData } from "../../src/sinks/dashboard/local.js";
import { decodeTable } from "../../src/sinks/dashboard/web/decode.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { tempEnv } from "../cli/rollup-helpers.js";
import { wholePage } from "./page-input.js";
import { TABLE_SPECS_FOR_TEST } from "./web-specs.js";

// The project page's Folders block: the local page only. Literals inline: 1 000 000 input tokens of claude-opus-5-5 cost $4.00.

const NOW = "2026-10-09T12:00:00.000Z";
const HOME = "/h/me";

interface Seed {
  id: string;
  cwd: string;
  root?: string;
  model?: string;
  input?: number;
}

/** Requests of one day in a store under a temp dir; each seed is one request of project root `/work/app` unless it names a root. */
function storeOf(seeds: Seed[], configOver: Record<string, unknown> = {}) {
  const env = tempEnv(configOver);
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(
    store,
    seeds.map((s) => ({
      tsUtc: "2026-10-08T10:00:00.000Z",
      tool: "claude_code",
      sessionId: `s-${s.id}`,
      model: s.model ?? "claude-opus-5-5",
      messageId: `msg_${s.id}`,
      requestKey: `req_${s.id}`,
      input: s.input ?? 1_000_000,
      output: 0,
      projectRoot: s.root ?? "/work/app",
      cwd: s.cwd,
    })),
  );
  store.close();
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  return { env, config, reader: readerOf(env.db) };
}

function readerOf(db: string) {
  const reader = openReader(db);
  assert.ok(reader !== null, db);
  return reader;
}

const TWO = [
  { id: "a", cwd: "/work/app/src" },
  { id: "b", cwd: "/work/app-fix" },
];

test("dashboard folders: buildLocalData lists the folders of a project with whole cents", () => {
  const { config, reader } = storeOf(TWO);
  const data = buildLocalData(reader, config, NOW, HOME);
  assert.deepEqual(data.folders, [
    {
      project: "app",
      folders: [
        { folder: "app", cents: 400, requests: 1 },
        { folder: "app-fix", cents: 400, requests: 1 },
      ],
    },
  ]);
});

test("dashboard folders: a store with no usage rows has no folders key", () => {
  const env = tempEnv();
  const store = openStore(env.db);
  ensurePricingVersion(store);
  store.close();
  const data = buildLocalData(
    readerOf(env.db),
    loadConfig({ path: env.config, env: { HOME: env.dir } }),
    NOW,
    HOME,
  );
  assert.equal("folders" in data, false);
});

test("dashboard folders: no store has no folders key", () => {
  const env = tempEnv();
  const data = buildLocalData(null, loadConfig({ path: env.config, env: { HOME: env.dir } }), NOW, HOME);
  assert.equal("folders" in data, false);
});

test("dashboard folders: the page of a project of two folders holds a collapsed Folders block with both names and costs", () => {
  const { config, reader } = storeOf(TWO);
  const html = wholePage(model(buildLocalData(reader, config, NOW, HOME)));
  assert.match(html, /<details class="folders"><summary>Folders \(2\)<\/summary>/);
  const block = /<details class="folders">[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
  assert.match(block, /<td>app<\/td><td>\$4\.00<\/td>/);
  assert.match(block, /<td>app-fix<\/td><td>\$4\.00<\/td>/);
  assert.doesNotMatch(block, /<details class="folders" open/);
});

test("dashboard folders: a project of one folder has no Folders block", () => {
  const { config, reader } = storeOf([{ id: "a", cwd: "/work/app/src" }]);
  const html = wholePage(model(buildLocalData(reader, config, NOW, HOME)));
  assert.equal(html.includes('<details class="folders">'), false);
});

test("dashboard folders: a folder named like a tag is escaped, never a tag", () => {
  const evil = "<img src=x onerror=1>";
  const { config, reader } = storeOf([
    { id: "a", cwd: "/work/app/src" },
    { id: "b", cwd: `/work/${evil}` },
  ]);
  const html = wholePage(model(buildLocalData(reader, config, NOW, HOME)));
  const block = /<details class="folders">[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
  assert.ok(block.includes("&lt;img src=x onerror=1&gt;"), block);
  assert.equal(block.includes(evil), false);
});

test("dashboard folders: an unpriced folder reads n/a, not $0.00", () => {
  const { config, reader } = storeOf([
    { id: "a", cwd: "/work/app/src" },
    { id: "b", cwd: "/work/app-fix", model: "claude-unknown-9" },
  ]);
  const data = buildLocalData(reader, config, NOW, HOME);
  assert.deepEqual(
    data.folders?.[0]?.folders.find((f) => f.folder === "app-fix"),
    { folder: "app-fix", cents: null, requests: 1 },
  );
  const block = /<details class="folders">[\s\S]*?<\/details>/.exec(wholePage(model(data)))?.[0] ?? "";
  assert.match(block, /<td>app-fix<\/td><td>n\/a<\/td>/);
  assert.equal(block.includes("$0.00"), false);
});

test("dashboard folders: the page with the field absent is the page with the field minus its blocks", () => {
  const { config, reader } = storeOf(TWO);
  const data = buildLocalData(reader, config, NOW, HOME);
  const { folders: _dropped, ...without } = data;
  const withField = wholePage(model(data));
  const absent = wholePage(model(without));
  assert.ok(withField.includes('<details class="folders">'));
  assert.equal(withField.replace(/\n<details class="folders">[\s\S]*?<\/details>/g, ""), absent);
});

test("dashboard folders: a skipped usage row changes the note's claim", () => {
  const { config, reader } = storeOf(TWO);
  const data = buildLocalData(reader, config, NOW, HOME);
  const ingested = { ...data, asOf: { source: "ingest" as const, at: "2026-10-09T11:00:00.000Z" } };
  const plain = wholePage(model(ingested));
  assert.match(plain, /they add up to the total above/);
  const skipped = wholePage(model({ ...ingested, skipped: { usage: 1 } }));
  assert.match(skipped, /can differ from the total above by the skipped rows/);
  assert.doesNotMatch(skipped, /they add up to the total above/);
});

// --- the to-the-cent claim on the demo store --------------------------------------------------------------------------

function demo() {
  const dir = mkdtempSync(join(tmpdir(), "meter-folders-demo-"));
  const run = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "scripts/demo-store.mjs", dir],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, METER_LOCK_DIR: dir },
    },
  );
  assert.equal(run.status, 0, run.stderr);
  const configFile = join(dir, "grouped.json");
  const base = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
  const grouped = { ...base, timezone: "UTC", hostLabel: "demo", groups: { demo: ["/work/demo*"] } };
  return { dir, grouped, db: join(dir, "meter.db"), configFile };
}

test("dashboard folders: on the demo store the folders of a group add up to its panel total to the cent", () => {
  const { dir, grouped, db } = demo();
  const env = tempEnv(grouped);
  const data = buildLocalData(
    readerOf(db),
    loadConfig({ path: env.config, env: { HOME: env.dir } }),
    "2026-12-09T12:00:00.000Z",
    HOME,
  );
  const page = model(data);
  const project = data.folders?.find((p) => p.project === "demo");
  assert.ok(project !== undefined && project.folders.length >= 2, dir);
  let panelCents = 0;
  for (const w of page.days) {
    for (const r of w.period.rows) {
      if (r.project === "demo" && r.cost_usd !== null) panelCents += Math.round(r.cost_usd * 100);
    }
  }
  const folderCents = project.folders.reduce((sum, f) => sum + (f.cents ?? 0), 0);
  assert.ok(panelCents > 0);
  assert.equal(folderCents, panelCents);
});

// --- never in the artifact -------------------------------------------------------------------------------------------------

test("dashboard folders: the artifact page has no folder code and no folder name", () => {
  const html = artifactPage("11111111-2222-4333-8444-555555555555");
  for (const symbol of [
    "foldersByProject",
    "periodFolders",
    "rangeFolders",
    "readCwdRows",
    "rollup/folders",
    "demo-alpha",
  ]) {
    assert.equal(html.includes(symbol), false, symbol);
  }
});

test("dashboard folders: rows decoded from the board make a model with no folders and a page with no Folders block", () => {
  const { config, reader } = storeOf(TWO);
  const local = buildLocalData(reader, config, NOW, HOME);
  const decoded = decodeTable(
    "usage",
    TABLE_SPECS_FOR_TEST.usage.map((c) => ({ id: c.id, type: c.type })),
    [
      {
        columns: ["key", ...TABLE_SPECS_FOR_TEST.usage.map((c) => c.id)],
        rows: local.usage.map((row, i) => [
          `k${i}`,
          ...TABLE_SPECS_FOR_TEST.usage.map((c) => {
            const cell = row[c.id];
            return (c.type === "integer" || c.type === "money") && typeof cell === "number"
              ? String(cell)
              : cell;
          }),
        ]),
      },
    ],
  );
  assert.ok(decoded.ok);
  if (!decoded.ok) return;
  const board: DashboardData = {
    schema: local.schema,
    tz: local.tz,
    today: local.today,
    asOf: local.asOf,
    usage: decoded.rows,
    skipped: {},
    refused: {},
  };
  const page = model(board);
  assert.equal("folders" in page, false);
  assert.equal(wholePage(page).includes('class="folders"'), false);
});

test("dashboard folders: the Map tables have a project column and no folder column (positive control)", () => {
  const text = readFileSync("src/tables/tables.ts", "utf8");
  assert.match(text, /id: "project"/);
  assert.doesNotMatch(text, /id: "folder"/);
});

// --- one snapshot ---------------------------------------------------------------------------------------------------------

test("dashboard folders: collectTables with a passed snapshot builds the same rows as without", () => {
  const { config, reader } = storeOf(TWO);
  const target = { projects: "all" as const };
  const options = { now: NOW, home: HOME, local: true };
  const without = collectTables(reader, config, target, options);
  const withSnapshot = collectTables(reader, config, target, {
    ...options,
    snapshot: readSnapshot(reader, config.timezone),
  });
  assert.deepStrictEqual(withSnapshot, without);
});

test("dashboard folders: rangeFolders with a passed snapshot equals without", () => {
  const { config, reader } = storeOf(TWO);
  const ranges = { h: { start: "2026-10-01", end: "2026-10-09" } };
  const without = rangeFolders(reader, config, ranges, { now: NOW, home: HOME });
  const withSnapshot = rangeFolders(reader, config, ranges, {
    now: NOW,
    home: HOME,
    snapshot: readSnapshot(reader, config.timezone),
  });
  assert.deepStrictEqual(withSnapshot, without);
});

// --- the empty block, the null total, the snapshot really used -----------------------------------------------

test("dashboard folders: a project panel without a Folders block ends right after its note", () => {
  const { config, reader } = storeOf([{ id: "a", cwd: "/work/app/src" }]);
  const html = wholePage(model(buildLocalData(reader, config, NOW, HOME)));
  assert.ok(html.includes("day rows.</p>\n</section>"));
  assert.equal(html.includes("day rows.</p>\n\n</section>"), false);
});

test("dashboard folders: with no ingest time the note does not claim the folders add up to a total", () => {
  const { config, reader } = storeOf(TWO);
  const data = buildLocalData(reader, config, NOW, HOME);
  const html = wholePage(model({ ...data, asOf: { source: "ingest", at: null } }));
  assert.ok(html.includes('<details class="folders">'));
  assert.equal(html.includes("add up to the total above"), false);
  assert.equal(html.includes("differ from the total above"), false);
  assert.ok(html.includes("working directory.</p>"));
});

test("dashboard folders: collectTables reads the snapshot it is given", () => {
  const { config, reader } = storeOf(TWO);
  const emptied = { ...readSnapshot(reader, config.timezone), sessions: [], rows: [] };
  const rows = collectTables(
    reader,
    config,
    { projects: "all" as const },
    {
      now: NOW,
      home: HOME,
      local: true,
      snapshot: emptied,
    },
  );
  assert.equal(rows.usage.rows.length, 0);
});

test("dashboard folders: rangeFolders reads the snapshot it is given", () => {
  const { config, reader } = storeOf(TWO);
  const emptied = { ...readSnapshot(reader, config.timezone), sessions: [], rows: [] };
  const split = rangeFolders(
    reader,
    config,
    { h: { start: "2026-10-01", end: "2026-10-09" } },
    { now: NOW, home: HOME, snapshot: emptied },
  );
  assert.deepEqual(split, { h: [] });
});
