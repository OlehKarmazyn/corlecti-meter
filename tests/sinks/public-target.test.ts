import assert from "node:assert/strict";
import { test } from "node:test";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { readSyncRows } from "../../src/store/sync-state.js";
import { seedProject } from "../cli/rollup-helpers.js";
import { common, runWith } from "./cli-helpers.js";
import { boardText, HIDING, KEYS, type Scene, scene, tableRows, wireText } from "./targets-helpers.js";

// The privacy of a second board: the SAME store goes through target `default` ("all", every field) and target
// `public` (list ["site"], byHour false, hostLabel "neutral") in one fake map. Each test first shows on the default board
// that what the public board must not carry IS in the data (a control), then that the public board does not carry it.
// Hidden by the list: `secret-alpha`, `secret-beta` and the fixture project `app`. Visible: `site`, and `other`.
// The history is in the two data tables; the text blocks hold headline figures only.

const HIDDEN_NAMES = ["secret-alpha", "secret-beta"];

/** Everything a board holds or was sent: its text blocks, its table rows and every request body that named it. */
function everythingOn(s: Scene, boardId: string): string {
  const rows = [
    ...tableRows(s.server, boardId, "Usage by day"),
    ...tableRows(s.server, boardId, "Activity by day"),
  ];
  return [boardText(s.fake, boardId), JSON.stringify(rows), wireText(s.fake, boardId)].join("\n");
}

const requestsOf = (rows: Record<string, unknown>[], predicate: (row: Record<string, unknown>) => boolean) =>
  rows.filter(predicate).reduce((sum, row) => sum + Number(row.requests), 0);

async function published(options = HIDING): Promise<Scene> {
  const s = await scene(options);
  const result = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(result.code, 0, result.err);
  return s;
}

test("public: no project name outside the allowlist appears anywhere, hidden ones are in other", async () => {
  const s = await published();
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  const full = everythingOn(s, s.boardA);
  for (const name of HIDDEN_NAMES) assert.ok(full.includes(name), `control: ${name} is on the default board`);
  const fullRows = tableRows(s.server, s.boardA, "Usage by day");
  assert.ok(
    fullRows.some((row) => row.project === "app"),
    "control: the fixture project app is on the default board",
  );

  const everything = [everythingOn(s, s.boardB), run.out, run.err].join("\n");
  for (const name of HIDDEN_NAMES) assert.ok(!everything.includes(name), `${name} reached the public board`);
  const rows = tableRows(s.server, s.boardB, "Usage by day");
  for (const row of rows) assert.ok(["site", "other"].includes(String(row.project)), String(row.project));
  const october = (row: Record<string, unknown>): boolean => String(row.date).startsWith("2026-10");
  assert.equal(
    requestsOf(rows, (row) => october(row) && row.project === "site"),
    1,
  );
  assert.equal(
    requestsOf(rows, (row) => october(row) && row.project === "other"),
    8,
    "app 4, secret-alpha 1, secret-beta 1 and the fixture project other 2",
  );
});

