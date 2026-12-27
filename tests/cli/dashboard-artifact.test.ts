import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { artifactPage } from "../../src/sinks/dashboard/artifact.js";
import { run, seedProject, tempEnv } from "./rollup-helpers.js";

const BOARD = "00000000-0000-4000-8000-000000000001";
const OTHER = "11111111-2222-4333-8444-555555555555";

function envWith(publish: unknown) {
  const env = tempEnv({ publish });
  seedProject(env, "zz-unique-name", { tsUtc: "2026-10-08T10:00:00.000Z", input: 1_000_000 });
  return env;
}

const ALL = [{ name: "main", boardId: BOARD, projects: "all" }];

test("--artifact writes index.html and capabilities.json and prints the paths and the hash", async () => {
  const env = envWith(ALL);
  const dir = join(env.dir, "art");
  const result = await run(["dashboard", "--artifact", dir, "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0);
  const html = readFileSync(join(dir, "index.html"), "utf8");
  assert.equal(
    readFileSync(join(dir, "capabilities.json"), "utf8"),
    '{"mcp":{"servers":[{"server":"Corlecti Map","tools":["list_datasets","query_dataset"]}]}}\n',
  );
  assert.deepEqual(readdirSync(dir).sort(), ["capabilities.json", "index.html"]);
  const lines = result.out.trimEnd().split("\n");
  assert.equal(lines[0], `wrote ${join(dir, "index.html")}`);
  assert.equal(lines[1], `wrote ${join(dir, "capabilities.json")}`);
  assert.match(lines[2] ?? "", /^index\.html sha256 [0-9a-f]{64}$/);
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("<title>Corlecti Meter</title>"));
  assert.ok(!html.includes("Content-Security-Policy"));
});

test("the page holds the board id and no figure from the store", async () => {
  const env = envWith(ALL);
  const dir = join(env.dir, "art");
  await run(["dashboard", "--artifact", dir, "--db", env.db, "--config", env.config], env);
  const html = readFileSync(join(dir, "index.html"), "utf8");
  assert.ok(!html.includes("zz-unique-name"));
  const board = html.match(/<script type="application\/json" id="meter-board">([^<]*)<\/script>/)?.[1] ?? "";
  assert.deepEqual(JSON.parse(board), { boardId: BOARD, server: "Corlecti Map" });
});

test("the board JSON never holds a raw <, and a board id that is not a UUID throws", () => {
  const html = artifactPage(BOARD);
  const board = html.match(/id="meter-board">([\s\S]*?)<\/script>/)?.[1] ?? "";
  assert.ok(!board.includes("<"));
  assert.throws(() => artifactPage("</script><script>alert(1)</script>"), /UUID/);
  assert.throws(() => artifactPage("brd_a"), /UUID/);
});

test("--dry-run prints the sizes and the hash and writes nothing", async () => {
  const env = envWith(ALL);
  const dir = join(env.dir, "art");
  const result = await run(
    ["dashboard", "--artifact", dir, "--dry-run", "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(result.code, 0);
  const lines = result.out.trimEnd().split("\n");
  assert.match(lines[0] ?? "", /^would write .*index\.html \(\d+ bytes\)$/);
  assert.match(lines[1] ?? "", /^would write .*capabilities\.json \(\d+ bytes\)$/);
  assert.match(lines[2] ?? "", /^index\.html sha256 [0-9a-f]{64}$/);
  assert.equal(existsSync(dir), false);
});

test("no target that publishes all projects to a board is exit 2", async () => {
  const env = envWith([{ name: "list", boardId: BOARD, projects: ["alpha"] }]);
  const result = await run(
    ["dashboard", "--artifact", join(env.dir, "art"), "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.err, /no target with a board publishes all projects; name one with --target/);
});

test("--target picks a list target when named, and an unknown name is exit 2", async () => {
  const env = envWith([
    { name: "main", boardId: BOARD, projects: "all" },
    { name: "list", boardId: OTHER, projects: ["alpha"] },
  ]);
  const dir = join(env.dir, "art");
  const named = await run(
    ["dashboard", "--artifact", dir, "--target", "list", "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(named.code, 0);
  assert.ok(readFileSync(join(dir, "index.html"), "utf8").includes(OTHER));
  const unknown = await run(
    ["dashboard", "--artifact", dir, "--target", "nope", "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /no publish target named nope/);
});

test("--out or --open with --artifact is exit 2", async () => {
  const env = envWith(ALL);
  for (const extra of [["--out", join(env.dir, "x.html")], ["--open"]]) {
    const result = await run(
      ["dashboard", "--artifact", join(env.dir, "art"), ...extra, "--db", env.db, "--config", env.config],
      env,
    );
    assert.equal(result.code, 2);
  }
});

test("the page script in a context whose claude.use resolves null renders the no-mcp text", async () => {
  const html = artifactPage(BOARD);
  const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
  const board = html.match(/id="meter-board">([\s\S]*?)<\/script>/)?.[1] ?? "";
  const root = { innerHTML: "" };
  const doc = {
    getElementById: (id: string) =>
      id === "meter-root" ? root : id === "meter-board" ? { textContent: board } : null,
    querySelector: () => null,
  };
  const context: Record<string, unknown> = { document: doc, claude: { use: async () => null } };
  runInNewContext(script.replace(/\nMeterDashboard\.bootLive\(document\);$/, ""), context);
  await (context.MeterDashboard as { bootLive(d: unknown): Promise<void> }).bootLive(doc);
  assert.match(root.innerHTML, /This view has no connector, so it shows no figures\./);
  assert.ok(!root.innerHTML.includes("zz-unique-name"));
});

test("the artifact script carries no style sheet text", () => {
  const html = artifactPage(BOARD);
  const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
  assert.ok(!script.includes("--ground:"));
  assert.ok(html.includes("--ground:"));
});
