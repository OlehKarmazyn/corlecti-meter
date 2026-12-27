import assert from "node:assert/strict";
import { test } from "node:test";
import { openStore, upsertSession } from "../../src/store/index.js";
import { dropSyncRow } from "../../src/store/sync-state.js";
import { clearLedger, putLedger, rebuiltKey } from "../../src/store/table-ledger.js";
import { countsOf } from "../../src/tables/table-plan.js";
import { common, runWith } from "./cli-helpers.js";
import { boardText, type Scene, scene, seedRemote, tableRows, wireText } from "./targets-helpers.js";

// A second computer (config `remotes`, label `workstation`) and the boards. The board of target `default` ("all", no label of
// its own) shows a row per computer. A target with a `hostLabel` of its own, or with a project list, says one name for all of
// them: the label of the second computer reaches it neither in a row nor in a request, and the figures of one day, project
// and model add up. `site` has 500 000 input tokens on 2026-10-05 here, and gets 250 000 more from the second computer.

const LATER = { now: "2026-10-09T13:00:00Z" };

async function publish(s: Scene, now = "2026-10-09T12:00:00Z"): Promise<{ out: string; err: string }> {
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env, { now });
  assert.equal(run.code, 0, run.err);
  return run;
}

const usage = (s: Scene, board: string): Record<string, unknown>[] =>
  tableRows(s.server, board, "Usage by day");

/** [host, project, requests, input] of the usage rows of 2026-10-05, sorted. */
const october5 = (s: Scene, board: string): string[] =>
  usage(s, board)
    .filter((row) => row.date === "2026-10-05" && row.project === "site")
    .map((row) => [row.host, row.project, row.requests, row.input].join(" "))
    .sort();

const sum = (rows: Record<string, unknown>[], column: string): number =>
  rows.reduce((total, row) => total + Number(row[column] ?? 0), 0);

for (const [what, options, host] of [
  ["a label of its own", { projects: "all", hostLabel: "neutral" }, "neutral"],
  ["a project list", { projects: ["site"] }, "testhost"],
  ["both", { projects: ["site"], byHour: false, hostLabel: "neutral" }, "neutral"],
] as const) {
  test(`a target with ${what} never carries the label of a second computer, and its figures are added`, async () => {
    const s = await scene({
      ...options,
      projects: options.projects === "all" ? "all" : [...options.projects],
    });
    seedRemote(s.env, "site", { tsUtc: "2026-10-05T11:00:00.000Z", input: 250_000 });
    seedRemote(s.env, "secret-alpha", { tsUtc: "2026-10-06T11:00:00.000Z", input: 250_000 });
    const run = await publish(s);
    assert.deepEqual(
      october5(s, s.boardA),
      ["testhost site 1 500000", "workstation site 1 250000"],
      "control: the board without a label of its own shows a row per computer",
    );

    assert.deepEqual(october5(s, s.boardB), [`${host} site 2 750000`]);
    assert.deepEqual([...new Set(usage(s, s.boardB).map((row) => row.host))], [host]);
    const everything = [boardText(s.fake, s.boardB), wireText(s.fake, s.boardB), run.err].join("\n");
    assert.ok(!everything.includes("workstation"), "the label is in a block or in a request");
    for (const column of ["requests", "input", "cost_usd"])
      assert.equal(sum(usage(s, s.boardB), column), sum(usage(s, s.boardA), column), column);
  });
}

/** The rows an older build left on the board of `public`: the second computer's under its own label, ledgered as written. */
function leaveOldRow(s: Scene, ledgered: boolean): string {
  const table = [...s.server.tables.values()].find(
    (t) => t.boardId === s.boardB && t.title === "Usage by day",
  );
  assert.ok(table);
  const key = "2026-10-05|workstation|claude_code|site|claude-opus-5-5";
  const values = {
    date: "2026-10-05",
    host: "workstation",
    tool: "claude_code",
    project: "site",
    model: "claude-opus-5-5",
    requests: 1,
    input: 250_000,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    unpriced_tokens: 0,
    cost_usd: 100,
    cost_logged_usd: 100,
    cost_basis: "logged",
  };
  const served = Object.fromEntries(
    Object.entries(values).map(([id, v]) => [id, typeof v === "number" ? String(v) : v]),
  );
  table.rows.set(key, served);
  const store = openStore(s.env.db);
  const sink = `corlecti-map:${s.boardB}`;
  if (ledgered) {
    const counts = countsOf("usage", values);
    putLedger(store, sink, "usage", [{ key, day: "2026-10-05", hash: "old", counts }], LATER.now);
  } else {
    // a rebuilt store knows nothing of what is on the board
    clearLedger(store, sink, "usage");
    dropSyncRow(store, sink, rebuiltKey("usage"));
  }
  store.close();
  return key;
}

test("rows an older build wrote under the second computer's label are added into the neutral row and removed by the next publish", async () => {
  const s = await scene();
  await publish(s);
  assert.deepEqual(october5(s, s.boardB), ["neutral site 1 500000"]);
  leaveOldRow(s, true);
  seedRemote(s.env, "site", { tsUtc: "2026-10-05T11:00:00.000Z", input: 250_000 });

  const run = await publish(s, LATER.now);
  assert.match(
    run.out,
    /^\[public\] Usage by day: rows added 0, changed 1, unchanged \d+, deleted 1, refused 0$/m,
  );
  assert.deepEqual(october5(s, s.boardB), ["neutral site 2 750000"]);
  assert.ok(!JSON.stringify(usage(s, s.boardB)).includes("workstation"));
  const again = await publish(s, "2026-10-09T14:00:00Z");
  assert.match(
    again.out,
    /^\[public\] Usage by day: rows added 0, changed 0, unchanged \d+, deleted 0, refused 0$/m,
  );
});

test("a rebuilt store finds those rows on the board too, by reading it without naming the label, and leaves another Mac's", async () => {
  const s = await scene();
  await publish(s);
  const old = leaveOldRow(s, false);
  const table = [...s.server.tables.values()].find(
    (t) => t.boardId === s.boardB && t.title === "Usage by day",
  );
  const other = "2026-10-05|macbook|claude_code|site|claude-opus-5-5";
  table?.rows.set(other, { ...table.rows.get(old), host: "macbook" });
  seedRemote(s.env, "site", { tsUtc: "2026-10-05T11:00:00.000Z", input: 250_000 });

  await publish(s, LATER.now);
  assert.ok(!wireText(s.fake, s.boardB).includes("workstation"), "the read names the label");
  await publish(s, "2026-10-09T14:00:00Z");
  assert.deepEqual(october5(s, s.boardB), ["macbook site 1 250000", "neutral site 2 750000"]);
});

test("the cost of a second computer's session without a request goes under the neutral label too", async () => {
  const s = await scene();
  const store = openStore(s.env.db);
  upsertSession(
    store,
    {
      sessionId: "remote-cost-only",
      tool: "claude_code",
      projectRoot: "/work/site",
      firstTs: "2026-10-05T12:00:00.000Z",
      lastTs: "2026-10-05T12:30:00.000Z",
      ccCostUsd: 3,
      ccModelUsage: "{}",
    },
    "remote:workstation",
  );
  store.close();
  await publish(s);
  assert.ok(
    usage(s, s.boardA).some((row) => row.host === "workstation" && row.cost_usd === "300"),
    "control: the other board shows it",
  );
  assert.ok(usage(s, s.boardB).some((row) => row.host === "neutral" && row.cost_usd === "300"));
  assert.ok(!wireText(s.fake, s.boardB).includes("workstation"));
});
