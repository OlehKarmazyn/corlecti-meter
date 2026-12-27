# Add a sink

A sink is a destination for one publish target. There are two, one per `kind` of target: `corlecti-map` (a Corlecti Map
board: text blocks and data tables, `src/sinks/corlecti-map/`) and `file` (the same table rows written to a local folder,
`src/sinks/file/`). `src/cli/publish.ts` picks the sink of each target with one `switch (target.kind)` and hands it the
target, the period records and the table rows; the store, the rollup and the table layer know nothing about any sink. This
page is the recipe for a third kind, and the contract to keep when you change one of the two.

## The interface

`Sink` in `src/sinks/types.ts`:

```ts
interface Sink {
  readonly kind: SinkKind; // "corlecti-map" | "file": the `kind` of the targets it serves
  publish(input: SinkInput, options: SinkRunOptions): Promise<SinkResult>;
}
interface SinkInput { target: PublishTarget; records: () => SinkPeriod[]; tables: () => TableCollection }
interface SinkRunOptions { dryRun: boolean; force: boolean; allowShrink: boolean }
interface SinkResult { report: PublishReport; tables: TablesReport | null; calls: number }
```

| Member | Contract |
|---|---|
| `kind` | the `kind` value of the targets this sink serves (`PublishTarget.kind`, `TARGET_KINDS` in `src/config/schema.ts`) |
| `input.target` | the resolved target: `projects`, `hostLabel`, `byHour`, `tables`, and the kind's own keys (`boardId` and `url`, or `dir`) |
| `input.records()` | the period records (`SinkPeriod[]`: `{key, object}`, `today`, `last7`, `last30`, the months, `activity`; see [contract-period-v1.md](contract-period-v1.md)). A thunk: a sink that does not need them never pays for the rollup |
| `input.tables()` | the rows of every table this target may get (`TableCollection` of `collectTables` in `src/tables/table-collect.ts`), built with the target's own options. A thunk: the Map sink asks only after it verified its board |
| `options.dryRun` | write nothing anywhere, report what a real run would write |
| `options.force` | ignore every stored hash (`reprice --publish`) |
| `options.allowShrink` | let a settings change lower what a table holds (`--allow-shrink`) |
| `report` | `PublishReport`: `writes` (each `PlannedWrite` is `create` or `update` with a `title`), `unchanged`, `warnings`, `refused`. A refused entry makes the target exit 1 |
| `tables` | `TablesReport`: one `SlotReport` per table (rows added, changed, unchanged, deleted, refused) and a `failure`; null when the tables did not run |
| `calls` | requests made to a remote; 0 for a local sink |

A sink that throws fails its own target: a `SinkRefusal` (in `src/sinks/corlecti-map/client.ts`) is exit 2, anything else
exit 1, and the CLI goes on with the next target. The CLI prints the result: one line per write, the count line, the table
lines (`printReport` in `src/cli/publish.ts`), so the printed text and `--json` keys are the same for every kind.

## The two sinks as models

`file` is the smallest one: start there.

| File | Role |
|---|---|
| `src/sinks/file/index.ts` | `createFileSink`: per present slot `<slot>.jsonl` and `<slot>.csv`, then `manifest.json` (`FILE_SINK_SCHEMA`); temp file + rename, mode 0600; a slot that is not present has its files removed; a dry run touches nothing |
| `src/sinks/file/csv.ts` | `toCsv`: RFC 4180, header `key,<column ids>`, `null` is an empty field |
| `src/sinks/corlecti-map/sink.ts` | `createMapTargetSink`: the text blocks (`createMapSink` over `SyncState`), then the data tables (`runTables`), the tables only on a board the text path verified as a meter map |
| `src/sinks/corlecti-map/publish.ts` | `createMapSink` (a `BlockSink`): read the board once, recognise blocks, skip what is unchanged, create what is missing, update what changed |
| `src/sinks/corlecti-map/table-publish.ts` | `runTables`: find or make each table, plan against the ledger (`planSlot`), send the rows |
| `src/sinks/corlecti-map/client.ts` | the MCP client over https: `createClient`, `SinkRefusal` (refused before any request), `McpError`, `MAX_BODY_BYTES` |
| `src/sinks/corlecti-map/layout.ts` | the format of a block, the privacy transform (`restrictProjects`), `assertPublishable`, the hashes; see [change-the-map-layout.md](change-the-map-layout.md) |
| `src/sinks/corlecti-map/collect.ts` | `collectPeriods`: the period records rolled up from ONE snapshot of the store |
| `src/sinks/corlecti-map/datasets.ts` | the client of the data-table tools (`createTable`, `upsertRows`, `deleteRows`, `listTables`, `queryRows`) |
| `src/sinks/corlecti-map/init.ts` | `runMapInit`: make or adopt a board and its skeleton |
| `src/sinks/corlecti-map/agent-doc.ts` | GENERATED from [how-agents-read-the-map.md](how-agents-read-the-map.md) by `scripts/embed-agent-doc.mjs`; never edited by hand |

