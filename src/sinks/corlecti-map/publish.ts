import { createHash } from "node:crypto";
import { pricingTable, tableAsWritten } from "../../pricing/cost.js";
import { contentHash } from "../../rollup/hash.js";
import type {
  BlockSink,
  PlannedWrite,
  PublishOptions,
  PublishReport,
  SinkPeriod,
  SyncState,
} from "../types.js";
import { MAX_BODY_BYTES, type McpClient, McpError, SinkRefusal } from "./client.js";
import {
  assertPublishable,
  type BlockText,
  isMonthKey,
  MAX_BLOCK_BYTES,
  monthKeyOfTitle,
  renderActivityPlaceholder,
  renderHowTo,
  renderPeriod,
  renderPlaceholder,
  renderPricing,
  renderRoot,
  renderSummary,
  renderUsage,
  restrictProjects,
  type Slot,
  slotOf,
  textHash,
} from "./layout.js";

// The publish loop against the Corlecti Map. One pass: read the board's outline once,
// recognise every block (by the remembered id, else by its exact title), skip what is unchanged (hash), create what is
// missing (one apply_map per block, with an Idempotency-Key, parents first) and rewrite what changed in chunked
// update_blocks calls. A block the server reports missing is forgotten and recreated in one more pass, never more.
// Writes are never re-sent: after a lost response the next run's title check finds the block.
// The text blocks: root, Summary, Today, Last 7 days, Last 30 days, the agent guide, the price table, `Usage` with the
// current and the previous month, and `Activity since ...`; the day-by-day history is in the data tables. No block's content
// is read: an idle run is the outline alone. A new month is placed in front of the newest older month (`before`), so the
// newest month reads first. A month or Activity block found on the board that this store never wrote (no `sync_state` row
// for that block) may hold more than this store knows, so it is left alone and named, unless `allowShrink` takes it over.

export interface MapSinkOptions {
  client: McpClient;
  boardId: string;
  state: SyncState;
  projects: "all" | string[];
}

export interface MapSink extends BlockSink {
  /**
   * True once a `publish` of this sink has read the board's outline and found the meter root on it (also in a dry run): the
   * proof that the board is a meter map. The data-table path runs only then: a typo'd board id must not get tables.
   */
  readonly verified: boolean;
  /** create the skeleton blocks (root, Summary, the three period placeholders, the guide, the prices, Usage, Activity) that are missing; existing blocks are left alone */
  init(options: { dryRun: boolean }): Promise<PublishReport>;
}

export interface UpdateItem {
  id: string;
  patch: { title: string; metaDescription: string; content: string };
}

export interface OutlineNode {
  id: string;
  title: string;
  /** the id of the block this one hangs under; null for a root, and for a flat list that carries no nesting */
  parentId: string | null;
}

export function sinkIdFor(boardId: string): string {
  return `corlecti-map:${boardId}`;
}

// ---- outline ----------------------------------------------------------------------------------------------------

/**
 * Every block (id, title and parent id) in a `get_board {format:"tree", detail:"outline"}` reply. Only the nested shape the
 * live server returns is read: `{tree:[{id, title, children?}], ...}`. Any other shape (a flat list, a bare array, no
 * `tree`) is refused, because without the nesting no block has a known parent and the publisher would create duplicates.
 * A reply that marks `branch.truncated` is refused too: a title missing from a cut outline is not absent.
 */
export function parseOutline(json: unknown): OutlineNode[] {
  if (typeof json !== "object" || json === null || Array.isArray(json))
    throw new Error(
      "get_board: the outline reply has a shape this build does not know (expected {tree: [...]})",
    );
  const holder = json as Record<string, unknown>;
  const branch = holder.branch;
  if (typeof branch === "object" && branch !== null && (branch as { truncated?: unknown }).truncated === true)
    throw new Error("get_board: the outline reply is truncated; refusing to guess which blocks exist");
  const list = holder.tree;
  if (!Array.isArray(list))
    throw new Error(
      "get_board: the outline reply has a shape this build does not know (expected {tree: [...]})",
    );
  const nodes: OutlineNode[] = [];
  const seen = new Set<string>();
  const unknownShape = (): Error =>
    new Error(
      "get_board: the outline reply has a shape this build does not know (expected {tree: [{id, title, children?}]})",
    );
  const visit = (items: unknown[], parentId: string | null): void => {
    for (const value of items) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw unknownShape();
      const node = value as Record<string, unknown>;
      if (typeof node.id !== "string" || typeof node.title !== "string") throw unknownShape();
      if (node.children !== undefined && !Array.isArray(node.children)) throw unknownShape();
      if (!seen.has(node.id)) {
        seen.add(node.id);
        nodes.push({ id: node.id, title: node.title, parentId });
      }
      if (node.children !== undefined) visit(node.children, node.id);
    }
  };
  visit(list, null);
  return nodes;
}

