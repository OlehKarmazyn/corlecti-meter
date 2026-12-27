# Change the map layout

How a Corlecti Map board is laid out, which file decides it, and what happens on the board when you change it. Read this before you touch a title, a table or a block size. A board holds nine fixed text blocks, one block per month under `Usage`, and up to seven Map data tables (`Usage by day`, `Activity by day`, then `Prompts by day`, `Requests by hour` and, when `limits.enabled`, `Plan limits by week`, `Plan limits now` and `Plan limit by hour of week`, each switchable per target by `tables`); the blocks are laid out by `layout.ts`, the tables by `src/tables/tables.ts`.

## One file decides what a block looks like

`src/sinks/corlecti-map/layout.ts` is the only module that knows the format of a block: contract objects in, `{title, metaDescription, content}` out, pure. A fork that wants another layout replaces this file; nothing else knows it. The writing loop is `src/sinks/corlecti-map/publish.ts`; the server never lays blocks out for the meter beyond the board's own preset (the meter sends `position.x` as the sibling order and `position.y` as the depth, with colours left `null` so the board's theme paints them).

## The blocks

| Slot key | Title | Parent | Role | Width | Text comes from |
|---|---|---|---|---|---|
| `root` | `AI Usage — Corlecti Meter` (`ROOT_TITLE`) | none | `root` | 400 | `renderRoot`: the `## Root` section of [how-agents-read-the-map.md](how-agents-read-the-map.md) |
| `summary` | `Summary` | `root` | `phase` | 300 | `renderSummary`: a fixed text that points at the two tables |
| `today` | `Today · YYYY-MM-DD` | `summary` | `note` | 820 | `renderUsagePeriod` |
| `last7`, `last30` | `Last 7 days`, `Last 30 days` | `summary` | `note` | 820 | `renderUsagePeriod` |
| `howto` | `How agents read this map` | `summary` | `reference` | 520 | `renderHowTo`: the doc without its Root section |
| `pricing` | `Pricing & basis` | `summary` | `reference` | 760 | `renderPricing`: the embedded price table |
| `usage` | `Usage` | `root` | `phase` | 300 | `renderUsage`: a fixed text |
| `month:YYYY-MM` | `October 2026` | `usage` | `note` | 820 | `renderUsagePeriod` |
| `activity` | `Activity since <Month> <year>` (placeholder `Activity`) | `root` | `note` | 520 | `renderActivity` |

`slotOf` in `src/sinks/corlecti-map/layout.ts` returns the slot of a key from `FIXED`, a month slot for `month:YYYY-MM`, and throws for any other key. A period block (Today, 7 days, 30 days, a month) is one line of figures (`≈ $… API-equivalent · N requests · N prompts · N tokens · cost basis …`, plus unpriced tokens when there are any), the table `By project`, the ten `Largest rows (project × model)` and a sentence that names the two tables; it holds no JSON and no clock. The caption (`metaDescription`) reads `≈ $X API · N tokens · N requests · top: <project>`. `Activity since …` is prompts, requests and active days per month, the newest month first.

