import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { presentSlots, slotRows } from "../../tables/table-collect.js";
import { sourceLabel, TABLE_SLOTS, TABLE_SPECS, type TableSlot } from "../../tables/tables.js";
import type { PlannedWrite, Sink, SinkInput, SinkResult, SinkRunOptions, SlotReport } from "../types.js";
import { toCsv } from "./csv.js";

// The `file` sink: the table rows a Map target with the same options would get, written to a local folder. Per table
// that is present this run `<slot>.jsonl` (one `{"key": ..., <column id>: cell, ...}` per line, spec column order) and
// `<slot>.csv` (`csv.ts`), then `manifest.json`. Each file is written to `<name>.tmp-<pid>` (mode 0600) and renamed over
// the old one, the manifest last. The files of a table that is not present (switched off, or not eligible for the target)
// are removed: a table the target no longer publishes must not stay readable. No key, no network; a dry run touches nothing.

export const FILE_SINK_SCHEMA = "corlecti-meter/file-sink@1";

const files = (slot: TableSlot): [string, string] => [`${slot}.jsonl`, `${slot}.csv`];

function blankSlot(slot: TableSlot): SlotReport {
  return {
    slot,
    title: TABLE_SPECS[slot].title,
    added: 0,
    changed: 0,
    unchanged: 0,
    deleted: 0,
    refusals: [],
    warnings: [],
    wouldCreate: false,
    keys: null,
    stopped: false,
    unknownProducts: 0,
    view: null,
    columnsAdded: [],
    wouldAddColumns: [],
  };
}

/** Writes `text` to `path` through a temp file in the same folder: a reader sees the old file or the new one, never a part. */
function writeAtomically(path: string, text: string): void {
  const temp = `${path}.tmp-${process.pid}`;
  rmSync(temp, { force: true });
  try {
    writeFileSync(temp, text, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    // a failed write leaves no part behind: the target fails, the folder holds the old file or none
    rmSync(temp, { force: true });
    throw error;
  }
}

export function createFileSink(options: { dir: string; timezone: string; now: string }): Sink {
  const { dir, timezone, now } = options;
  return {
    kind: "file",
    async publish(input: SinkInput, run: SinkRunOptions): Promise<SinkResult> {
      const collection = input.tables();
      const present = presentSlots(collection);
      const outputs: { name: string; text: string }[] = [];
      const slots: SlotReport[] = [];
      const manifestTables: Record<string, unknown>[] = [];
      for (const slot of present) {
        const spec = TABLE_SPECS[slot];
        const { built } = slotRows(collection, slot);
        const [jsonl, csv] = files(slot);
        const lines = built.rows.map((row) => {
          const record: Record<string, unknown> = { key: row.key };
          for (const column of spec.columns) record[column.id] = row.values[column.id] ?? null;
          return `${JSON.stringify(record)}\n`;
        });
        outputs.push({ name: jsonl, text: lines.join("") });
        outputs.push({ name: csv, text: toCsv(spec.columns, built.rows) });
        const report = blankSlot(slot);
        report.added = built.rows.length;
        report.refusals = built.refused.map((r) => ({ date: r.date, reason: r.reason }));
        slots.push(report);
        manifestTables.push({
          slot,
          title: spec.title,
          source: sourceLabel(slot),
          rows: built.rows.length,
          files: [jsonl, csv],
          columns: spec.columns,
        });
      }
      const manifest = {
        name: "manifest.json",
        text: `${JSON.stringify({ schema: FILE_SINK_SCHEMA, written_at: now, timezone, tables: manifestTables }, null, 2)}\n`,
      };
      outputs.push(manifest);

      const writes: PlannedWrite[] = outputs.map(({ name }) => ({
        action: existsSync(join(dir, name)) ? "update" : "create",
        key: name,
        title: name,
      }));
      if (!run.dryRun) {
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          chmodSync(dir, 0o700);
        }
        const tableFiles = outputs.slice(0, -1);
        for (const { name, text } of tableFiles) writeAtomically(join(dir, name), text);
        for (const slot of TABLE_SLOTS) {
          if (present.includes(slot)) continue;
          for (const name of files(slot)) rmSync(join(dir, name), { force: true });
        }
        // the manifest goes last: a reader that finds it finds every file it names, and no other
        writeAtomically(join(dir, "manifest.json"), manifest.text);
      }
      return {
        report: { writes, unchanged: 0, warnings: [], refused: [] },
        tables: { slots, failure: null },
        calls: 0,
      };
    },
  };
}
