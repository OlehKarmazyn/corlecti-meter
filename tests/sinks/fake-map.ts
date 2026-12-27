import { readFileSync } from "node:fs";
import type { FetchLike } from "../../src/sinks/corlecti-map/client.js";

const recorded = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(`tests/fixtures/map/${name}.json`, "utf8")) as Record<string, unknown>;

// An in-memory stand-in for the Corlecti Map MCP server, behind an injected fetch (no network, no real key). `get_board`
// answers in the shape recorded read-only from the live test board (tests/fixtures/map/get-board-tree-outline.json for
// tree + outline, get-board-blockids-full.json for blockIds + full): the envelope keys come from the recorded file and
// only the blocks are the fake's own (tests/sinks/recorded.test.ts pins both). `list_boards` follows the documented
// forest. It validates what a real apply_map requires, so a layout that forgets a field fails here.

export interface FakeBlock {
  id: string;
  title: string;
  metaDescription: string;
  content: string;
  parentId: string | null;
}

export interface FakeBoard {
  id: string;
  name: string;
  parentId: string | null;
  blocks: FakeBlock[];
}

export interface WireCall {
  tool: string;
  args: Record<string, unknown>;
  idempotencyKey: string | null;
  authorization: string | null;
  bodyText: string;
  bodyBytes: number;
}

/** `skip`: that many calls of the tool pass untouched before the fault applies */
type Fault =
  | { kind: "lose"; tool: string; skip: number }
  | {
      kind: "http";
      tool: string;
      status: number;
      skip: number;
      headers: Record<string, string>;
      body: unknown;
    };

/** a scripted reply of a dataset tool: `json` is a success payload, `text` + `isError` a refusal (or any text) */
export interface ScriptedReply {
  json?: unknown;
  text?: string;
  isError?: boolean;
  /** further text parts after the first, as Map's content notice and quota line arrive */
  trailers?: string[];
}

const DATASET_TOOLS = new Set([
  "create_dataset",
  "upsert_rows",
  "update_dataset",
  "delete_rows",
  "list_datasets",
  "describe_dataset",
  "query_dataset",
]);

const NODE_FIELDS = [
  "ref",
  "title",
  "metaDescription",
  "content",
  "position",
  "size",
  "color",
  "bgColor",
  "blockVariant",
  "styleInherited",
  "isActive",
  "isTextExpanded",
];

export class FakeMap {
  readonly key = "mmap_test_fake";
  readonly boards = new Map<string, FakeBoard>();
  readonly wire: WireCall[] = [];
  /** the JSON payload of every scripted dataset reply, placeholders resolved, in the order answered */
  readonly replies: unknown[] = [];
  /** when set, a repeated Idempotency-Key replays an ok reply without an effect (the server's 5-minute window) */
  honourIdempotency = false;
  /** the largest `content` the server accepts, in bytes */
  maxContentBytes = 65_536;
  /** a create_board reply that carries no id, so the client must look the board up by name */
  createBoardWithoutId = false;
  /** create_board answers with this error text (for example `slot_required`) */
  createBoardError: string | null = null;
  /** get_board answers with `branch.truncated: true`, as the real server does when a depth cut hides blocks */
  truncatedOutline = false;
  /**
   * Answers a dataset tool that has no queued reply (a stateful stand-in for the tables, see `table-server.ts`). A queued
   * `answer()` still wins, so a test can script one odd reply among handled ones.
   */
  datasetHandler:
    | ((tool: string, args: Record<string, unknown>, call: WireCall) => ScriptedReply)
    | undefined;
  private next = 1;
  /** boards that need a key of their own (one key per publish target); every other board takes `key` */
  private readonly boardKeys = new Map<string, string>();
  private readonly seenKeys = new Set<string>();
  private readonly faults: Fault[] = [];
  private readonly answers: { tool: string; reply: ScriptedReply }[] = [];
  private readonly vanishAfterOutline = new Set<string>();
  private readonly alwaysMissing = new Set<string>();

  /** `key`: the only key that opens this board (a call that names it with another key is answered 401) */
  addBoard(name: string, parentId: string | null = null, key?: string): string {
    const id = `board-${this.next++}`;
    this.boards.set(id, { id, name, parentId, blocks: [] });
    if (key !== undefined) this.boardKeys.set(id, key);
    return id;
  }

