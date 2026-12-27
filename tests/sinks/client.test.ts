import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  createClient,
  type FetchLike,
  MAX_BODY_BYTES,
  McpError,
  SinkRefusal,
} from "../../src/sinks/corlecti-map/client.js";
import { parseShelf } from "../../src/sinks/corlecti-map/init.js";
import { parseOutline } from "../../src/sinks/corlecti-map/publish.js";

const URL_OK = "https://map.example.test/api/mcp";
const KEY = "mmap_test_fake";

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: { id: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
}

/** A fetch whose replies come from `reply(seen, n)` (n counts requests from 0); records what it was sent. */
function scripted(reply: (seen: Seen, n: number) => Response | Error): { fetch: FetchLike; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchFn: FetchLike = async (input, init) => {
    const entry: Seen = {
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: JSON.parse(String(init?.body)),
    };
    seen.push(entry);
    const result = reply(entry, seen.length - 1);
    if (result instanceof Error) throw result;
    return result;
  };
  return { fetch: fetchFn, seen };
}

function sse(message: unknown, headers: Record<string, string> = {}): Response {
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream", ...headers },
  });
}

function toolReply(id: number, text: string, isError = false): unknown {
  return {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) },
  };
}

const ok = (seen: Seen): Response =>
  seen.body.method === "initialize"
    ? sse({ jsonrpc: "2.0", id: seen.body.id, result: { protocolVersion: "2025-06-18" } })
    : sse(toolReply(seen.body.id, '{"ok":true}'));

test("client: an http:// URL is refused before any request", () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  assert.throws(
    () =>
      createClient({
        url: "http://map.example.test/api/mcp",
        key: KEY,
        allowedBoards: ["b1"],
        fetch: fetchFn,
      }),
    SinkRefusal,
  );
  assert.equal(seen.length, 0);
});

test("client: no key, an empty key, or no board refuses before any request", () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  assert.throws(
    () => createClient({ url: URL_OK, key: null, allowedBoards: ["b1"], fetch: fetchFn }),
    SinkRefusal,
  );
  assert.throws(
    () => createClient({ url: URL_OK, key: "", allowedBoards: ["b1"], fetch: fetchFn }),
    SinkRefusal,
  );
  assert.throws(
    () => createClient({ url: URL_OK, key: KEY, allowedBoards: [], fetch: fetchFn }),
    SinkRefusal,
  );
  assert.equal(seen.length, 0);
});

test("client: initialize then tools/call, with Bearer, JSON content type and SSE accept", async () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  const result = await client.callTool("get_board", { boardId: "b1", detail: "outline", format: "tree" });
  assert.deepEqual(
    seen.map((s) => s.body.method),
    ["initialize", "tools/call"],
  );
  assert.equal(seen[1]?.url, URL_OK);
  assert.equal(seen[1]?.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(seen[1]?.headers["Content-Type"], "application/json");
  assert.equal(seen[1]?.headers.Accept, "application/json, text/event-stream");
  assert.deepEqual(seen[1]?.body.params, {
    name: "get_board",
    arguments: { boardId: "b1", detail: "outline", format: "tree" },
  });
  assert.equal(result.isError, false);
  assert.deepEqual(result.json, { ok: true });
});

test("client: initialize runs once for many calls", async () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  await client.callTool("get_board", { boardId: "b1" });
  await client.callTool("get_board", { boardId: "b1" });
  assert.deepEqual(
    seen.map((s) => s.body.method),
    ["initialize", "tools/call", "tools/call"],
  );
});

test("client: an isError result comes back as a result, not an exception", async () => {
  const { fetch: fetchFn } = scripted((seen) =>
    seen.body.method === "initialize" ? ok(seen) : sse(toolReply(seen.body.id, "Board not found", true)),
  );
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  const result = await client.callTool("get_board", { boardId: "b1" });
  assert.equal(result.isError, true);
  assert.equal(result.text, "Board not found");
});

test("client: a JSON-RPC error and a plain JSON reply body are both understood", async () => {
  const rpcError = scripted((seen) =>
    seen.body.method === "initialize"
      ? ok(seen)
      : sse({ jsonrpc: "2.0", id: seen.body.id, error: { code: -32602, message: "bad params" } }),
  );
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: rpcError.fetch });
  await assert.rejects(client.callTool("get_board", { boardId: "b1" }), /bad params/);

  const plain = scripted((seen) =>
    seen.body.method === "initialize"
      ? ok(seen)
      : new Response(JSON.stringify(toolReply(seen.body.id, '{"n":1}')), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
  );
  const other = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: plain.fetch });
  assert.deepEqual((await other.callTool("get_board", { boardId: "b1" })).json, { n: 1 });
});