// ---- blocks -------------------------------------------------------------------------------------------------------

interface Block {
  key: string;
  slot: Slot;
  text: BlockText;
  hash: string;
}

function fixed(key: string, text: BlockText): Block {
  return {
    key,
    slot: slotOf(key),
    text,
    hash: textHash(`${text.title}\n${text.metaDescription}\n${text.content}`),
  };
}

function ordered(blocks: Block[]): Block[] {
  return blocks
    .map((block, index) => ({ block, index }))
    .sort(
      (a, b) =>
        a.block.slot.depth - b.block.slot.depth ||
        (a.block.slot.parent ?? "").localeCompare(b.block.slot.parent ?? "") ||
        a.block.slot.order - b.block.slot.order ||
        a.index - b.index,
    )
    .map((entry) => entry.block);
}

function publishBlocks(periods: SinkPeriod[], projects: "all" | string[]): Block[] {
  const pricing = renderPricing(pricingTable());
  const blocks: Block[] = [
    fixed("root", renderRoot()),
    fixed("summary", renderSummary()),
    fixed("howto", renderHowTo()),
    {
      key: "pricing",
      slot: slotOf("pricing"),
      text: pricing,
      hash: textHash(contentHash(tableAsWritten(pricingTable()))),
    },
  ];
  blocks.push(fixed("usage", renderUsage()));
  for (const { key, object } of periods)
    blocks.push(fixed(key, renderPeriod(restrictProjects(object, projects))));
  return ordered(blocks);
}

function skeletonBlocks(): Block[] {
  return ordered([
    fixed("root", renderRoot()),
    fixed("summary", renderSummary()),
    fixed("today", renderPlaceholder("Today")),
    fixed("last7", renderPlaceholder("Last 7 days")),
    fixed("last30", renderPlaceholder("Last 30 days")),
    fixed("howto", renderHowTo()),
    fixed("pricing", renderPricing(pricingTable())),
    fixed("usage", renderUsage()),
    fixed("activity", renderActivityPlaceholder()),
  ]);
}

/** The writes an init would plan for a board that does not exist yet. */
export function skeletonPlan(): PlannedWrite[] {
  return skeletonBlocks().map((b) => ({ action: "create", key: b.key, title: b.text.title }));
}

// ---- writes -------------------------------------------------------------------------------------------------------

function mmapDocument(block: Block, parentId: string | null, before: string | null): Record<string, unknown> {
  return {
    version: "mmap.v1",
    kind: "fragment",
    nodes: [
      {
        ref: "n",
        ...(before === null ? {} : { before }),
        title: block.text.title,
        metaDescription: block.text.metaDescription,
        content: block.text.content,
        position: { x: block.slot.order, y: block.slot.depth },
        size: { width: block.slot.width, height: 340 },
        color: null,
        bgColor: null,
        blockVariant: "default",
        styleInherited: true,
        isActive: true,
        isTextExpanded: false,
        role: block.slot.role,
      },
    ],
    edges:
      parentId === null
        ? []
        : [
            {
              ref: "e",
              sourceId: parentId,
              target: "n",
              kind: "default",
              label: null,
              color: null,
              direction: "end",
              weight: 1,
            },
          ],
  };
}

