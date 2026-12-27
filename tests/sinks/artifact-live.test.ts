import assert from "node:assert/strict";
import { test } from "node:test";
import { createLive, type LiveState } from "../../src/sinks/dashboard/web/live.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";

const BOARD = "00000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-10-09T12:00:00Z");

const USAGE_COLUMNS = (
  [
    ["date", "date"],
    ["host", "text"],
    ["tool", "text"],
    ["project", "text"],
    ["model", "text"],
    ["requests", "integer"],
    ["input", "integer"],
    ["output", "integer"],
    ["cache_read", "integer"],
    ["cache_write", "integer"],
    ["unpriced_tokens", "integer"],
    ["cost_usd", "money"],
    ["cost_logged_usd", "money"],
    ["cost_basis", "text"],
  ] as [string, string][]
).map(([id, type]) => ({ id, name: id, type }));
const ACTIVITY_COLUMNS = (
  [
    ["date", "date"],
    ["host", "text"],
    ["prompts", "integer"],
    ["requests", "integer"],
    ["sessions", "integer"],
  ] as [string, string][]
).map(([id, type]) => ({ id, name: id, type }));

function dataset(slot: string, id: string, columns: unknown[], lastWriteAt: string, rowCount = 1) {
  return {
    id,
    blockId: `b-${id}`,
    attached: true,
    columns,
    timezone: "UTC",
    view: {},
    sourceLabel: `corlecti-meter:${slot}@1`,
    rowCount,
    lastWriteAt,
    schemaVersion: "v1",
  };
}

function list(usageWrite = "2026-10-09T11:00:00.000Z", datasets?: unknown[]) {
  return {
    payload: {
      contract: "map-datasets@1",
      untrusted: true,
      datasets: datasets ?? [
        dataset("usage", "u1", USAGE_COLUMNS, usageWrite),
        dataset("activity", "a1", ACTIVITY_COLUMNS, "2026-10-09T10:00:00.000Z"),
      ],
    },
  };
}

function usageRow(project: string): unknown[] {
  return [
    "k1",
    "2026-10-08",
    "h",
    "claude_code",
    project,
    "claude-opus-5-5",
    "4",
    "100",
    "460",
    "5000",
    "2000",
    "0",
    "425",
    "425",
    "logged",
  ];
}

function page(columns: string[], rows: unknown[][], cursor: string | null = null) {
  return { payload: { columns, rows, truncated: cursor !== null, cursor } };
}

const USAGE_PAGE_COLUMNS = ["key", ...USAGE_COLUMNS.map((c) => c.id)];
const ACTIVITY_PAGE_COLUMNS = ["key", ...ACTIVITY_COLUMNS.map((c) => c.id)];

interface Harness {
  states: LiveState[];
  calls: { tool: string; input: Record<string, unknown> }[];
  waits: number[];
  deliver(event: unknown): void;
  live: ReturnType<typeof createLive>;
}

