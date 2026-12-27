import assert from "node:assert/strict";
import { test } from "node:test";
import { LAYOUT_VERSION } from "../../src/sinks/corlecti-map/layout.js";
import { ingestFixtures } from "../cli/rollup-helpers.js";
import { common, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { period } from "./fixtures.js";
import { boardText, scene } from "./targets-helpers.js";

// The board's text path beside the tables (layout 5): the rolling views and the months carry their tables again, the month
// blocks come back under Usage, and Activity is written again. Everything goes through main() and the fake.

const SUMMARY_CHILDREN = [
  "Today",
  "Last 7 days",
  "Last 30 days",
  "How agents read this map",
  "Pricing & basis",
];
const NINE = ["AI Usage — Corlecti Meter", "Summary", ...SUMMARY_CHILDREN, "Usage", "Activity"];

async function oneBoard() {
  const fake = new FakeMap();
  const board = fake.addBoard("AI Usage · test");
  const env = mapEnv(board);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  return { fake, board, env, registry };
}

test("LAYOUT_VERSION is 5", () => {
  assert.equal(LAYOUT_VERSION, "5");
});

// ---------------------------------------------------------------- skeleton

test("map init creates the nine text blocks: Usage and the Activity placeholder under the root, no month", async () => {
  const { fake, board, env, registry } = await oneBoard();
  const init = await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  assert.deepEqual([...fake.titles(board)].sort(), [...NINE].sort());
  const root = fake.find(board, "AI Usage — Corlecti Meter");
  const summary = fake.find(board, "Summary");
  assert.equal(summary?.parentId, root?.id);
  assert.equal(fake.find(board, "Usage")?.parentId, root?.id);
  assert.equal(fake.find(board, "Activity")?.parentId, root?.id);
  for (const title of SUMMARY_CHILDREN) assert.equal(fake.find(board, title)?.parentId, summary?.id, title);
  assert.match(
    fake.find(board, "Last 7 days")?.content ?? "",
    /No usage published yet\. `meter publish` fills this block\./,
  );
  assert.equal(fake.calls("create_dataset").length, 0, "map init creates no table");
});

test("the first publish renames the placeholders and creates the current and previous month under Usage, newest first", async () => {
  const { fake, board, env, registry } = await oneBoard();
  await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  const published = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(published.code, 0, published.err);
  assert.deepEqual(
    [...fake.titles(board)].sort(),
    [
      ...NINE.filter((t) => t !== "Today" && t !== "Activity"),
      "Today · 2026-10-09",
      "Activity since September 2026",
      "October 2026",
      "September 2026",
    ].sort(),
  );
  const usage = fake.find(board, "Usage");
  assert.equal(fake.find(board, "October 2026")?.parentId, usage?.id);
  assert.equal(fake.find(board, "September 2026")?.parentId, usage?.id);
  assert.ok(
    published.out.indexOf("created October 2026") < published.out.indexOf("created September 2026"),
    "the newest month is created first, each older one goes after it",
  );
});

// ---------------------------------------------------------------- headline text

test("a period block is its figures and tables: no JSON fence, no schema id, no generated_at", async () => {
  const { fake, board, env, registry } = await oneBoard();
  await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  await runWith(registry, ["publish", ...common(env)], env);
  assert.match(
    fake.find(board, "Last 30 days")?.content ?? "",
    /\n## By project\n\n\| Project \| Requests \|/,
  );
  assert.match(
    fake.find(board, "October 2026")?.content ?? "",
    /\n## Largest rows \(project × model\)\n\n\| Project \| Model \|/,
  );
  for (const title of [
    "Today · 2026-10-09",
    "Last 7 days",
    "Last 30 days",
    "October 2026",
    "September 2026",
  ]) {
    const content = fake.find(board, title)?.content ?? "";
    assert.match(
      content,
      new RegExp(
        `^# ${title}\\n≈ \\$[\\d,.]+ API-equivalent · \\d+ requests · \\d+ prompts · .* tokens · cost basis \\w+`,
      ),
      title,
    );
    assert.doesNotMatch(content, /```|period@1|generated_at|Generated /, title);
    assert.match(content, /Usage by day/, `${title} points at the tables`);
  }
});

test("a second publish with nothing new rewrites no block", async () => {
  const { fake, board, env, registry } = await oneBoard();
  await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  await runWith(registry, ["publish", ...common(env)], env);
  const before = fake.calls("update_blocks").length;
  const again = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(again.code, 0, again.err);
  assert.equal(fake.calls("update_blocks").length, before);
});

test("the top project of a restricted target is never a hidden name and never `other`", async () => {
  const s = await scene();
  await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  const text = boardText(s.fake, s.boardB);
  assert.doesNotMatch(text, /secret-alpha|secret-beta/);
  const last30 = s.fake.boards.get(s.boardB)?.blocks.find((b) => b.title === "Last 30 days");
  assert.match(last30?.metaDescription ?? "", /top: site$/);
});

test("renderUsagePeriod: a null cost reads n/a, unpriced tokens are shown, the text carries no clock", async () => {
  const layout = (await import("../../src/sinks/corlecti-map/layout.js")) as unknown as Record<
    string,
    unknown
  >;
  const render = layout.renderUsagePeriod as (o: unknown) => {
    title: string;
    metaDescription: string;
    content: string;
  };
  assert.equal(typeof render, "function");
  const object = period({ kind: "last7", period: "2026-10-03" });
  const unknown = {
    ...object,
    totals: { ...object.totals, cost_usd: null, cost_logged_usd: null, unpriced_tokens: 500 },
  };
  const text = render(unknown);
  assert.match(text.content, /≈ n\/a API-equivalent/);
  assert.match(text.content, /500 unpriced tokens/);
  assert.match(text.metaDescription, /^≈ n\/a API · /);
  const later = render({ ...unknown, generated_at: "2030-01-01T00:00:00.000Z" });
  assert.equal(later.content, text.content);
});

// ---------------------------------------------------------------- a month this store never wrote

test("a month or Activity block on the board that this store never wrote is left alone and named; --allow-shrink takes it over", async () => {
  const { fake, board, env, registry } = await oneBoard();
  await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  const blocks = fake.boards.get(board)?.blocks ?? [];
  const usage = fake.find(board, "Usage");
  const october = {
    id: "old-october",
    title: "October 2026",
    metaDescription: "old",
    content: "old october, written by another computer",
    parentId: usage?.id ?? null,
  };
  blocks.push(october);
  const activity = fake.find(board, "Activity");
  assert.ok(activity);
  activity.title = "Activity since March 2026";
  activity.content = "old activity";
  const kept = JSON.stringify([october, activity]);

  const refused = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(refused.code, 1, refused.out);
  assert.match(
    refused.err,
    /^refused: October 2026: this block is on the board but this store never wrote it/m,
  );
  assert.match(
    refused.err,
    /^refused: Activity since September 2026: this block is on the board but this store never wrote it/m,
  );
  assert.match(refused.err, /`meter publish --allow-shrink` takes it over/);
  assert.equal(JSON.stringify([october, activity]), kept, "both blocks are byte for byte as they were");
  assert.equal(fake.titles(board).filter((t) => t === "October 2026").length, 1, "no second October");
  assert.ok(fake.find(board, "September 2026"), "the rest of the run went on");
  assert.equal(
    fake.calls("get_board").filter((c) => c.args.blockIds !== undefined).length,
    0,
    "no block content is read",
  );

  const again = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(again.code, 1, "still refused on the next run");

  const taken = await runWith(registry, ["publish", "--allow-shrink", ...common(env)], env);
  assert.equal(taken.code, 0, taken.err);
  assert.match(taken.out, /^updated October 2026$/m);
  assert.match(taken.out, /^updated Activity since September 2026$/m);
  assert.match(october.content, /^# October 2026\n/);
  const after = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(after.code, 0, "once written, the block is this store's");
});

// ---------------------------------------------------------------- --from is refused

const SENTENCE =
  "--from is no longer used: the current and the previous month are written on every publish and the data tables always hold every day; drop the flag (a zone change needs `meter publish --allow-shrink`)";

for (const argv of [
  ["publish", "--from", "2026-09"],
  ["publish", "--from", "2026-09", "--dry-run"],
  ["sync", "--from", "2026-09"],
  ["sync", "--from", "2026-09", "--dry-run"],
]) {
  test(`${argv.join(" ")}: refused with a sentence, exit 2, no request`, async () => {
    const { fake, board, env, registry } = await oneBoard();
    await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
    const from = fake.wire.length;
    const result = await runWith(registry, [...argv, ...common(env)], env);
    assert.equal(result.code, 2);
    assert.ok(result.err.includes(SENTENCE), result.err);
    assert.equal(fake.wire.length, from);
  });
}

// ---------------------------------------------------------------- no hour on the wire

test("no text block body holds an hour figure or a time of day", async () => {
  const s = await scene();
  const published = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(published.code, 0, published.err);

  const bodies: string[] = [];
  for (const call of s.fake.wire) {
    if (call.tool === "update_blocks") {
      for (const item of call.args.items as { patch: Record<string, string> }[]) {
        bodies.push(...Object.values(item.patch));
      }
    }
    if (call.tool === "apply_map") {
      const nodes = (call.args.document as { nodes?: Record<string, unknown>[] }).nodes ?? [];
      for (const node of nodes)
        bodies.push(String(node.title), String(node.metaDescription), String(node.content));
    }
  }
  assert.ok(
    bodies.some((body) => body.includes("API-equivalent")),
    "control: the scan sees the Today headline body",
  );
  for (const body of bodies) assert.doesNotMatch(body, /by_hour|\b\d{1,2}:\d{2}\b/);
  assert.doesNotMatch(boardText(s.fake, s.boardA), /by_hour|\b\d{1,2}:\d{2}\b/);
  assert.doesNotMatch(boardText(s.fake, s.boardB), /by_hour|\b\d{1,2}:\d{2}\b/);
});