/** Split update items into calls of at most 100 items and at most the body cap (a margin covers the envelope). */
export function chunkUpdates(items: UpdateItem[]): UpdateItem[][] {
  const limit = MAX_BODY_BYTES - 2_000;
  const chunks: UpdateItem[][] = [];
  let current: UpdateItem[] = [];
  let size = 0;
  for (const item of items) {
    const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > limit)
      throw new SinkRefusal(`block "${item.patch.title}" is too large to send (${bytes} bytes)`);
    if (current.length >= 100 || size + bytes > limit) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

interface Writer {
  /** `before`: the id of an existing sibling the new block is placed in front of; null puts it last */
  create(block: Block, parentId: string | null, before: string | null): Promise<void>;
  /** the ids the server reports missing */
  update(items: UpdateItem[]): Promise<Set<string>>;
}

function realWriter(client: McpClient, boardId: string): Writer {
  return {
    async create(block, parentId, before) {
      const idempotencyKey = createHash("sha256")
        .update(boardId + block.key)
        .digest("hex");
      const result = await client.callTool(
        "apply_map",
        { boardId, document: mmapDocument(block, parentId, before) },
        { idempotencyKey },
      );
      if (result.isError)
        throw new Error(`apply_map failed for "${block.text.title}": ${result.text.slice(0, 300)}`);
    },
    async update(items) {
      try {
        const result = await client.callTool("update_blocks", { boardId, items, return: "id" });
        if (result.isError) throw new Error(`update_blocks failed: ${result.text.slice(0, 300)}`);
        const missing = (result.json as { missing?: unknown } | undefined)?.missing;
        const ids = Array.isArray(missing)
          ? missing.map((m) => (typeof m === "string" ? m : String((m as { id?: unknown }).id)))
          : [];
        return new Set(ids);
      } catch (error) {
        // An HTTP 404 on the call says "gone", not which block: treat the whole chunk as missing and let the
        // recreate pass sort it out by title.
        if (error instanceof McpError && error.status === 404) return new Set(items.map((i) => i.id));
        throw error;
      }
    },
  };
}

const dryWriter: Writer = {
  async create() {},
  async update() {
    return new Set();
  },
};

const noState: SyncState = { get: () => null, put: () => {}, drop: () => {} };

// ---- the loop -----------------------------------------------------------------------------------------------------

interface Mode {
  dryRun: boolean;
  force: boolean;
  /** init: leave blocks that exist alone and do not touch the state */
  createOnly: boolean;
  /** publish: the meter root must already be on the board */
  requireRoot: boolean;
  /** take over a month or Activity block this store never wrote */
  allowShrink: boolean;
}

/** A block that holds history this store may not have: it is rewritten only by the store that wrote it. */
function holdsHistory(key: string): boolean {
  return key === "activity" || isMonthKey(key);
}

/**
 * The month a new month block goes in front of: among the months already under `Usage`, the newest one older than it.
 * Null when there is none (the new block goes last, after every newer month).
 */
function monthBefore(outline: OutlineNode[], key: string, parentId: string): string | null {
  let best: { id: string; key: string } | null = null;
  for (const node of outline) {
    if (node.parentId !== parentId) continue;
    const month = monthKeyOfTitle(node.title);
    if (month === null || month >= key) continue;
    if (best === null || month > best.key) best = { id: node.id, key: month };
  }
  return best?.id ?? null;
}

export function createMapSink(options: MapSinkOptions): MapSink {
  const { client, boardId } = options;
  const real = realWriter(client, boardId);
  let verifiedBoard = false;
  async function readOutline(): Promise<OutlineNode[]> {
    const result = await client.callTool("get_board", { boardId, detail: "outline", format: "tree" });
    if (result.isError) throw new Error(`get_board failed: ${result.text.slice(0, 300)}`);
    return parseOutline(result.json);
  }

  // A block is adopted only among the children of the slot's own parent (the root: among the top-level blocks). A block
  // with a meter title anywhere else is a human block: never adopted, overwritten or counted. A title the meter writes
  // with a date in it (Today) is also recognised by its prefix, in the same place. `parentId` is the board id
  // of the slot's parent block: null for the root's slot, undefined while the parent is not on the board.
  function locate(
    outline: OutlineNode[],
    block: Block,
    claimed: Set<string>,
    warnings: string[],
    parentId: string | null | undefined,
  ): string | null {
    if (parentId === undefined) return null;
    const free = outline.filter((n) => !claimed.has(n.id) && n.parentId === parentId);
    const exact = free.filter((n) => n.title === block.text.title);
    if (exact.length > 1)
      warnings.push(`${exact.length} blocks are titled "${block.text.title}"; using the first`);
    const { titlePrefix, placeholderTitle } = block.slot;
    const found =
      exact[0] ??
      (titlePrefix === null
        ? undefined
        : free.find((n) => n.title.startsWith(titlePrefix) || n.title === placeholderTitle));
    return found?.id ?? null;
  }

  async function run(allBlocks: Block[], mode: Mode, state: SyncState): Promise<PublishReport> {
    const writer = mode.dryRun ? dryWriter : real;
    const sync: SyncState =
      mode.dryRun || mode.createOnly
        ? { ...noState, get: (key) => (mode.createOnly ? null : state.get(key)) }
        : state;
    const report: PublishReport = { writes: [], unchanged: 0, warnings: [], refused: [] };
    const settled = new Set<string>();
    // the remote id each block's row held when this run began: a row dropped later in the run (a 404 chunk) still proves
    // that this store wrote the block
    const ownedAtStart = new Map<string, string | null>();

    // A block over the block body is refused on its own (named, no hash stored, retried next run); every other block
    // goes on. A block is never cut: what is on the map is either the whole record or the previous one.
    const refusedKeys = new Set<string>();
    for (const block of allBlocks) {
      const bytes = Buffer.byteLength(block.text.content);
      if (bytes <= MAX_BLOCK_BYTES) continue;
      refusedKeys.add(block.key);
      report.refused.push({
        key: block.key,
        title: block.text.title,
        reason: `the content is ${bytes} bytes, over the ${MAX_BLOCK_BYTES / 1024} KB block body; not sent`,
        cause: "size",
      });
    }
    const blocks = allBlocks.filter((block) => !refusedKeys.has(block.key));

    for (let pass = 1; ; pass++) {
      let outline = await readOutline();
      const claimed = new Set<string>();
      const idOf = new Map<string, string>();
      const toCreate: Block[] = [];
      const toUpdate: { block: Block; id: string }[] = [];
      // the board id of the block's parent slot; null for the root, undefined while the parent is not on the board
      const parentIdOf = (block: Block): string | null | undefined =>
        block.slot.parent === null ? null : idOf.get(block.slot.parent);

      for (const block of blocks) {
        const row = sync.get(block.key);
        if (pass === 1) ownedAtStart.set(block.key, row?.remoteId ?? null);
        let id: string | null = null;
        if (row?.remoteId && outline.some((n) => n.id === row.remoteId) && !claimed.has(row.remoteId)) {
          id = row.remoteId;
        } else {
          id = locate(outline, block, claimed, report.warnings, parentIdOf(block));
        }
        if (id === null) {
          if (row?.remoteId) sync.drop(block.key); // the remote block is gone
          toCreate.push(block);
          continue;
        }
        claimed.add(id);
        idOf.set(block.key, id);
        if (mode.createOnly) {
          if (pass === 1) report.unchanged += 1;
          continue;
        }
        const placeholder = outline.find((n) => n.id === id)?.title === block.slot.placeholderTitle;
        // ours: the row names this block, a create of it was started and not answered (a row without an id), or the row
        // named it when this run began
        const ours =
          (row !== null && (row.remoteId === null || row.remoteId === id)) ||
          ownedAtStart.get(block.key) === id;
        if (holdsHistory(block.key) && !mode.allowShrink && !ours && !placeholder) {
          if (!refusedKeys.has(block.key)) {
            refusedKeys.add(block.key);
            report.refused.push({
              key: block.key,
              title: block.text.title,
              reason:
                "this block is on the board but this store never wrote it; it may hold more than this store knows, so it is left as it is (`meter publish --allow-shrink` takes it over)",
              cause: "not-ours",
            });
          }
          continue;
        }
        const stale = mode.force || row === null || row.remoteId !== id || row.payloadHash !== block.hash;
        if (stale && !settled.has(block.key)) toUpdate.push({ block, id });
        else {
          if (pass === 1) report.unchanged += 1;
          sync.put(block.key, { remoteId: id, payloadHash: block.hash });
        }
      }

      if (mode.requireRoot && toCreate.some((b) => b.key === "root")) {
        throw new Error(
          `this board has no "${blocks.find((b) => b.key === "root")?.text.title}" root: run \`meter map init\` first`,
        );
      }
      if (!mode.requireRoot && toCreate.some((b) => b.key === "root") && outline.length > 0) {
        throw new Error(
          "this board holds blocks but no meter root: it is not a meter map, refusing to add to it",
        );
      }

      if (mode.requireRoot) verifiedBoard = true;

      for (const depth of [0, 1, 2]) {
        const tier = toCreate.filter((b) => b.slot.depth === depth);
        if (tier.length === 0) continue;
        for (const block of tier) {
          const parentKey = block.slot.parent;
          const parentId = parentKey === null ? null : (idOf.get(parentKey) ?? null);
          if (parentKey !== null && parentId === null) {
            throw new Error(
              `cannot place "${block.text.title}": its parent "${parentKey}" is not on the board`,
            );
          }
          const before =
            parentId !== null && isMonthKey(block.key) ? monthBefore(outline, block.key, parentId) : null;
          // a history block's create is recorded before it is sent: if the answer is lost, the next run finds the block by
          // its title and knows this store made it
          if (holdsHistory(block.key)) sync.put(block.key, { remoteId: null, payloadHash: null });
          await writer.create(block, parentId, before);
          report.writes.push({ action: "create", key: block.key, title: block.text.title });
        }
        if (mode.dryRun) {
          for (const block of tier) idOf.set(block.key, `dry:${block.key}`);
          continue;
        }
        outline = await readOutline();
        for (const block of tier) {
          const id = locate(outline, block, claimed, report.warnings, parentIdOf(block));
          if (id === null) {
            report.warnings.push(
              `created "${block.text.title}" but it is not in the outline; the next run looks again`,
            );
            continue;
          }
          claimed.add(id);
          idOf.set(block.key, id);
          settled.add(block.key);
          sync.put(block.key, { remoteId: id, payloadHash: block.hash });
        }
      }

      const missingKeys: string[] = [];
      const items = toUpdate.map(({ block, id }) => ({
        id,
        patch: {
          title: block.text.title,
          metaDescription: block.text.metaDescription,
          content: block.text.content,
        },
      }));
      const byId = new Map(toUpdate.map(({ block, id }) => [id, block]));
      for (const chunk of chunkUpdates(items)) {
        const missing = await writer.update(chunk);
        for (const item of chunk) {
          const block = byId.get(item.id) as Block;
          if (missing.has(item.id)) {
            sync.drop(block.key);
            missingKeys.push(block.key);
            continue;
          }
          sync.put(block.key, { remoteId: item.id, payloadHash: block.hash });
          settled.add(block.key);
          report.writes.push({ action: "update", key: block.key, title: block.text.title });
        }
      }

      if (missingKeys.length === 0) {
        report.warnings = [...new Set(report.warnings)];
        return report;
      }
      if (pass >= 2) throw new Error(`blocks still missing after a recreate pass: ${missingKeys.join(", ")}`);
    }
  }

  return {
    id: sinkIdFor(boardId),
    get verified() {
      return verifiedBoard;
    },
    async publish(periods: SinkPeriod[], publishOptions: PublishOptions): Promise<PublishReport> {
      assertPublishable(periods);
      return run(
        publishBlocks(periods, options.projects),
        {
          dryRun: publishOptions.dryRun,
          force: publishOptions.force,
          createOnly: false,
          requireRoot: true,
          allowShrink: publishOptions.allowShrink === true,
        },
        options.state,
      );
    },
    async init(initOptions) {
      return run(
        skeletonBlocks(),
        {
          dryRun: initOptions.dryRun,
          force: false,
          createOnly: true,
          requireRoot: false,
          allowShrink: false,
        },
        noState,
      );
    },
  };
}
