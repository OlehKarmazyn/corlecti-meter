// An MCP JSON-RPC client over HTTPS for the Corlecti Map. Stateless as far as the server is concerned
// (a session id, if one is handed out, is echoed). It is fail-closed: it refuses before the first request when there
// is no key, no board, a non-HTTPS URL, a board id nobody allowed, or a body over the cap. Reads retry once; writes are
// never re-sent (a repeated apply_map is a second copy): the publish loop recovers by title on the next run.

export type FetchLike = typeof fetch;

/** undici reports `redirect: "error"` as a TypeError("fetch failed") whose cause says "unexpected redirect". */
function isRedirect(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

/** The largest request body the client sends (apply_map and update_blocks stay far below the server's 256 KB). */
export const MAX_BODY_BYTES = 200_000;

export interface ToolResult {
  /** `result.isError`: errors arrive as a result, not as an exception */
  isError: boolean;
  /** every text part of `result.content`, redacted, joined with a newline (payload first, then Map's trailers) */
  text: string;
  /** the FIRST text part parsed as JSON (the payload); undefined when it is not JSON. Later parts are trailers, never parsed. */
  json: unknown;
}

/** Refused before the request is made. */
export class SinkRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SinkRefusal";
  }
}

/** A transport or protocol failure: HTTP status, JSON-RPC error, unreadable reply, network, timeout. */
export class McpError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    /** whole seconds of a `Retry-After` header on a non-2xx reply; null when absent or not a number of seconds */
    readonly retryAfterSeconds: number | null = null,
    /** "redirect": the server answered with a redirect, which is refused by design and never transient */
    readonly kind: "redirect" | null = null,
  ) {
    super(message);
    this.name = "McpError";
  }
}

export interface ClientOptions {
  url: string;
  key: string | null;
  /** every board id any request may name (`boardId`, `parentBoardId`, `linkedBoardId`); at least one */
  allowedBoards: string[];
  /** `map init` creating a top-level board: no board id exists yet, and the created board joins the set via allowBoard */
  allowEmptyBoards?: boolean;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export interface McpClient {
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { idempotencyKey?: string },
  ): Promise<ToolResult>;
  /** a board created in this run joins the allowed set */
  allowBoard(id: string): void;
  /** how many tool calls were made so far (initialize and retries not counted) */
  readonly calls: number;
}

const PROTOCOL_VERSION = "2025-06-18";
const BOARD_KEYS = new Set(["boardId", "parentBoardId", "linkedBoardId"]);
/** Tools that only read: the one kind of call that is retried. Anything not listed is treated as a write. */
const READ_TOOLS = new Set([
  "list_boards",
  "get_board",
  "review_map",
  "search_blocks",
  "get_graph",
  "list_docs",
  "get_doc",
]);

function redactor(key: string): (text: string) => string {
  return (text) => text.split(key).join("[key]");
}

function boardIdsIn(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) boardIdsIn(item, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [name, item] of Object.entries(value)) {
      if (BOARD_KEYS.has(name)) found.push(String(item));
      else boardIdsIn(item, found);
    }
  }
  return found;
}

function retryAfterOf(header: string | null): number | null {
  return header !== null && /^\d{1,6}$/.test(header.trim()) ? Number(header.trim()) : null;
}

function assertSize(body: string): void {
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
    throw new SinkRefusal(`request body is over ${MAX_BODY_BYTES} bytes; refusing to send it`);
  }
}

interface RpcMessage {
  id?: number;
  result?: { content?: { type?: string; text?: string }[]; isError?: boolean };
  error?: { code?: number; message?: string };
}

/** An SSE body is a list of events; the data lines of one event are one JSON message. A plain JSON body is one. */
function parseMessages(body: string): RpcMessage[] {
  if (body.trimStart().startsWith("{")) return [JSON.parse(body) as RpcMessage];
  const messages: RpcMessage[] = [];
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data.trim() !== "") messages.push(JSON.parse(data) as RpcMessage);
  }
  return messages;
}