What both read from the table layer, and nothing else: `TABLE_SLOTS` and `TABLE_SPECS` (titles and frozen columns) in
`src/tables/tables.ts`, `presentSlots` and `slotRows` in `src/tables/table-collect.ts`. A slot is present only when the
collection carries it: a switched-off table, or one the target is not eligible for (a project list, `limits` off), is not
there for any sink.

The Map sink calls these tools of the Corlecti Map MCP server: `list_boards` and `create_board` in `src/sinks/corlecti-map/init.ts`; `get_board`, `apply_map` and `update_blocks` in `src/sinks/corlecti-map/publish.ts` (read, create and update blocks); and `create_dataset`, `upsert_rows`, `delete_rows`, `list_datasets`, `describe_dataset`, `query_dataset` and `update_dataset` in `src/sinks/corlecti-map/datasets.ts` (the tables).

## Rules a sink keeps

1. **Fail closed before the first write.** Refuse (a `SinkRefusal`, exit 2) what makes the target unusable: a missing key, a missing board, a URL that is not https (Map); a `dir` that is not a folder (`file`). The preflight is `prepareTarget` in `src/cli/publish.ts`; a refusal changes nothing.
2. **A dry run writes nothing** and reports the same numbers a real run would.
3. **Rows only through the table layer.** Take the rows from `input.tables()` with `presentSlots` / `slotRows`, never build or filter them again: the target's privacy (`projects`, `hostLabel`, `byHour`, `tables`, the limits gate) is applied there once, for every kind.
4. **Privacy before hashing and rendering.** A hidden name never reaches a body, a file or a hash (`restrictProjects` for a block; the fold into `other` in the rows).
5. **Never lower published history** on a destination that keeps it (the Map: a row's counts may not fall without `--allow-shrink`, decided from the ledger). A local folder is rewritten whole each run.
6. **One block, one row at a time.** A block or a row that cannot be published is refused alone by name; the others go on.
7. **The key stays in the client.** Only `src/secrets/index.ts` touches the key; it is sent in a header and is in no body, error or output. A sink without a key (`file`) is not counted by the key rule (`mapTargets`).
8. **A throw is this target's.** Do not catch what should fail the target; do not reach for another target's state.

## Wiring

1. A new `kind` value in `TARGET_KINDS` of `src/config/schema.ts`, and the keys it needs on `PublishTarget`. Open an issue first: a new kind is a promise to every config file.
2. A `case` in `sinkFor` in `src/cli/publish.ts` (the `never` default makes the compiler name a kind without one), and its preflight in `prepareTarget`.
3. `meter publish`, `meter sync` and `meter reprice --publish` all go through `publishInner`; nothing else changes. `SinkDeps` (`fetch`, `readKey`, `sleep`, `random`) is the injection seam; production has no environment switch.

## Tests

- The parity pattern: publish one store to a Map target (`FakeMap` in `tests/sinks/fake-map.ts`, `TableServer` in `tests/sinks/table-server.ts`) and to your target with the same options, and assert the rows are equal per slot; `tests/sinks/file-sink.test.ts` "file sink: rows equal the Map rows of the same target" is the model, once with a project list and once with every slot on.
- A failing target does not stop the next: `tests/sinks/sink-targets.test.ts`.
- Prove a privacy claim with a positive control first: the hidden name IS in the output of an all-projects target, then it is in no output of the list target.
- Inject `fetch` and `readKey` for a remote; assert on the wire log that every request names the right destination and the key is in no body.
- Every new "never" or "only" sentence in the docs gets a row in the claims table of [security.md](security.md) that names one of these tests.

Run `npm run gate` and `scripts/check-docs.sh`.