function harness(
  answer: (tool: string, input: Record<string, unknown>, n: number) => unknown,
  random = 0.5,
): Harness {
  let handler: (event: unknown) => void = () => {};
  const calls: Harness["calls"] = [];
  const waits: number[] = [];
  const states: LiveState[] = [];
  const mcp = {
    watchTool(_server: string, _tool: string, _input: unknown, h: (event: unknown) => void) {
      handler = h;
      return () => {};
    },
    async callTool(_server: string, tool: string, input: Record<string, unknown>) {
      calls.push({ tool, input });
      return answer(tool, input, calls.length);
    },
  };
  const live = createLive(
    {
      mcp,
      server: "Corlecti Map",
      boardId: BOARD,
      now: () => NOW,
      random: () => random,
      wait: async (ms) => {
        waits.push(ms);
      },
    },
    (s) => states.push(s),
  );
  return { states, calls, waits, deliver: (e) => handler(e), live };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

function standard(tool: string, input: Record<string, unknown>): unknown {
  if (tool !== "query_dataset") throw new Error(`unexpected ${tool}`);
  if (input.datasetId === "u1") return page(USAGE_PAGE_COLUMNS, [usageRow("app")]);
  return page(ACTIVITY_PAGE_COLUMNS, [["k1", "2026-10-08", "h", "3", "4", "1"]]);
}

test("two tables are read into one ok state whose data is the decoded literal rows", async () => {
  const h = harness(standard);
  h.live.start();
  h.deliver({ type: "data", result: { ...list(), cache: { storedAt: Date.parse("2026-10-09T11:30:00Z") } } });
  await settle();
  const ok = h.states.filter((s) => s.kind === "ok");
  assert.equal(ok.length, 1);
  const state = ok[0];
  assert.ok(state?.kind === "ok");
  assert.deepEqual(state.data, {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-09",
    asOf: { source: "board", at: "2026-10-09T11:00:00.000Z", readAt: "2026-10-09T11:30:00.000Z" },
    usage: [
      {
        date: "2026-10-08",
        host: "h",
        tool: "claude_code",
        project: "app",
        model: "claude-opus-5-5",
        requests: 4,
        input: 100,
        output: 460,
        cache_read: 5000,
        cache_write: 2000,
        unpriced_tokens: 0,
        cost_usd: 425,
        cost_logged_usd: 425,
        cost_basis: "logged",
      },
    ],
    activity: [{ date: "2026-10-08", host: "h", prompts: 3, requests: 4, sessions: 1 }],
    skipped: {},
    refused: {},
  });
  assert.deepEqual(state.lines, []);
  assert.deepEqual(h.calls[0]?.input, { boardId: BOARD, datasetId: "u1", query: { limit: 200 } });
});

test("a board with no usage table gives a line and no ok state", async () => {
  const h = harness(standard);
  h.live.start();
  h.deliver({
    type: "data",
    result: list("x", [dataset("activity", "a1", ACTIVITY_COLUMNS, "2026-10-09T10:00:00.000Z")]),
  });
  await settle();
  assert.equal(
    h.states.some((s) => s.kind === "ok"),
    false,
  );
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "denied");
  assert.match(last.text, /no usage table/);
});

test("needs_reauth after an ok state gives denied and drops the data", async () => {
  const h = harness(standard);
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  h.deliver({ type: "error", error: { code: "needs_reauth", message: "x" } });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "denied");
  assert.equal(last.code, "needs_reauth");
  assert.equal(last.text, "Reconnect Corlecti Map in claude.ai Settings → Connectors.");
  assert.ok(!("data" in last));
  // a later delivery that is only an unchanged list reads the tables again: the data was dropped
  h.deliver({ type: "data", result: list() });
  await settle();
  assert.equal(h.states[h.states.length - 1]?.kind, "ok");
});

test("server_unavailable keeps the last good data and retries exactly once after the wait", async () => {
  let failures = 0;
  const h = harness((tool, input) => {
    if (tool === "list_datasets") {
      failures += 1;
      throw { code: "server_unavailable", retryable: true, message: "down" };
    }
    return standard(tool, input);
  }, 0.5);
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  h.deliver({ type: "error", error: { code: "server_unavailable", retryable: true, message: "down" } });
  await settle();
  assert.deepEqual(h.waits, [2000]);
  assert.equal(failures, 1);
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.equal(last.data.usage.length, 1);
  assert.match(last.lines.join("\n"), /the board did not answer; shown as of 2026-10-09 12:00 UTC/);
});

test("retryAfterMs is the wait when the error names one", async () => {
  const h = harness(() => {
    throw { code: "server_unavailable", retryable: true, message: "down" };
  });
  h.live.start();
  h.deliver({
    type: "error",
    error: { code: "server_unavailable", retryable: true, retryAfterMs: 7000, message: "down" },
  });
  await settle();
  assert.deepEqual(h.waits, [7000]);
});