test("client: a read is retried once on a network error and once on HTTP 503", async () => {
  let failures = 0;
  const flaky = scripted((seen) => {
    if (seen.body.method === "initialize") return ok(seen);
    failures++;
    return failures === 1 ? new TypeError("fetch failed") : ok(seen);
  });
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: flaky.fetch });
  const result = await client.callTool("get_board", { boardId: "b1" });
  assert.deepEqual(result.json, { ok: true });
  assert.equal(flaky.seen.filter((s) => s.body.method === "tools/call").length, 2);

  let n = 0;
  const down = scripted((seen) => {
    if (seen.body.method === "initialize") return ok(seen);
    n++;
    return new Response("unavailable", { status: 503 });
  });
  const stuck = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: down.fetch });
  await assert.rejects(stuck.callTool("get_board", { boardId: "b1" }), (error: Error) => {
    assert.ok(error instanceof McpError);
    assert.equal((error as McpError).status, 503);
    return true;
  });
  assert.equal(n, 2, "one retry, no more");
});

test("client: a write is never re-sent, whatever went wrong", async () => {
  for (const tool of ["apply_map", "update_blocks", "create_board"]) {
    const lost = scripted((seen) =>
      seen.body.method === "initialize" ? ok(seen) : new TypeError("fetch failed"),
    );
    const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: lost.fetch });
    await assert.rejects(client.callTool(tool, { boardId: "b1" }), McpError);
    assert.equal(lost.seen.filter((s) => s.body.method === "tools/call").length, 1, tool);

    const broken = scripted((seen) =>
      seen.body.method === "initialize" ? ok(seen) : new Response("boom", { status: 502 }),
    );
    const other = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: broken.fetch });
    await assert.rejects(other.callTool(tool, { boardId: "b1" }), McpError);
    assert.equal(broken.seen.filter((s) => s.body.method === "tools/call").length, 1, tool);
  }
});

test("client: Idempotency-Key is sent only when asked for", async () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  await client.callTool("apply_map", { boardId: "b1" }, { idempotencyKey: "abc123" });
  await client.callTool("update_blocks", { boardId: "b1" });
  const calls = seen.filter((s) => s.body.method === "tools/call");
  assert.equal(calls[0]?.headers["Idempotency-Key"], "abc123");
  assert.equal(calls[1]?.headers["Idempotency-Key"], undefined);
});

test("client: a session id the server hands out is echoed back", async () => {
  const { fetch: fetchFn, seen } = scripted((s) =>
    s.body.method === "initialize"
      ? sse({ jsonrpc: "2.0", id: s.body.id, result: {} }, { "mcp-session-id": "sess-1" })
      : sse(toolReply(s.body.id, "{}")),
  );
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  await client.callTool("get_board", { boardId: "b1" });
  assert.equal(seen[1]?.headers["Mcp-Session-Id"], "sess-1");
});

test("client: a board id outside the allowed set is refused before the request, deep in the arguments too", async () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  await assert.rejects(client.callTool("get_board", { boardId: "other" }), SinkRefusal);
  await assert.rejects(client.callTool("create_board", { name: "x", parentBoardId: "other" }), SinkRefusal);
  await assert.rejects(
    client.callTool("apply_map", { boardId: "b1", document: { nodes: [{ linkedBoardId: "other" }] } }),
    SinkRefusal,
  );
  assert.equal(seen.length, 0);
  client.allowBoard("other");
  await client.callTool("get_board", { boardId: "other" });
  assert.equal(seen.filter((s) => s.body.method === "tools/call").length, 1);
});

test("client: a body over 200 KB is refused before the request", async () => {
  const { fetch: fetchFn, seen } = scripted(ok);
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  assert.equal(MAX_BODY_BYTES, 200_000);
  await assert.rejects(
    client.callTool("update_blocks", { boardId: "b1", items: ["x".repeat(MAX_BODY_BYTES)] }),
    SinkRefusal,
  );
  assert.equal(seen.length, 0);
});

test("client: the key never appears in an error message, even when the server echoes it", async () => {
  const echo = scripted((seen) =>
    seen.body.method === "initialize" ? ok(seen) : new Response(`bad credentials ${KEY}`, { status: 401 }),
  );
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: echo.fetch });
  await assert.rejects(client.callTool("get_board", { boardId: "b1" }), (error: Error) => {
    assert.ok(!error.message.includes(KEY));
    assert.match(error.message, /401/);
    return true;
  });
  const rpc = scripted((seen) =>
    seen.body.method === "initialize"
      ? ok(seen)
      : sse({ jsonrpc: "2.0", id: seen.body.id, error: { code: 1, message: `key ${KEY} rejected` } }),
  );
  const other = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: rpc.fetch });
  await assert.rejects(other.callTool("get_board", { boardId: "b1" }), (error: Error) => {
    assert.ok(!error.message.includes(KEY));
    return true;
  });
});

test("client: an HTTP error body with the key straddling the 200-char cut shows no part of the key", async () => {
  for (const pad of [150, 185, 190, 195, 199]) {
    const echo = scripted((seen) =>
      seen.body.method === "initialize"
        ? ok(seen)
        : new Response(`${"x".repeat(pad)}${KEY} and more`, { status: 400 }),
    );
    const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: echo.fetch });
    await assert.rejects(client.callTool("get_board", { boardId: "b1" }), (error: Error) => {
      for (let start = 0; start + 8 <= KEY.length; start++) {
        const piece = KEY.slice(start, start + 8);
        assert.ok(!error.message.includes(piece), `pad ${pad}: "${piece}" is in the message`);
      }
      return true;
    });
  }
});