export function createClient(options: ClientOptions): McpClient {
  const { key } = options;
  let target: URL;
  try {
    target = new URL(options.url);
  } catch {
    throw new SinkRefusal("publish.url is not a URL");
  }
  if (target.protocol !== "https:") throw new SinkRefusal("publish.url must be https");
  if (key === null || key === "")
    throw new SinkRefusal("no Map key: set CORLECTI_MAP_KEY or seat it in the Keychain");
  if (options.allowedBoards.length === 0 && options.allowEmptyBoards !== true)
    throw new SinkRefusal("no board id: set publish.boardId");

  const redact = redactor(key);
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const allowed = new Set(options.allowedBoards);
  let sessionId: string | null = null;
  let initialised = false;
  let nextId = 1;
  let calls = 0;

  async function post(
    method: string,
    params: unknown,
    extra: Record<string, string>,
    retry: boolean,
  ): Promise<RpcMessage> {
    const id = nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    assertSize(body);
    for (let attempt = 1; ; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...extra,
      };
      if (sessionId !== null) headers["Mcp-Session-Id"] = sessionId;
      let failure: McpError;
      // A ref'd timer (AbortSignal.timeout is unref'd and would let the process exit under a hung request).
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await doFetch(target, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
          // HTTPS only is a property of every hop, not only of the configured URL: a 3xx is a failure, never followed
          redirect: "error",
        });
        const session = response.headers.get("mcp-session-id");
        if (session !== null) sessionId = session;
        const text = await response.text();
        if (response.ok) {
          let messages: RpcMessage[];
          try {
            messages = parseMessages(text);
          } catch {
            throw new McpError(`${method}: the reply is not readable JSON or SSE`, response.status);
          }
          const message = messages.find((m) => m.id === id) ?? messages[messages.length - 1];
          if (message === undefined) throw new McpError(`${method}: empty reply`, response.status);
          if (message.error !== undefined) {
            throw new McpError(`${method}: ${redact(message.error.message ?? "error")}`, response.status);
          }
          return message;
        }
        failure = new McpError(
          `${method}: HTTP ${response.status} ${redact(text).slice(0, 200)}`,
          response.status,
          retryAfterOf(response.headers.get("retry-after")),
        );
      } catch (error) {
        if (error instanceof McpError) throw error; // a protocol failure is final
        if (isRedirect(error))
          throw new McpError(
            `${method}: the server answered with a redirect; not followed`,
            null,
            null,
            "redirect",
          );
        failure = new McpError(
          `${method}: request failed (${redact(error instanceof Error ? error.name : "error")})`,
        );
      } finally {
        clearTimeout(timer);
      }
      const retryable = failure.status === null || failure.status >= 500;
      if (!(retry && retryable && attempt === 1)) throw failure;
    }
  }

  async function initialise(retry: boolean): Promise<void> {
    if (initialised) return;
    await post(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "corlecti-meter", version: "0" },
      },
      {},
      retry,
    );
    initialised = true;
  }

  return {
    get calls() {
      return calls;
    },
    allowBoard(id) {
      allowed.add(id);
    },
    async callTool(name, args, callOptions) {
      for (const board of boardIdsIn(args)) {
        if (!allowed.has(board))
          throw new SinkRefusal(`board ${board} is not the configured board; refusing`);
      }
      assertSize(
        JSON.stringify({
          jsonrpc: "2.0",
          id: nextId + 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      );
      // the handshake retries once only for a read; a write's caller owns the one retry loop (datasets.ts)
      await initialise(READ_TOOLS.has(name));
      calls += 1;
      const extra: Record<string, string> = callOptions?.idempotencyKey
        ? { "Idempotency-Key": callOptions.idempotencyKey }
        : {};
      const message = await post("tools/call", { name, arguments: args }, extra, READ_TOOLS.has(name));
      const result = message.result ?? {};
      const parts = (result.content ?? [])
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => redact(part.text as string));
      let json: unknown;
      try {
        json = parts.length > 0 ? JSON.parse(parts[0] as string) : undefined;
      } catch {
        json = undefined;
      }
      return { isError: result.isError === true, text: parts.join("\n"), json };
    },
  };
}