test("approval_required gives needs-approval and approve makes exactly one list call", async () => {
  const h = harness((tool, input) => (tool === "list_datasets" ? list() : standard(tool, input)));
  h.live.start();
  h.deliver({ type: "error", error: { code: "approval_required", message: "ask" } });
  await settle();
  assert.equal(h.states[h.states.length - 1]?.kind, "needs-approval");
  assert.equal(h.calls.length, 0);
  h.live.approve();
  await settle();
  assert.equal(h.calls.filter((c) => c.tool === "list_datasets").length, 1);
  assert.deepEqual(h.calls[0], { tool: "list_datasets", input: { boardId: BOARD } });
  assert.equal(h.states[h.states.length - 1]?.kind, "ok");
});

test("a lastWriteAt that changes during a read is read once more, then ok", async () => {
  let h: Harness;
  let first = true;
  h = harness((tool, input) => {
    if (input.datasetId === "u1" && first) {
      first = false;
      h.deliver({ type: "data", result: list("2026-10-09T11:05:00.000Z") });
      return page(USAGE_PAGE_COLUMNS, [usageRow("old")]);
    }
    if (input.datasetId === "u1") return page(USAGE_PAGE_COLUMNS, [usageRow("new")]);
    return standard(tool, input);
  });
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  assert.equal(h.calls.filter((c) => c.input.datasetId === "u1").length, 2);
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.equal(last.data.usage[0]?.project, "new");
  assert.equal(last.data.asOf.at, "2026-10-09T11:05:00.000Z");
  assert.deepEqual(last.lines, []);
});

test("a second mismatch keeps the last good read and says the table was being written", async () => {
  let h: Harness;
  let writes = 0;
  h = harness((tool, input) => {
    if (input.datasetId === "u1") {
      writes += 1;
      if (writes === 2 || writes === 3) {
        h.deliver({ type: "data", result: list(`2026-10-09T11:0${writes}:00.000Z`) });
        return page(USAGE_PAGE_COLUMNS, [usageRow(`w${writes}`)]);
      }
      return page(USAGE_PAGE_COLUMNS, [usageRow("good")]);
    }
    return standard(tool, input);
  });
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  const good = h.states[h.states.length - 1];
  assert.ok(good?.kind === "ok");
  assert.equal(good.data.usage[0]?.project, "good");
  h.deliver({ type: "data", result: list("2026-10-09T11:01:00.000Z") });
  await settle();
  const stale = h.states.find((s) => s.kind === "ok" && s.lines.length > 0);
  assert.ok(stale?.kind === "ok");
  assert.equal(stale.data.usage[0]?.project, "good");
  assert.match(stale.lines.join("\n"), /the table was being written; shown as of the previous read/);
});

test("a table of 101 pages is refused as larger than this page reads", async () => {
  let page_n = 0;
  const h = harness((tool, input) => {
    if (input.datasetId === "a1") {
      page_n += 1;
      return page(ACTIVITY_PAGE_COLUMNS, [], `c${page_n}`);
    }
    return standard(tool, input);
  });
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  assert.equal(page_n, 100);
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.equal(last.data.activity, undefined);
  assert.equal(last.data.refused.activity, "the table is larger than this page reads");
});

test("a page with truncated and no cursor refuses the slot", async () => {
  const h = harness((tool, input) =>
    input.datasetId === "a1"
      ? { payload: { columns: ACTIVITY_PAGE_COLUMNS, rows: [], truncated: true, cursor: null } }
      : standard(tool, input),
  );
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.equal(last.data.refused.activity, "the table is larger than this page reads");
});

test("a second list delivery with unchanged tables makes no query_dataset call", async () => {
  const h = harness(standard);
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  const before = h.calls.length;
  assert.equal(before, 2);
  h.deliver({ type: "data", result: list() });
  await settle();
  assert.equal(h.calls.length, before);
  assert.equal(h.states[h.states.length - 1]?.kind, "ok");
});

