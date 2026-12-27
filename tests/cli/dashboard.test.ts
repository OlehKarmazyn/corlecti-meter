import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dashboardCommand } from "../../src/cli/dashboard.js";
import { main } from "../../src/cli/index.js";
import { insertPrompts, openStore } from "../../src/store/index.js";
import { wholeDocument } from "../sinks/page-input.js";
import { ingestFixtures, run, tempEnv } from "./rollup-helpers.js";

function io(dir: string): { out: string[]; api: Parameters<typeof main>[1] } {
  const out: string[] = [];
  return {
    out,
    api: {
      out: (text) => {
        out.push(text);
      },
      err: () => {},
      env: { HOME: dir, METER_LOCK_DIR: dir, METER_NOW: "2026-10-09T12:00:00Z" },
    },
  };
}

test("meter dashboard --dry-run writes nothing and starts nothing", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "d.html");
  const result = await run(
    ["dashboard", "--dry-run", "--out", out, "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(result.code, 0);
  assert.match(result.out, /^would write .*d\.html \(\d+ bytes\)\n$/);
  assert.equal(existsSync(out), false);
});

test("meter dashboard --out writes a page with exactly one script, its sha256 in the CSP, and no path", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "d.html");
  const result = await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0);
  assert.equal(result.out, `wrote ${out}\n`);
  const page = readFileSync(out, "utf8");
  assert.ok(page.startsWith("<!doctype html>"));
  // the one that runs, and the rows, which do not
  assert.deepEqual(page.replace(/<script>[\s\S]*<\/script>/, "<script>").match(/<script[^>]*>/g), [
    '<script type="application/json" id="meter-data">',
    "<script>",
  ]);
  const script = page.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
  const sha = createHash("sha256").update(script).digest("base64");
  assert.ok(page.includes(`script-src 'sha256-${sha}'`));
  assert.ok(
    script.endsWith(
      "MeterDashboard.interact(document, { views: MeterDashboard.storedViews(document) });\nMeterDashboard.awaitRefresh(document);",
    ),
  );
  assert.ok(!page.includes(env.dir));
  assert.ok(!page.includes("/vanished/"));
});

test("meter dashboard without a store still writes the page", async () => {
  const env = tempEnv();
  const out = join(env.dir, "d.html");
  const result = await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0);
  assert.ok(readFileSync(out, "utf8").includes("No usage yet."));
});

test("meter dashboard --open opens the file once and leaves the finished page in it", async () => {
  const env = tempEnv();
  const out = join(env.dir, "d.html");
  const calls: Array<[string, string[]]> = [];
  const { api } = io(env.dir);
  const command = dashboardCommand({
    read: async () => 0,
    exec: async (file, args) => {
      calls.push([file, args]);
      return { stdout: "" };
    },
  });
  const code = await main(
    ["dashboard", "--open", "--out", out, "--db", env.db, "--config", env.config],
    api,
    [command],
  );
  assert.equal(code, 0);
  assert.equal(existsSync(out), true);
  assert.deepEqual(calls, [["/usr/bin/open", [out]]]);
});

test("meter dashboard --open --dry-run opens nothing", async () => {
  const env = tempEnv();
  const out = join(env.dir, "d.html");
  const calls: string[] = [];
  const { api } = io(env.dir);
  const command = dashboardCommand({
    read: async () => 0,
    exec: async (file) => {
      calls.push(file);
      return { stdout: "" };
    },
  });
  const code = await main(
    ["dashboard", "--open", "--dry-run", "--out", out, "--db", env.db, "--config", env.config],
    api,
    [command],
  );
  assert.equal(code, 0);
  assert.deepEqual(calls, []);
  assert.equal(existsSync(out), false);
});

test("meter dashboard without a store shows n/a, not $0.00", async () => {
  const env = tempEnv();
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  const page = wholeDocument(readFileSync(out, "utf8"));
  assert.match(page, /<span class="n">Today<\/span><span class="v">n\/a<\/span>/);
  assert.ok(!page.includes("$0.00"));
});