test("client: a request that does not answer in time fails with a timeout error", async () => {
  const hang: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "TimeoutError")));
    });
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: hang, timeoutMs: 20 });
  await assert.rejects(client.callTool("apply_map", { boardId: "b1" }), McpError);
});

/** A fetch that behaves like undici: with `redirect: "error"` a 3xx fails the request; otherwise the redirect is followed. */
function redirecting(): { fetch: FetchLike; requested: string[] } {
  const requested: string[] = [];
  const fetchFn: FetchLike = async (input, init) => {
    const url = String(input);
    requested.push(url);
    if (url.startsWith("http://")) return sse({ jsonrpc: "2.0", id: 1, result: {} });
    if (init?.redirect === "error") {
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    }
    return fetchFn("http://map.example.test/api/mcp", init);
  };
  return { fetch: fetchFn, requested };
}

test("client: a redirect from the configured URL is never followed: one request, a failure, nothing re-sent", async () => {
  const { fetch: fetchFn, requested } = redirecting();
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  await assert.rejects(client.callTool("get_board", { boardId: "b1" }), McpError);
  assert.deepEqual(requested, [URL_OK]);
});

// ---- a reply is its first text part; later parts are trailers ----

function multi(texts: string[], isError = false): (seen: Seen) => Response {
  return (seen) =>
    seen.body.method === "initialize"
      ? sse({ jsonrpc: "2.0", id: seen.body.id, result: { protocolVersion: "2025-06-18" } })
      : sse({
          jsonrpc: "2.0",
          id: seen.body.id,
          result: {
            content: texts.map((text) => ({ type: "text", text })),
            ...(isError ? { isError: true } : {}),
          },
        });
}

async function callWith(texts: string[], tool = "get_board", isError = false) {
  const { fetch: fetchFn } = scripted(multi(texts, isError));
  const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
  return client.callTool(tool, tool === "list_boards" ? {} : { boardId: "b1" });
}

test("client: a three-part get_board reply reads its payload from the first part", async () => {
  const recorded = JSON.parse(readFileSync("tests/fixtures/map/get-board-tree-multipart.json", "utf8")) as {
    content: { text: string }[];
  };
  const result = await callWith(recorded.content.map((part) => part.text));
  assert.deepEqual(result.json, JSON.parse(recorded.content[0]?.text ?? ""));
  assert.ok(parseOutline(result.json).length > 0);
  assert.match(result.text, /placeholder quota line/);
});

test("client: an isError reply of refusal plus quota line keeps both in text and has no json", async () => {
  const result = await callWith(["board not found", "quota: 3 of 100"], "get_board", true);
  assert.equal(result.isError, true);
  assert.equal(result.json, undefined);
  assert.match(result.text, /board not found/);
  assert.match(result.text, /quota: 3 of 100/);
});

test("client: the key in a second part is redacted from text", async () => {
  const result = await callWith(['{"ok":true}', `leaked ${KEY} here`]);
  assert.equal(result.text.includes(KEY), false);
  assert.deepEqual(result.json, { ok: true });
});

test("client: list_boards and get_board payloads with a trailer decode", async () => {
  const shelf = await callWith(['{"boards":[]}', "notice", "quota"], "list_boards");
  assert.deepEqual(parseShelf(shelf.json), []);
  const board = await callWith(['{"nodes":[{"id":"n1"}]}', "notice", "quota"]);
  assert.deepEqual(board.json, { nodes: [{ id: "n1" }] });
});

test("client: the notice wording does not change json", async () => {
  const a = await callWith(['{"a":1}', "one wording", "q"]);
  const b = await callWith(['{"a":1}', '{"b":2} entirely different', "q"]);
  assert.deepEqual(a.json, { a: 1 });
  assert.deepEqual(b.json, { a: 1 });
});

test("client: a non-JSON first part leaves json undefined even if a trailer is JSON", async () => {
  const result = await callWith(["not json", '{"a":1}']);
  assert.equal(result.json, undefined);
});

test("client: an McpError carries Retry-After seconds of a non-2xx reply, null when absent or not a number", async () => {
  for (const [header, want] of [
    ["7", 7],
    [null, null],
    ["Wed, 21 Oct 2026 07:28:00 GMT", null],
  ] as const) {
    const { fetch: fetchFn } = scripted((seen) =>
      seen.body.method === "initialize"
        ? ok(seen)
        : new Response("slow down", {
            status: 429,
            headers: header === null ? {} : { "Retry-After": header },
          }),
    );
    const client = createClient({ url: URL_OK, key: KEY, allowedBoards: ["b1"], fetch: fetchFn });
    await assert.rejects(client.callTool("describe_dataset", { boardId: "b1" }), (error: Error) => {
      assert.ok(error instanceof McpError);
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterSeconds, want);
      return true;
    });
  }
});