test("a project name that is markup renders as text, never as a script", async () => {
  const h = harness((tool, input) =>
    input.datasetId === "u1"
      ? page(USAGE_PAGE_COLUMNS, [usageRow("<script>x</script>")])
      : standard(tool, input),
  );
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.equal(last.data.usage[0]?.project, "<script>x</script>");
  const html = renderPage(model(last.data));
  assert.ok(!html.includes("<script>x"));
  assert.ok(html.includes("&lt;script&gt;x"));
});

test("a payload without the contract gives a line and no crash", async () => {
  const h = harness(standard);
  h.live.start();
  h.deliver({ type: "data", result: { payload: { datasets: [] } } });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "denied");
  assert.match(last.text, /unexpected shape/);
  // after a good read, a bad payload keeps the last good data and adds the line
  h.deliver({ type: "data", result: list() });
  await settle();
  h.deliver({ type: "data", result: { payload: "not json" } });
  await settle();
  const kept = h.states[h.states.length - 1];
  assert.ok(kept?.kind === "ok");
  assert.equal(kept.data.usage.length, 1);
  assert.match(kept.lines.join("\n"), /unexpected shape/);
});

test("the payload may be an object, a JSON string or the first text block; anything else is refused", async () => {
  const body = list().payload;
  for (const result of [
    { payload: body },
    { payload: JSON.stringify(body) },
    { content: [{ type: "text", text: JSON.stringify(body) }] },
  ]) {
    const h = harness(standard);
    h.live.start();
    h.deliver({ type: "data", result });
    await settle();
    assert.equal(h.states[h.states.length - 1]?.kind, "ok");
  }
  for (const result of [
    null,
    7,
    {},
    { payload: 5 },
    { payload: [1] },
    { content: [] },
    { content: [{ text: 4 }] },
  ]) {
    const h = harness(standard);
    h.live.start();
    h.deliver({ type: "data", result });
    await settle();
    assert.equal(
      h.states.some((s) => s.kind === "ok"),
      false,
    );
    assert.equal(h.states[h.states.length - 1]?.kind, "denied");
  }
});

test("a query page given as a JSON string is read as well", async () => {
  const h = harness((tool, input) =>
    input.datasetId === "u1"
      ? {
          content: [
            { type: "text", text: JSON.stringify(page(USAGE_PAGE_COLUMNS, [usageRow("app")]).payload) },
          ],
        }
      : standard(tool, input),
  );
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  assert.equal(h.states[h.states.length - 1]?.kind, "ok");
});

test("a missing connector gives no-mcp, and a blocked one gives the not-allowed text", async () => {
  const states: LiveState[] = [];
  createLive(
    {
      mcp: null,
      server: "Corlecti Map",
      boardId: BOARD,
      now: () => NOW,
      random: () => 0,
      wait: async () => {},
    },
    (s) => states.push(s),
  ).start();
  assert.deepEqual(states, [{ kind: "no-mcp" }]);
  const h = harness(standard);
  h.live.start();
  h.deliver({ type: "error", error: { code: "blocked_by_policy", message: "x" } });
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "denied");
  assert.equal(last.text, "Reading the board is not allowed in this view.");
});

test("tool_error shows the error's message and keeps the data", async () => {
  const h = harness(standard);
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  h.deliver({ type: "error", error: { code: "tool_error", message: "board is <b>busy</b>" } });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.ok(last.lines.includes("board is <b>busy</b>"));
});

test("a fault line clears when a good delivery with unchanged tables follows", async () => {
  const h = harness((tool, input) => {
    if (tool === "list_datasets") throw { code: "server_unavailable", retryable: true, message: "down" };
    return standard(tool, input);
  });
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  h.deliver({ type: "error", error: { code: "server_unavailable", retryable: true, message: "down" } });
  await settle();
  const faulted = h.states[h.states.length - 1];
  assert.ok(faulted?.kind === "ok");
  assert.equal(faulted.lines.length, 1);
  h.deliver({ type: "data", result: list() });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.deepEqual(last.lines, []);
});