test("meter dashboard without --out writes dashboard.html next to the store's status file", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const result = await run(["dashboard", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0);
  assert.equal(result.out, `wrote ${join(env.dir, "dashboard.html")}\n`);
  assert.equal(existsSync(join(env.dir, "dashboard.html")), true);
});

test("meter dashboard holds the details of every day from the first day with usage, to today", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  const page = wholeDocument(readFileSync(out, "utf8"));
  assert.ok(page.includes('<main data-today="2026-10-09" data-first="2026-10-01" data-tz="UTC">'));
  assert.equal(page.match(/<div class="det" data-view="\d{4}-\d\d-\d\d"/g)?.length, 9);
  assert.ok(page.includes('<div class="det" data-view="2026-10-01" data-title="Thu 1 Oct" hidden>'));
  assert.ok(!page.includes('data-view="2026-09-30"'));
  assert.ok(!page.includes('data-view="2026-09-21"'));
});

/** Two prompts inside the history: the fixture's only one is from before the first day with usage, which no period counts. */
function promptsInHistory(env: { db: string }): void {
  const store = openStore(env.db);
  insertPrompts(
    store,
    ["2026-10-02T09:00:00.000Z", "2026-10-03T09:00:00.000Z"].map((tsUtc) => ({
      tsUtc,
      tool: "claude_code",
      sessionId: "in-history",
      projectRoot: "/work/alpha",
      chars: 12,
      isSlashCommand: false,
    })),
  );
  store.close();
}

test("meter dashboard: the prompts of the 30-day project table sum to its details", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  promptsInHistory(env);
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  const page = wholeDocument(readFileSync(out, "utf8"));
  const card = page.match(/<div class="det" data-view="last30"[\s\S]*?<dt>Prompts<\/dt><dd>(\d+)<\/dd>/);
  assert.ok(card);
  const start = page.indexOf('<div class="tbl scroll" data-view="last30" data-tab="projects"');
  const foot = page
    .slice(start, page.indexOf("</tfoot>", start))
    .match(/<tfoot><tr><th scope="row">Total<\/th><td><\/td><td>[^<]*<\/td><td>(\d+)<\/td>/);
  assert.ok(foot);
  assert.ok(Number(card[1]) > 0);
  assert.equal(foot[1], card[1]);
});

test("meter dashboard without a store holds one day, today, with n/a costs", async () => {
  const env = tempEnv();
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  const page = wholeDocument(readFileSync(out, "utf8"));
  assert.equal(page.match(/<div class="det" data-view="\d{4}-\d\d-\d\d"/g)?.length, 1);
});

test("meter dashboard: the prompts of the 30-day model table sum to its details", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  promptsInHistory(env);
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  const page = wholeDocument(readFileSync(out, "utf8"));
  const card = page.match(/<div class="det" data-view="last30"[\s\S]*?<dt>Prompts<\/dt><dd>(\d+)<\/dd>/);
  assert.ok(card);
  const start = page.indexOf('<div class="tbl scroll" data-view="last30" data-tab="models"');
  const block = page.slice(start, page.indexOf("</tfoot>", start));
  const foot = block.match(/<tfoot><tr><th scope="row">Total<\/th><td><\/td><td>[^<]*<\/td><td>(\d+)<\/td>/);
  assert.ok(foot);
  const cells = [
    ...block
      .slice(block.indexOf("<tbody>"))
      .matchAll(/<tr[^>]*><td>[^<]*<\/td><td>.*?<\/td><td>[^<]*<\/td><td>(\d+)<\/td>/g),
  ];
  assert.ok(Number(card[1]) > 0);
  assert.equal(foot[1], card[1]);
  assert.equal(
    cells.reduce((a, m) => a + Number(m[1]), 0),
    Number(card[1]),
  );
});

test("meter dashboard: the month range has a bar for each month of the history and no month before it", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  const page = wholeDocument(readFileSync(out, "utf8"));
  const start = page.indexOf('<div class="chart" data-metric="cost" data-range="12m"');
  const months = page.slice(start, page.indexOf("</svg>", start));
  assert.ok(months.includes('<g data-tipday="2026-10">'));
  assert.ok(months.includes('<g data-tip="September 2026: no data">'));
  assert.ok(page.includes('<p class="tiphead">October 2026 · so far</p>'));
});