  /** the next call of `tool` (after `skip` calls that pass) takes effect, then the client sees a network failure */
  loseResponse(tool: string, skip = 0): void {
    this.faults.push({ kind: "lose", tool, skip });
  }

  /** the next call of `tool` (after `skip` calls that pass) is answered with an HTTP status and has no effect */
  failWith(
    tool: string,
    status: number,
    skip = 0,
    response: { headers?: Record<string, string>; body?: unknown } = {},
  ): void {
    this.faults.push({
      kind: "http",
      tool,
      status,
      skip,
      headers: response.headers ?? {},
      body: response.body ?? "fault",
    });
  }

  /**
   * Queue the reply of the next call of a dataset tool, first in first out per tool; a dataset tool without a queued
   * reply throws. The placeholders `$uuid`, `$uuid:<name>` and `$iso` in `json` become a real uuid (one per name) and a time.
   */
  answer(tool: string, reply: ScriptedReply): void {
    this.answers.push({ tool, reply });
  }

  /** after the next outline read the block disappears (a human deleted it between the read and the update) */
  vanishAfterNextOutline(blockId: string): void {
    this.vanishAfterOutline.add(blockId);
  }

  /** update_blocks always reports this block as missing, while the outline keeps showing it */
  alwaysReportMissing(blockId: string): void {
    this.alwaysMissing.add(blockId);
  }

  removeBlock(boardId: string, blockId: string): void {
    const board = this.board(boardId);
    board.blocks = board.blocks.filter((b) => b.id !== blockId);
  }

  titles(boardId: string): string[] {
    return this.board(boardId).blocks.map((b) => b.title);
  }

  find(boardId: string, title: string): FakeBlock | undefined {
    return this.board(boardId).blocks.find((b) => b.title === title);
  }

  calls(tool: string): WireCall[] {
    return this.wire.filter((c) => c.tool === tool);
  }

