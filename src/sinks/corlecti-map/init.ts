import type { PublishReport } from "../types.js";
import { type McpClient, SinkRefusal } from "./client.js";
import { createMapSink, skeletonPlan } from "./publish.js";

// `meter map init`: make the board and its skeleton (root, Summary, Today, Last 7 days, Last 30 days, the guide, the prices). It never writes the config:
// the owner pastes the printed line. It never makes a second board: a board of that name under the parent (or, without a
// parent, among the top-level boards) is adopted, and `--board-id` adopts a hand-made one. A repeat only creates what
// is missing.

export interface InitParams {
  client: McpClient;
  boardName: string | null;
  parent: string | null;
  boardId: string | null;
  dryRun: boolean;
  /** the name of the publish target this board is for (`--target`): the config line is then that target's element */
  target?: string | null;
  /** the server the board was made on; a target's line carries it, so the pasted target publishes where the board is */
  url?: string;
  /**
   * the name of the OTHER configured target whose board this id is, else null. A board found by name that is another target's
   * is refused: pasted as this target's line it would be one board written by two targets.
   */
  takenBy?: (boardId: string) => string | null;
}

export interface InitResult {
  /** null only in a dry run that would create the board */
  boardId: string | null;
  boardCreated: boolean;
  /** an existing board was found by `--board-name` and used as it is (nothing was created) */
  adopted: boolean;
  report: PublishReport;
  /** the line for config.json: `{"publish":{"boardId":...}}`, or the closed element of a named target (see `targetLine`) */
  configLine: string | null;
}

interface Shelved {
  id: string;
  name: string;
  children: Shelved[];
}

export function parseShelf(json: unknown): Shelved[] {
  const list = Array.isArray(json) ? json : (json as { boards?: unknown } | undefined)?.boards;
  if (!Array.isArray(list)) throw new Error("list_boards: the reply has a shape this build does not know");
  return list.flatMap((entry): Shelved[] => {
    const item = entry as { id?: unknown; name?: unknown; children?: unknown };
    if (typeof item.id !== "string" || typeof item.name !== "string") return [];
    return [{ id: item.id, name: item.name, children: parseShelf(item.children ?? []) }];
  });
}

function findBoard(shelf: Shelved[], id: string): Shelved | null {
  for (const board of shelf) {
    if (board.id === id) return board;
    const inside = findBoard(board.children, id);
    if (inside !== null) return inside;
  }
  return null;
}

async function shelf(client: McpClient): Promise<Shelved[]> {
  const result = await client.callTool("list_boards", {});
  if (result.isError) throw new Error(`list_boards failed: ${result.text.slice(0, 300)}`);
  return parseShelf(result.json);
}

function idOf(json: unknown): string | null {
  const reply = json as { id?: unknown; boardId?: unknown; board?: { id?: unknown } } | undefined;
  for (const candidate of [reply?.id, reply?.boardId, reply?.board?.id]) {
    if (typeof candidate === "string" && candidate !== "") return candidate;
  }
  return null;
}

export async function runMapInit(params: InitParams): Promise<InitResult> {
  const { client, boardName, parent, dryRun } = params;
  if (params.boardId === null && boardName === null) {
    throw new SinkRefusal(
      "map init needs --board-id, or --board-name (with --parent to place it under a board)",
    );
  }
  let boardId = params.boardId;
  let boardCreated = false;
  let adopted = false;

  if (boardId === null && boardName !== null) {
    // the boards a new one would sit among: the children of the parent, or the top level when there is no parent
    const siblings = async (): Promise<Shelved[]> => {
      const all = await shelf(client);
      if (parent === null) return all;
      const parentBoard = findBoard(all, parent);
      if (parentBoard === null)
        throw new Error(`the parent board ${parent} is not on the shelf; refusing to create anywhere else`);
      return parentBoard.children;
    };
    const existing = (await siblings()).find((child) => child.name === boardName);
    if (existing !== undefined) {
      const holder = params.takenBy?.(existing.id) ?? null;
      if (holder !== null) {
        throw new SinkRefusal(
          `refusing to adopt the board "${existing.name}" (${existing.id}) for target "${params.target ?? "default"}": it is already the board of target "${holder}"; two targets must not write one board (give --board-name of another board, or --board-id)`,
        );
      }
      boardId = existing.id;
      adopted = true;
    } else if (dryRun) {
      return {
        boardId: null,
        boardCreated: false,
        adopted: false,
        report: { writes: skeletonPlan(), unchanged: 0, warnings: [], refused: [] },
        configLine: null,
      };
    } else {
      const created = await client.callTool("create_board", {
        name: boardName,
        metaDescription: "API-equivalent AI usage, written by Corlecti Meter",
        ...(parent === null ? {} : { parentBoardId: parent }),
      });
      if (created.isError) {
        const message = `create_board failed: ${created.text.slice(0, 300)}`;
        // out of map slots: a refusal the owner must resolve (exit 2), not a runtime failure
        if (/every map your plan includes|slot_required/.test(created.text)) throw new SinkRefusal(message);
        throw new Error(message);
      }
      boardId = idOf(created.json);
      if (boardId === null) {
        const again = (await siblings()).filter((child) => child.name === boardName);
        if (again.length !== 1)
          throw new Error("create_board answered without an id and the board cannot be found by name");
        boardId = again[0]?.id ?? null;
      }
      boardCreated = true;
    }
  }
  if (boardId === null) throw new Error("internal: no board id after map init");
  client.allowBoard(boardId);

  const state = { get: () => null, put: () => {}, drop: () => {} };
  const sink = createMapSink({ client, boardId, state, projects: "all" });
  const report = await sink.init({ dryRun });
  const line =
    params.target == null ? { publish: { boardId } } : targetLine(params.target, boardId, params.url);
  return { boardId, boardCreated, adopted, report, configLine: JSON.stringify(line) };
}

/**
 * The element of a named target as `map init --target` prints it. The owner pastes it as it is, and the board it names is
 * most likely a public one, so it is CLOSED (Fail-Closed): no project name (an empty list, everything folds into `other`),
 * no hour-of-day counts, and the target's name as the host label instead of the computer name. The config's own defaults
 * stay as they are; the owner loosens a key by hand. The keys follow the order of the config schema.
 */
function targetLine(name: string, boardId: string, url: string | undefined): Record<string, unknown> {
  return {
    name,
    boardId,
    ...(url === undefined ? {} : { url }),
    projects: [],
    hostLabel: name,
    byHour: false,
  };
}
