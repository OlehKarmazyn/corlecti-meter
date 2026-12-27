import type { Store } from "../../store/index.js";
import type { Reader } from "../../store/sources.js";
import { dropSyncRow, putSyncRow, readSyncRows } from "../../store/sync-state.js";
import type {
  Sink,
  SinkInput,
  SinkResult,
  SinkRunOptions,
  SyncRow,
  SyncState,
  TablesReport,
} from "../types.js";
import type { McpClient } from "./client.js";
import { createDatasetsClient } from "./datasets.js";
import { createMapSink, sinkIdFor } from "./publish.js";
import { runTables } from "./table-publish.js";

export interface MapTargetSinkDeps {
  client: McpClient;
  boardId: string;
  /** reads `sync_state` and the ledger */
  reader: Reader;
  /** null: a dry run, nothing is written anywhere */
  store: Store | null;
  timezone: string;
  now: string;
  /** the command a table refusal names (`shrinkCommand(...)`) */
  shrinkCommand: string;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

/**
 * The sink of a `corlecti-map` target: the text blocks (`createMapSink`), then the data tables (`runTables`), and the
 * tables only on a board the text path verified as a meter map (a throw of the text path skips them).
 */
export function createMapTargetSink(deps: MapTargetSinkDeps): Sink {
  const { client, boardId, reader, store, now } = deps;
  return {
    kind: "corlecti-map",
    async publish(input: SinkInput, options: SinkRunOptions): Promise<SinkResult> {
      const sinkId = sinkIdFor(boardId);
      const rows = readSyncRows(reader, sinkId);
      const periods = input.records();
      const state: SyncState = {
        get: (rowKey): SyncRow | null => {
          const row = rows.get(rowKey);
          if (row === undefined) return null;
          return { remoteId: row.remoteId, payloadHash: row.payloadHash };
        },
        put: (rowKey, row) => {
          if (store === null) return;
          putSyncRow(store, sinkId, rowKey, row, now);
          rows.set(rowKey, { ...row, syncedAt: now });
        },
        drop: (rowKey) => {
          if (store === null) return;
          dropSyncRow(store, sinkId, rowKey);
          rows.delete(rowKey);
        },
      };
      const sink = createMapSink({ client, boardId, state, projects: input.target.projects });
      const report = await sink.publish(periods, {
        dryRun: options.dryRun,
        force: options.force,
        allowShrink: options.allowShrink,
      });
      // The tables come after the text path and only on a board it verified as a meter map (a throw above skips them).
      let tables: TablesReport | null = null;
      if (sink.verified) {
        tables = await runTables({
          client: createDatasetsClient(client, {
            sleep: deps.sleep,
            random: deps.random,
            now: () => new Date(now),
          }),
          boardId,
          sinkId,
          timezone: deps.timezone,
          collection: input.tables(),
          reader,
          store,
          allowShrink: options.allowShrink,
          shrinkCommand: deps.shrinkCommand,
          now,
        });
      }
      return { report, tables, calls: client.calls };
    },
  };
}