**Months.** Only the current and the previous month are collected (`collectPeriods` in `collect.ts`), so a month's block is written while it runs and once more after it ends, and an older month keeps what it last showed (a month written by layout 3 still carries its JSON). A month slot's `order` is the month counted backwards; a new month block is created with `before` (an `apply_map` node field) naming the newest month already under `Usage` that is older than it, so the newest month reads first. A month or Activity block found on the board that this store never wrote (no `sync_state` row with its id, now or when the run began, and no create of it recorded: a history block's create is put in `sync_state` before it is sent, so a lost answer is adopted by title on the next run) may hold more than this store knows (another Mac, a rebuilt store): it is refused with the cause `not-ours` and left as it is, unless `meter publish --allow-shrink` takes it over.

The width is `Slot.width` in `layout.ts`; `mmapDocument` sends it with `height: 340` when it **creates** a block (`map init` and a first `publish`). An existing block is never resized: `update_blocks` patches carry `title`, `metaDescription` and `content` only (pinned by `tests/sinks/block-widths.test.ts`). A width changes no text, so it does not raise `LAYOUT_VERSION`.

## The tables

`src/tables/tables.ts` holds the seven column specs and the pure functions from the contract objects to rows; `table-publish.ts` sends them.

| Table (`*_TABLE_TITLE`) | Key | One row per |
|---|---|---|
| `Usage by day` (`USAGE_TABLE_TITLE`) | `[date, host, tool, project, model]`, JSON-encoded | day, host, tool, project and model |
| `Activity by day` (`ACTIVITY_TABLE_TITLE`) | `[date, host]`, JSON-encoded | day and host |
| `Plan limits by week` (`LIMITS_TABLE_TITLE`) | `week_end`, the local day the week resets | week of the `seven_day` window (two resets on one local day are one week); only when `limits.enabled`, the target has `projects: "all"` and the store holds a week (`limitsRows`) |
| `Prompts by day` (`PROMPTS_TABLE_TITLE`) | `[date, host, kind, name]`, JSON-encoded | day, host, kind (`project` or `model`) and name; the prompts of a project a list target hides are folded into `other` (`promptsRows`); `tables.prompts` |
| `Requests by hour` (`HOURS_TABLE_TITLE`) | `[date, host]`, JSON-encoded | day and host with a request; 24 integer columns `h00` to `h23`; only `projects: "all"`, `tables.hours` and `byHour` on (`hoursRows`) |
| `Plan limits now` (`LIMITS_NOW_TABLE_TITLE`) | `window` | window of the newest fetch; the constant ledger day `current`; the split columns on `seven_day` only; only when `limits.enabled`, `projects: "all"` and `tables.limitsNow` (`limitsNowRows`) |
| `Plan limit by hour of week` (`LIMIT_CURVE_TABLE_TITLE`) | `<week_end>\|<hour>` | week and hour of the week (0-167) that a reading landed in, never a carried hour; the 8 newest weeks (`LIMIT_CURVE_WEEKS`), the ledger day is `week_end` and every stored week counts as covered, so an older stored week's rows are deleted; only when `limits.enabled`, `projects: "all"` and `tables.limitCurve` (`limitCurveRows`); last in `TABLE_SLOTS` |

Each table is made once per board, with the adoption label `corlecti-meter:usage@1` or `corlecti-meter:activity@1` (`sourceLabel`, the `TABLES_VERSION` after the `@`) as its source, and is placed at a fixed pixel position far from the text blocks and from the other tables (`TABLE_POSITIONS`, the first three: `Usage by day` at x 0, y 1200, `Activity by day` at x 800, y 1200 and `Plan limits by week`, label `corlecti-meter:limits@1`, at x 1600, y 1200; then `Prompts by day` at x 0, y 2000, `Requests by hour` at x 800, y 2000 and `Plan limits now` at x 1600, y 2000, and `Plan limit by hour of week`, label `corlecti-meter:limitCurve@1`, at x 2400, y 1200, whose views are plain tables). Rows are sent as `upsert_rows` only when their hash differs from the per-row ledger (`table_ledger` in the store), so a second `publish` sends 0 rows.

**Chart views.** `TABLE_VIEWS` in `src/tables/tables.ts` is the chart each table is drawn as: a line of `sum(cost_usd)` by day for `Usage by day`, of `sum(prompts)` by day for `Activity by day`, and a line of `sum(used_pct)` by `week_end` for `Plan limits by week` (a line orders by date; a bar would order the weeks by % used). `runTables` sends it with `update_dataset` once per board, table and `VIEWS_VERSION`, after the rows, and records it in `sync_state` under `table:<slot>:view` (`viewKey`: the table id and the version). A view the owner picks in Map afterwards is never overwritten; raise `VIEWS_VERSION` to send the views again. A dry run prints `would set view <title>`, a real run `set view <title>`; a refused view is one warning and is tried again on the next run. The record is local: a rebuilt store, or another Mac publishing to the board, sets the views once more.

The week costs (`readLimitWeeksView`, one `windowCost` per week) are computed on every publish for each target that gets the table, finished weeks included: well under a second for a few weeks, about 0.1 s per further week.

**A column is a one-way door.** A column of a live Map table cannot be dropped or retyped and its id never changes; the specs are frozen as literals by `tests/sinks/tables.test.ts`. A new column is a new, nullable one, appended at the end of the spec, and it is live-safe: the next publish adds it to a live table with `update_dataset addColumn` (one call per column, in spec order; the board owner's key only, an editor's key leaves the table alone with a line naming the owner) and then writes the rows. Only a table whose columns are a prefix of the spec is grown; a retyped, reordered or foreign column list is left alone. The check is made once per table and spec (`table:<slot>:columns` in `sync_state`: the table id and `columnsHash` of the spec), so a steady run adds no call. A change of the layout of a table that cannot be done that way raises `TABLES_VERSION`, which makes a new label and so a new table.

## How a block is recognised and when it is rewritten

- **Recognised** by the id remembered in `sync_state` while that block is on the board, else by its exact title among the children of the slot's own parent; `Today · ` is also recognised by prefix (and by its placeholder title `Today`), because its title moves with the date. A block with a meter title anywhere else is a human block and is left alone.
- **Dirty check**: a block's hash is `textHash` in `src/sinks/corlecti-map/layout.ts` of its title, caption and body, salted with `LAYOUT_VERSION`. A text block carries no clock, so an hour that changed nothing renders the same text. A block whose hash equals the stored one is left alone, so a second `publish` writes 0 blocks.
- **Written** by `apply_map` (one call per new block, parents first) and `update_blocks` (chunks of at most 100 items and `MAX_BODY_BYTES` of body, see `chunkUpdates` in `src/sinks/corlecti-map/publish.ts`).

A rename of a title therefore renames the block in place on a store that remembers its id, and makes a second block on a store that does not (a rebuilt store, another Mac); the meter leaves the old one standing.

## What a layout change does to a board

The hash of a period block covers its rendered title, caption and body, salted with `LAYOUT_VERSION`. So:

| You change | Hashes change | Reaches the board |
|---|---|---|
| the Markdown of a period block (figures, tables, caption) | no | after usage next changes, unless you raise `LAYOUT_VERSION` |
| `LAYOUT_VERSION` (`"5"` today) | every hash | the next `publish` rewrites every text block |
| the text of a fixed block (`Summary`, the agent doc) | that block's text hash | the next `publish` rewrites that block |
| a column of a table | no hash; the row hashes cover the cells | a new trailing nullable column: added to the live table by the next publish (`addColumn`, owner's key), rows are re-sent as their cells change; anything else: see the one-way door above |
| the agent doc `docs/how-agents-read-the-map.md` | the `howto` text hash, and the `root` one when its `## Root` section changed | the next `publish` rewrites those blocks on every board |

**Rule: raise `LAYOUT_VERSION` whenever a reader can see a difference in a block.** The `Pricing & basis` hash covers the price table only, so its rendering follows the same rule.

A plain `publish` rewrites the text blocks that changed (the current and the previous month among them) and sends the table rows that changed; `--from` is refused. `meter reprice --publish` rewrites every cost cell that a new price table moved and the text blocks it collects; an older month block keeps the prices it was written with. The no-shrink guard of the tables compares counts, which a layout change leaves alone, so it passes.

## Sizes

| Limit | Value | Where | What happens over it |
|---|---|---|---|
| block body (`content`) | 65 536 bytes (`MAX_BLOCK_BYTES`) | `src/contract/period.ts` (the layout imports it; the publish guard is the only place that measures a block, on its rendered body) | the block is refused alone with cause `size`, the others go on, the run exits 1 |
| one stored table row | 4 096 bytes, key 200 characters | `src/tables/tables.ts` | the row is refused by name and never shortened, the rows beside it are sent |
| one request body | 200 000 bytes (`MAX_BODY_BYTES`) | `src/sinks/corlecti-map/client.ts` | the client refuses to send it |

A period block is a few kilobytes (every project, ten rows); only `Pricing & basis` and a month of a very large number of projects can come near the block limit.

## Checklist for a change

1. Edit `src/sinks/corlecti-map/layout.ts`; raise `LAYOUT_VERSION` if a reader can see the change.
2. Print `Buffer.byteLength(renderUsagePeriod(object).content)`: a period block is a few kilobytes. The only block that can reach 64 KB is `Pricing & basis`; `oversized` in `tests/sinks/publish.test.ts` scripts a block over the cap. A change to a column of a table is a change to the one-way door above: read it first; a new trailing nullable column needs nothing else (the publisher grows the live table; `meter publish --dry-run` prints `would add column <id> to <title>`).
3. Update `tests/sinks/layout.test.ts` and the pinned hashes of `tests/sinks/targets-pin.test.ts`; a changed fixed text or doc moves the `howto` hash there (and `root` when the Root section changed).
4. If the meaning of a field changed, edit `docs/how-agents-read-the-map.md`, run `node scripts/embed-agent-doc.mjs` and commit both files.
5. Run `meter publish --dry-run` against a scratch board: one made with `meter map init`, named in a temp `--config` and `--db`: it lists `would update <title>` for every text block, `would create` or `would add` lines for the tables, and refusals by name.
6. Run `npm run gate` and `scripts/check-docs.sh`.