  /** every board id any request named */
  boardIdsOnWire(): Set<string> {
    const found = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (typeof value === "object" && value !== null) {
        for (const [name, item] of Object.entries(value)) {
          if (name === "boardId" || name === "parentBoardId" || name === "linkedBoardId")
            found.add(String(item));
          else walk(item);
        }
      }
    };
    for (const call of this.wire) walk(call.args);
    return found;
  }

  private board(id: string): FakeBoard {
    const board = this.boards.get(id);
    if (board === undefined) throw new Error(`fake: no board ${id}`);
    return board;
  }

  readonly fetch: FetchLike = async (_input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const bodyText = String(init?.body);
    const body = JSON.parse(bodyText) as {
      id: number;
      method: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    const known = [this.key, ...this.boardKeys.values()].some(
      (key) => headers.Authorization === `Bearer ${key}`,
    );
    if (!known) return new Response("unauthorized", { status: 401 });
    if (body.method === "initialize")
      return this.sse(body.id, { protocolVersion: "2025-06-18", serverInfo: { name: "fake" } });
    const tool = body.params?.name ?? "";
    const args = body.params?.arguments ?? {};
    const named = String(args.boardId ?? args.parentBoardId ?? "");
    const needed = this.boardKeys.get(named) ?? this.key;
    if (named !== "" && headers.Authorization !== `Bearer ${needed}`)
      return new Response("unauthorized", { status: 401 });
    const call: WireCall = {
      tool,
      args,
      idempotencyKey: headers["Idempotency-Key"] ?? null,
      authorization: headers.Authorization ?? null,
      bodyText,
      bodyBytes: Buffer.byteLength(bodyText),
    };
    this.wire.push(call);
    const faultAt = this.faults.findIndex((f) => f.tool === tool);
    let fault: Fault | null = null;
    const pending = faultAt === -1 ? undefined : this.faults[faultAt];
    if (pending !== undefined && pending.skip > 0) pending.skip -= 1;
    else if (pending !== undefined) fault = this.faults.splice(faultAt, 1)[0] ?? null;
    if (fault?.kind === "http") {
      const text = typeof fault.body === "string" ? fault.body : JSON.stringify(fault.body);
      return new Response(text, { status: fault.status, headers: fault.headers });
    }
    if (
      DATASET_TOOLS.has(tool) &&
      !this.answers.some((a) => a.tool === tool) &&
      this.datasetHandler === undefined
    )
      return new Response(`fake: no scripted answer for ${tool}`, { status: 599 }); // loud and not retried
    const reply = this.dispatch(tool, args, call);
    if (fault?.kind === "lose") throw new TypeError("fetch failed");
    return this.sse(body.id, undefined, reply);
  };

  private sse(
    id: number,
    result?: unknown,
    tool?: { text: string; isError: boolean; trailers?: string[] },
  ): Response {
    const message =
      tool === undefined
        ? { jsonrpc: "2.0", id, result }
        : {
            jsonrpc: "2.0",
            id,
            result: {
              content: [tool.text, ...(tool.trailers ?? [])].map((text) => ({ type: "text", text })),
              ...(tool.isError ? { isError: true } : {}),
            },
          };
    return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }

  private dispatch(
    tool: string,
    args: Record<string, unknown>,
    call: WireCall,
  ): { text: string; isError: boolean } {
    const ok = (value: unknown) => ({ text: JSON.stringify(value), isError: false });
    const err = (text: string) => ({ text, isError: true });
    switch (tool) {
      case "list_boards": {
        const forest = (parent: string | null): unknown[] =>
          [...this.boards.values()]
            .filter((b) => b.parentId === parent)
            .map((b) => {
              const children = forest(b.id);
              return children.length > 0 ? { id: b.id, name: b.name, children } : { id: b.id, name: b.name };
            });
        return ok(forest(null));
      }
      case "create_board": {
        if (this.createBoardError !== null) return err(this.createBoardError);
        const parent = args.parentBoardId === undefined ? null : String(args.parentBoardId);
        if (parent !== null && !this.boards.has(parent)) return err("Board not found");
        const id = this.addBoard(String(args.name), parent);
        return ok(this.createBoardWithoutId ? { ok: true } : { id, name: String(args.name) });
      }
      case "get_board": {
        const board = this.boards.get(String(args.boardId));
        if (board === undefined) return err("Board not found");
        if (Array.isArray(args.blockIds)) {
          const wanted = args.blockIds.map(String);
          const nodes = wanted.flatMap((id) => {
            const b = board.blocks.find((x) => x.id === id);
            return b === undefined
              ? []
              : [
                  {
                    ref: `n${b.id}`,
                    id: b.id,
                    title: b.title,
                    metaDescription: b.metaDescription,
                    content: b.content,
                    position: { x: 0, y: 0 },
                  },
                ];
          });
          const missing = wanted.filter((id) => !nodes.some((n) => n.id === id));
          const { nodes: _n, selection: _s, ...envelope } = recorded("get-board-blockids-full");
          return ok({
            ...envelope,
            nodes,
            selection: {
              blocks: nodes.length,
              ofBlocks: board.blocks.length,
              ...(missing.length > 0 ? { missing } : {}),
            },
          });
        }
        const nodeOf = (b: FakeBlock): unknown => {
          const children = board.blocks.filter((c) => c.parentId === b.id).map(nodeOf);
          const node = {
            id: b.id,
            title: b.title,
            desc: b.metaDescription,
            chars: b.content.length,
            createdAt: "2026-10-09T11:33:46.457Z",
            updatedAt: "2026-10-09T12:14:22.902Z",
          };
          return children.length > 0 ? { ...node, children } : node;
        };
        const { tree: _t, ...envelope } = recorded("get-board-tree-outline");
        const reply = {
          ...envelope,
          tree: board.blocks.filter((b) => b.parentId === null).map(nodeOf),
          ...(this.truncatedOutline ? { branch: { scope: "roots", truncated: true } } : {}),
        };
        for (const id of this.vanishAfterOutline) this.removeBlock(board.id, id);
        this.vanishAfterOutline.clear();
        return ok(reply);
      }
      case "apply_map": {
        const board = this.boards.get(String(args.boardId));
        if (board === undefined) return err("Board not found");
        if (call.bodyBytes > 256 * 1024) return err("document too large");
        if (this.honourIdempotency && call.idempotencyKey !== null) {
          if (this.seenKeys.has(call.idempotencyKey)) return ok({ ok: true, replayed: true });
          this.seenKeys.add(call.idempotencyKey);
        }
        const document = args.document as {
          version?: string;
          kind?: string;
          nodes?: Record<string, unknown>[];
          edges?: Record<string, unknown>[];
        };
        if (document?.version !== "mmap.v1") return err("document.version must be mmap.v1");
        const created = new Map<string, FakeBlock>();
        for (const node of document.nodes ?? []) {
          for (const field of NODE_FIELDS) {
            if (!(field in node)) return err(`node ${String(node.ref)}: missing field ${field}`);
          }
          const size = node.size as { width: number };
          if (size.width < 220) return err("size.width must be >= 220");
          if (Buffer.byteLength(String(node.content)) > this.maxContentBytes) return err("content too large");
          const block: FakeBlock = {
            id: `blk-${this.next++}`,
            title: String(node.title),
            metaDescription: String(node.metaDescription),
            content: String(node.content),
            parentId: null,
          };
          created.set(String(node.ref), block);
        }
        for (const edge of document.edges ?? []) {
          for (const field of ["ref", "label", "color", "direction"]) {
            if (!(field in edge)) return err(`edge ${String(edge.ref)}: missing field ${field}`);
          }
          const target = edge.target === undefined ? undefined : created.get(String(edge.target));
          if (target === undefined) return err(`edge ${String(edge.ref)}: target is not a node of this call`);
          if (edge.sourceId === undefined) return err("edge: source must be an existing block id here");
          if (!board.blocks.some((b) => b.id === edge.sourceId)) return err("source block not found");
          if (edge.kind === "default") target.parentId = String(edge.sourceId);
        }
        board.blocks.push(...created.values());
        return ok({ ok: true, nodes: created.size });
      }
      case "update_blocks": {
        const board = this.boards.get(String(args.boardId));
        if (board === undefined) return err("Board not found");
        const items = (args.items ?? []) as { id: string; patch: Record<string, string> }[];
        if (items.length > 100) return err("at most 100 items");
        const missing: string[] = [];
        for (const item of items) {
          const block = board.blocks.find((b) => b.id === item.id);
          if (block === undefined || this.alwaysMissing.has(item.id)) {
            missing.push(item.id);
            continue;
          }
          if (item.patch.title !== undefined) block.title = item.patch.title;
          if (item.patch.metaDescription !== undefined) block.metaDescription = item.patch.metaDescription;
          if (item.patch.content !== undefined) block.content = item.patch.content;
        }
        return ok({ updated: items.length - missing.length, missing });
      }
      default:
        if (DATASET_TOOLS.has(tool)) return this.scripted(tool, args, call);
        return err(`unknown tool ${tool}`);
    }
  }

  private scripted(
    tool: string,
    args: Record<string, unknown>,
    call: WireCall,
  ): { text: string; isError: boolean; trailers?: string[] } {
    const at = this.answers.findIndex((a) => a.tool === tool);
    const next = at === -1 ? undefined : this.answers[at];
    if (next === undefined && this.datasetHandler === undefined)
      throw new Error(`fake: no scripted answer for ${tool}`); // unreachable: fetch answers 599 first
    if (at !== -1) this.answers.splice(at, 1);
    const reply =
      next === undefined
        ? (this.datasetHandler as NonNullable<typeof this.datasetHandler>)(tool, args, call)
        : next.reply;
    if (reply.json !== undefined) {
      const resolved = this.resolve(reply.json);
      this.replies.push(resolved);
      return { text: JSON.stringify(resolved), isError: false, trailers: reply.trailers };
    }
    return { text: reply.text ?? "", isError: reply.isError === true, trailers: reply.trailers };
  }

  private resolve(value: unknown): unknown {
    const ids = new Map<string, string>();
    const uuid = (name: string): string => {
      const known = ids.get(name);
      if (known !== undefined) return known;
      const made = `00000000-0000-4000-8000-${String(this.next++).padStart(12, "0")}`;
      ids.set(name, made);
      return made;
    };
    const walk = (item: unknown): unknown => {
      if (item === "$uuid") return uuid(`anon-${this.next}`);
      if (typeof item === "string" && item.startsWith("$uuid:")) return uuid(item);
      if (item === "$iso") return "2026-10-23T09:00:00.000Z";
      if (Array.isArray(item)) return item.map(walk);
      if (typeof item === "object" && item !== null)
        return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, walk(v)]));
      return item;
    };
    return walk(value);
  }
}
