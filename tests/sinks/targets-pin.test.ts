import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { openReader } from "../../src/store/sources.js";
import { readSyncRows } from "../../src/store/sync-state.js";
import { ingestFixtures } from "../cli/rollup-helpers.js";
import { common, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";

// This file pins today's single-object run before any code changes: the same config must keep producing the same
// sync_state rows, the same stamp and the same block texts after `publish` becomes a list of targets. The hashes
// are of what the fake map holds; a drift here is a rewrite of every block on the owner's real board.
// The one block whose text changes on purpose is `How agents read this map` (the agent doc gained Privacy, Size
// and Settings text): its row hash and body hash were re-pinned in the docs commit; no other literal moved. A later fix
// re-pinned the same two literals once more (generated_at and last_reset_at are UTC instants; byHour false and a watcher).
// They were re-pinned a third time for the doc's Size fix (whole body 64 KB, JSON 48 KB) and its `Where to look` section.
// Layout 4: the month, Usage and Activity rows and the `~totals` rows are gone, the headline blocks are short text,
// and the table path adds its own rows; every hash below was re-pinned by reading the text it covers. The root and guide
// hashes were re-pinned once more for the agent doc rewritten for the tables.
// Layout 5: Usage, the current and previous month and Activity are written again, the rolling views carry their tables
// again (no JSON, no clock), and the root names the month blocks; every hash below was re-pinned by reading its text.
// Open Meter 03: the root and the agent doc name `Plan limit by hour of week` and the new limits columns; the root and
// guide row hashes and their body hashes were re-pinned; no other literal moved.
// Grants: the agent doc names `level_pct`, `granted_pct` and the carry rule at a grant; the guide's row and body hashes were
// re-pinned; no other literal moved.
// A moved reset: the agent doc says that `complete` is true for the week left behind; the guide's row and body hashes were
// re-pinned; no other literal moved.
// A rolling window counts its prompts from the first day with usage: the fixture's one prompt is from before it, so the
// `Last 30 days` row and body hashes were re-pinned; no other literal moved.
// The agent doc names that rule: the guide's row and body hashes were re-pinned; no other literal moved.

const SYNCED = "2026-10-09T12:00:00.000Z";

test("targets: the single-object config keeps its sync_state rows and block texts", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^11 writes, 0 unchanged, \d+ calls$/m);

  const reader = openReader(env.db);
  assert.ok(reader);
  const rows = Object.fromEntries(
    [...readSyncRows(reader, `corlecti-map:${boardId}`)].sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  reader.close();
  // the eleven text blocks, and the rows the table path keeps (their ids come from the fake's counter)
  assert.deepEqual(rows, {
    activity: {
      remoteId: "blk-5",
      payloadHash: "9f8002995338cc95db15b1aecf1966a38cd874514bd8e78aa39ecbf645cc91d6",
      syncedAt: SYNCED,
    },
    howto: {
      remoteId: "blk-9",
      payloadHash: "d8ea9ba2c8ebf35c741751c0ec7729b91af0716bd2da8eeaff7ab358d6154b1b",
      syncedAt: SYNCED,
    },
    last30: {
      remoteId: "blk-8",
      payloadHash: "7784abe4e3eda42d2b6e9cd85d3fb1ed4bfa0124a858a09b917665b1993abbf3",
      syncedAt: SYNCED,
    },
    last7: {
      remoteId: "blk-7",
      payloadHash: "e149074ac7a5a3f90653f73c7db823ea3ce0a75ec39d34f75cc60cc287038e83",
      syncedAt: SYNCED,
    },
    "month:2026-09": {
      remoteId: "blk-12",
      payloadHash: "724c6d83a92f72e4e5745a91a9461c4139f5287fd5285083708fee0092dd8dba",
      syncedAt: SYNCED,
    },
    "month:2026-10": {
      remoteId: "blk-11",
      payloadHash: "bc7222c921188bac5a47cfb2af9387052bf614baeb28340d0b73651c9dc3104c",
      syncedAt: SYNCED,
    },
    pricing: {
      remoteId: "blk-10",
      payloadHash: "5f2951bda499e46015afedca276babc06f9b514e24964e3ab90d664c98bf6304",
      syncedAt: SYNCED,
    },
    root: {
      remoteId: "blk-2",
      payloadHash: "31d911dd6a2b6e1bbb36eec8c110d6738cd44d36a8cb0064e41578f082fbac3a",
      syncedAt: SYNCED,
    },
    summary: {
      remoteId: "blk-3",
      payloadHash: "e93ad5537fa34a1dc0c7e358685e6cd11fca59e913cfa91d7075d95c6469fb6f",
      syncedAt: SYNCED,
    },
    "table:activity": {
      remoteId: "00000000-0000-4000-8000-000000000002",
      payloadHash: null,
      syncedAt: SYNCED,
    },
    "table:activity:columns": {
      remoteId: "00000000-0000-4000-8000-000000000002",
      payloadHash: "46afb7eae3db",
      syncedAt: SYNCED,
    },
    "table:activity:rebuilt": { remoteId: null, payloadHash: null, syncedAt: SYNCED },
    "table:activity:view": {
      remoteId: "00000000-0000-4000-8000-000000000002",
      payloadHash: "1",
      syncedAt: SYNCED,
    },
    "table:hours": {
      remoteId: "00000000-0000-4000-8000-000000000004",
      payloadHash: null,
      syncedAt: SYNCED,
    },
    "table:hours:columns": {
      remoteId: "00000000-0000-4000-8000-000000000004",
      payloadHash: "76dc1fd75040",
      syncedAt: SYNCED,
    },
    "table:hours:rebuilt": { remoteId: null, payloadHash: null, syncedAt: SYNCED },
    "table:hours:view": {
      remoteId: "00000000-0000-4000-8000-000000000004",
      payloadHash: "1",
      syncedAt: SYNCED,
    },
    "table:prompts": {
      remoteId: "00000000-0000-4000-8000-000000000003",
      payloadHash: null,
      syncedAt: SYNCED,
    },
    "table:prompts:columns": {
      remoteId: "00000000-0000-4000-8000-000000000003",
      payloadHash: "60bcfe5946cd",
      syncedAt: SYNCED,
    },
    "table:prompts:rebuilt": { remoteId: null, payloadHash: null, syncedAt: SYNCED },
    "table:prompts:view": {
      remoteId: "00000000-0000-4000-8000-000000000003",
      payloadHash: "1",
      syncedAt: SYNCED,
    },
    "table:usage": {
      remoteId: "00000000-0000-4000-8000-000000000001",
      payloadHash: null,
      syncedAt: SYNCED,
    },
    "table:usage:columns": {
      remoteId: "00000000-0000-4000-8000-000000000001",
      payloadHash: "918c7088e127",
      syncedAt: SYNCED,
    },
    "table:usage:rebuilt": { remoteId: null, payloadHash: null, syncedAt: SYNCED },
    "table:usage:view": {
      remoteId: "00000000-0000-4000-8000-000000000001",
      payloadHash: "1",
      syncedAt: SYNCED,
    },
    today: {
      remoteId: "blk-6",
      payloadHash: "d5e71d93ec774fdd74cb17d65f791284df03926588fed659946c683b46e3bee0",
      syncedAt: SYNCED,
    },
    usage: {
      remoteId: "blk-4",
      payloadHash: "a8bd8cea21de216175782d16de16a6377e78422f6f25f4c1014ae10bec8ab3a6",
      syncedAt: SYNCED,
    },
  });

  assert.equal(
    fake.find(boardId, "Last 30 days")?.content,
    "# Last 30 days\n≈ $13.25 API-equivalent · 6 requests · 0 prompts · 7.5K tokens · cost basis cc_allocated · 390 unpriced tokens\n\n## By project\n\n| Project | Requests | API cost | Input | Output | Cache read | Cache write |\n|---|---:|---:|---:|---:|---:|---:|\n| other | 2 | $9.00 | 200 | 20 | 2,000 | 500 |\n| app | 4 | $4.25 | 310 | 460 | 3,000 | 1,050 |\n\n## Largest rows (project × model)\n\n| Project | Model | Requests | API cost | Input | Output | Cache read | Cache write |\n|---|---|---:|---:|---:|---:|---:|---:|\n| other | claude-opus-5 | 2 | $9.00 | 200 | 20 | 2,000 | 500 |\n| app | claude-opus-5 | 3 | $4.25 | 300 | 380 | 3,000 | 750 |\n| app | claude-mystery-9 | 1 | n/a | 10 | 80 | 0 | 300 |\n\nEvery day, project and model is in the tables `Usage by day` and `Activity by day` on this board.\n",
  );

  // what the two re-pinned hashes below cover: the stored text of the root and of the agent guide
  assert.ok(
    fake
      .find(boardId, "AI Usage — Corlecti Meter")
      ?.content.startsWith("This map is written by **Corlecti Meter**, a local tool on the owner's Mac"),
  );
  assert.ok(fake.find(boardId, "AI Usage — Corlecti Meter")?.content.includes("the newest first"));
  assert.equal(
    fake.find(boardId, "October 2026")?.content,
    "# October 2026\n≈ $13.25 API-equivalent · 6 requests · 0 prompts · 7.5K tokens · cost basis cc_allocated · 390 unpriced tokens\n\n## By project\n\n| Project | Requests | API cost | Input | Output | Cache read | Cache write |\n|---|---:|---:|---:|---:|---:|---:|\n| other | 2 | $9.00 | 200 | 20 | 2,000 | 500 |\n| app | 4 | $4.25 | 310 | 460 | 3,000 | 1,050 |\n\n## Largest rows (project × model)\n\n| Project | Model | Requests | API cost | Input | Output | Cache read | Cache write |\n|---|---|---:|---:|---:|---:|---:|---:|\n| other | claude-opus-5 | 2 | $9.00 | 200 | 20 | 2,000 | 500 |\n| app | claude-opus-5 | 3 | $4.25 | 300 | 380 | 3,000 | 750 |\n| app | claude-mystery-9 | 1 | n/a | 10 | 80 | 0 | 300 |\n\nEvery day, project and model is in the tables `Usage by day` and `Activity by day` on this board.\n",
  );
  assert.equal(
    fake.find(boardId, "Activity since September 2026")?.content,
    "# Activity since September 2026\n1 prompts on 1 active days · 6 requests\n\n| Month | Prompts | Requests | Active days |\n|---|---:|---:|---:|\n| 2026-10 | 0 | 6 | 0 |\n| 2026-09 | 1 | 0 | 1 |\n\nEvery day is in the table `Activity by day` on this board.\n",
  );
  assert.ok(
    fake
      .find(boardId, "How agents read this map")
      ?.content.startsWith("# How agents read this map\n\n## Reading the tables\n"),
  );

  const blocks = Object.fromEntries(
    (fake.boards.get(boardId)?.blocks ?? []).map((b) => [
      b.title,
      { meta: b.metaDescription, sha256: createHash("sha256").update(b.content).digest("hex") },
    ]),
  );
  assert.deepEqual(blocks, {
    "AI Usage — Corlecti Meter": {
      meta: "API-equivalent AI usage, written by Corlecti Meter. Start here.",
      sha256: "24aae020f38e4caf7774ebbbe8113655aa028869734b9eb65634a466dbe8eeb9",
    },
    Summary: {
      meta: "Today, last 7 and 30 days, how to read this map, pricing",
      sha256: "2b398a45b8b15c34cf5241554444b5136ac314a09297320b5b8d60858b29d11d",
    },
    Usage: {
      meta: "One block per calendar month, the newest first",
      sha256: "c79451bf9ece35fef0991430167eabb3515427c1a00c5fa4e4cb71afa6bbc555",
    },
    "Activity since September 2026": {
      meta: "1 prompts on 1 active days since September 2026",
      sha256: "20f725f84fd8a2c55b6e7be4c41cdc839a60dc9222b4cbb9b8f2a60b1ca2ed65",
    },
    "Today · 2026-10-09": {
      meta: "≈ $0.00 API · 0 tokens · 0 requests",
      sha256: "b047670b715ea7fad512ad339c85a6255ebc14bf7100c58dbaf808ad4995fdcc",
    },
    "Last 7 days": {
      meta: "≈ $0.00 API · 0 tokens · 0 requests",
      sha256: "2010ea8dfafe0b7ec144124629497bfd5c6aec0e25c9b71db65ed525ea2249cd",
    },
    "Last 30 days": {
      meta: "≈ $13.25 API · 7.5K tokens · 6 requests · top: app",
      sha256: "59c8e0bd94a0bd71c2cdd4ac54003adc3e5d19379d3efff0fb8decbd0c170a8b",
    },
    "How agents read this map": {
      meta: "How to read the data tables: columns, keys, money, coverage, privacy",
      sha256: "e3a381e77d74b390d733714ceefa1d08ba9fe1e84864f6f3a34ae9b98e4b780d",
    },
    "Pricing & basis": {
      meta: "price table 2026-12-21 · 23 models",
      sha256: "f44b11f81754da15d549970e74dabeec86d023a10379d9c57b8638f38e4247eb",
    },
    "October 2026": {
      meta: "≈ $13.25 API · 7.5K tokens · 6 requests · top: app",
      sha256: "e031eb9f5a5bd889a223c6eb1b307c34185418998cb45b44ddb39158e01bcbeb",
    },
    "September 2026": {
      meta: "≈ $0.00 API · 0 tokens · 0 requests",
      sha256: "1f83a31dc794b7682ea2dbdf60bb82ae388a34d7f623cdf06c3f66604d8b9385",
    },
  });

  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^0 writes, 11 unchanged, \d+ calls$/m);
});