test("approval_required while data is shown keeps the data and adds the approval line", async () => {
  const h = harness((tool, input) => (tool === "list_datasets" ? list() : standard(tool, input)));
  h.live.start();
  h.deliver({ type: "data", result: list() });
  await settle();
  h.deliver({ type: "error", error: { code: "approval_required", message: "ask" } });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  assert.equal(last.data.usage.length, 1);
  assert.equal(last.approval, true);
  assert.ok(last.lines.includes("Reading the board needs your approval."));
  h.live.approve();
  await settle();
  const after = h.states[h.states.length - 1];
  assert.ok(after?.kind === "ok");
  assert.deepEqual(after.lines, []);
  assert.notEqual(after.approval, true);
});

test("a lastWriteAt that is not a date is not taken as the board's time", async () => {
  const garbage = [
    dataset("usage", "u1", USAGE_COLUMNS, "garbage"),
    dataset("activity", "a1", ACTIVITY_COLUMNS, "garbage"),
  ];
  const stored = Date.parse("2026-10-09T09:30:00Z");
  const withStored = harness(standard);
  withStored.live.start();
  withStored.deliver({ type: "data", result: { ...list("x", garbage), cache: { storedAt: stored } } });
  await settle();
  const a = withStored.states[withStored.states.length - 1];
  assert.ok(a?.kind === "ok");
  assert.equal(a.data.asOf.at, "2026-10-09T09:30:00.000Z");
  const without = harness(standard);
  without.live.start();
  without.deliver({ type: "data", result: list("x", garbage) });
  await settle();
  const b = without.states[without.states.length - 1];
  assert.ok(b?.kind === "ok");
  assert.equal(b.data.asOf.at, null);
});

test("a refused usage table says there is no usage table this page can read, then the reason", async () => {
  const columns = USAGE_COLUMNS.filter((c) => c.id !== "cost_usd");
  const h = harness(standard);
  h.live.start();
  h.deliver({
    type: "data",
    result: list("x", [dataset("usage", "u1", columns, "2026-10-09T11:00:00.000Z")]),
  });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "denied");
  assert.equal(
    last.text,
    'the board has no usage table this page can read: required column "cost_usd" is missing',
  );
});

test("retryAfterMs is capped at 60 seconds", async () => {
  const h = harness(() => {
    throw { code: "server_unavailable", retryable: true, message: "down" };
  });
  h.live.start();
  h.deliver({
    type: "error",
    error: { code: "server_unavailable", retryable: true, retryAfterMs: 3600000, message: "down" },
  });
  await settle();
  assert.deepEqual(h.waits, [60000]);
});

test("an activity table without a sessions column does not offer the Sessions metric", async () => {
  const columns = ACTIVITY_COLUMNS.filter((c) => c.id !== "sessions");
  const h = harness((_tool, input) => {
    if (input.datasetId === "u1") return page(USAGE_PAGE_COLUMNS, [usageRow("app")]);
    return page(["key", "date", "host", "prompts", "requests"], [["k1", "2026-10-08", "h", "3", "4"]]);
  });
  h.live.start();
  h.deliver({
    type: "data",
    result: list("2026-10-09T11:00:00.000Z", [
      dataset("usage", "u1", USAGE_COLUMNS, "2026-10-09T11:00:00.000Z"),
      dataset("activity", "a1", columns, "2026-10-09T10:00:00.000Z"),
    ]),
  });
  await settle();
  const last = h.states[h.states.length - 1];
  assert.ok(last?.kind === "ok");
  const html = renderPage(model(last.data));
  assert.match(html, /data-set-metric="prompts"/);
  assert.doesNotMatch(html, /data-set-metric="sessions"/);
  assert.doesNotMatch(html, /data-tipcol="sessions"/);
});