test("public: byHour false leaves no by_hour on any body", async () => {
  const s = await published();
  for (const table of ["Usage by day", "Activity by day"]) {
    for (const row of tableRows(s.server, s.boardB, table)) {
      assert.deepEqual(
        Object.keys(row).filter((column) => /hour/.test(column)),
        [],
        table,
      );
    }
  }
  const datasetBodies = s.fake.wire
    .filter((call) => call.args.boardId === s.boardB && /_dataset$|_rows$/.test(call.tool))
    .map((call) => call.bodyText)
    .join("\n");
  assert.ok(datasetBodies.length > 0);
  assert.doesNotMatch(datasetBodies, /by_hour|"hour/);
});

test("public: the host is the target's label, never the default's", async () => {
  const s = await published();
  assert.ok(
    everythingOn(s, s.boardA).includes("testhost"),
    "control: the default board carries the computer label",
  );
  assert.ok(!everythingOn(s, s.boardB).includes("testhost"), "the public board names the computer");
  for (const table of ["Usage by day", "Activity by day"]) {
    const rows = tableRows(s.server, s.boardB, table);
    assert.ok(rows.length > 0, table);
    for (const row of rows) assert.equal(row.host, "neutral", table);
  }
});

test("public: nothing of the default target's key or sync_state rows is read or written", async () => {
  const s = await published();
  const rowsOfA = (): string => {
    const reader = openReader(s.env.db);
    assert.ok(reader);
    const rows = JSON.stringify([...readSyncRows(reader, `corlecti-map:${s.boardA}`)].sort());
    reader.close();
    return rows;
  };
  const before = rowsOfA();
  assert.ok(before.length > 100, "control: the default target has rows");
  const callsOnA = s.fake.wire.filter((c) => c.args.boardId === s.boardA).length;
  seedProject(s.env, "site", { tsUtc: "2026-10-06T10:00:00.000Z", input: 100_000 });
  s.asked.length = 0;
  const run = await runWith(s.registry, ["publish", "--target", "public", ...common(s.env)], s.env, {
    now: "2026-10-09T13:00:00Z",
  });
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /updated Last 30 days/);
  assert.deepEqual(s.asked, ["public"], "the default key was never asked for");
  assert.equal(rowsOfA(), before);
  assert.equal(s.fake.wire.filter((c) => c.args.boardId === s.boardA).length, callsOnA);
  const onB = s.fake.wire.filter((c) => c.args.boardId === s.boardB);
  assert.ok(onB.length > 0);
  for (const call of onB) assert.equal(call.authorization, `Bearer ${KEYS.public}`);
});

test("public: a hidden project's request is folded into other, so both boards hold the same total", async () => {
  const s = await published();
  const store = openStore(s.env.db);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T05:00:00.000Z",
      tool: "claude_code",
      sessionId: "edge",
      model: "claude-opus-5-5",
      messageId: "msg_edge",
      requestKey: "req_edge",
      input: 1,
      output: 1,
      projectRoot: "/work/secret-alpha",
      cwd: "/work/secret-alpha",
    },
  ]);
  store.close();
  const again = await runWith(s.registry, ["publish", ...common(s.env)], s.env, {
    now: "2026-10-09T13:00:00Z",
  });
  assert.equal(again.code, 0, again.err);
  const total = (board: string): number => requestsOf(tableRows(s.server, board, "Usage by day"), () => true);
  assert.equal(total(s.boardB), total(s.boardA), "the public board holds every request");
  assert.ok(!everythingOn(s, s.boardB).includes("secret-alpha"));
});

test("public: totals.projects and totals.sessions are counts only, no name", async () => {
  const s = await published();
  // no table carries a distinct count of projects, and a list target gets no session count either: `sessions` (started per
  // day) is an account-wide figure that folding cannot restrict, so the public board's cells are all null
  for (const [title, columns] of [
    ["Usage by day", ["date", "host", "tool", "project", "model", "requests"]],
    ["Activity by day", ["date", "host", "prompts", "requests"]],
  ] as const) {
    const named = new Set(tableRows(s.server, s.boardB, title).flatMap((row) => Object.keys(row)));
    for (const row of tableRows(s.server, s.boardB, title)) {
      assert.ok(row.sessions === undefined || row.sessions === null, `${title}: sessions is no number`);
    }
    for (const column of named) assert.notEqual(column, "projects", title);
    for (const column of columns) assert.ok(named.has(column), `${title} has ${column}`);
  }
  assert.doesNotMatch(everythingOn(s, s.boardB), /"projects"\s*:|"sessions"\s*:\s*[0-9"]/);
});

test("public: an empty list publishes nothing but other", async () => {
  const s = await published({ projects: [], byHour: false, hostLabel: "neutral" });
  assert.ok(everythingOn(s, s.boardA).includes("secret-alpha"), "control: the default board names it");
  const everything = everythingOn(s, s.boardB);
  for (const name of [...HIDDEN_NAMES, "site"])
    assert.ok(!everything.includes(name), `${name} is on the board`);
  for (const row of tableRows(s.server, s.boardB, "Usage by day")) assert.equal(row.project, "other");
});
