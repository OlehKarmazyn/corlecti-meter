import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PublishTarget } from "../config/index.js";
import { applyReprice, planReprice, type RepriceResult } from "../pricing/version.js";
import { SinkRefusal } from "../sinks/corlecti-map/client.js";
import { openStore } from "../store/index.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import { openReader } from "../store/sources.js";
import { clearRepublishPending } from "../store/sync-state.js";
import type { Command } from "./index.js";
import {
  disabledLine,
  fail,
  type PreparedTarget,
  type PublishResult,
  prepareTarget,
  printReport,
  publishInner,
  reportObject,
  type SinkDeps,
  tablesVerdict,
  targetIo,
} from "./publish.js";
import { SYNC_REQUEST_FILE } from "./sync.js";

interface TargetRun {
  target: PublishTarget;
  prepared: PreparedTarget;
  result: PublishResult | null;
  error: unknown;
}

// Moves the store to the price table this build embeds and flags a republish (`meta.republish_pending`). It persists
// no cost. Without --publish it never touches the map. --dry-run reads only, takes no lock and creates no store. The
// JSON keys are the same sorted set for a real run and a dry run.
// With --publish it first checks board id, key and URL of EVERY target (a refusal changes nothing), then rewrites the whole
// history on every board (every text block and table row, every hash ignored) under the same lock and clears the flag
// only when every target succeeded and no Map target was skipped as disabled; if any publish fails the flag stays, the other targets are still written, and the exit
// code is the worst of them. `publish` in the JSON is the one object of a single target (today's shape) or, with several
// targets, an array of one object per target carrying `target`.
export function repriceCommand(deps: SinkDeps = {}): Command {
  return {
    name: ["reprice"],
    flags: { publish: "boolean", "allow-shrink": "boolean" },
    async run({ flags, config, io }) {
      const dryRun = flags["dry-run"] === true;
      const withPublish = flags.publish === true;
      const everything = {
        force: true,
        allowShrink: flags["allow-shrink"] === true,
      };
      let result: RepriceResult;
      const runs: TargetRun[] = [];
      let skippedMap = false;
      if (withPublish) {
        let refused = 0;
        for (const target of config.targets) {
          if (!target.enabled) {
            targetIo(io, config, target).out(disabledLine(target));
            // a skipped board keeps its old history: the flag stays raised until it is rewritten (a folder holds none)
            if (target.kind === "corlecti-map") skippedMap = true;
            continue;
          }
          try {
            const prepared = await prepareTarget({ config, io, target }, deps);
            runs.push({ target, prepared, result: null, error: null });
          } catch (error) {
            refused = Math.max(refused, fail(targetIo(io, config, target), "reprice --publish", error));
          }
        }
        if (refused > 0) return refused;
      }
      // a target whose publish ended with refused blocks has not got the whole history: its run is an error
      const publishAll = async (dry: boolean): Promise<void> => {
        for (const run of runs) {
          try {
            const mode = dry
              ? { ...everything, dryRun: true, assumeEmbeddedPrices: true }
              : { ...everything, dryRun: false };
            run.result = await publishInner({ config, io, target: run.target }, deps, mode, run.prepared);
            if (run.result.report.refused.length > 0) {
              throw new Error(`${run.result.report.refused.length} block(s) refused (see above)`);
            }
            // the data tables are part of the history a reprice rewrites: a table step that failed or refused a row keeps the
            // republish flag raised (the lines are printed above, from the result)
            const tables = tablesVerdict(run.result);
            if (tables !== null) {
              const text = "the data tables were not fully written (see above)";
              throw tables.code === 2 ? new SinkRefusal(text) : new Error(text);
            }
          } catch (error) {
            run.error = error;
          }
        }
      };
      try {
        if (dryRun) {
          const reader = openReader(config.dbPath);
          try {
            result = planReprice(reader);
          } finally {
            reader?.close();
          }
          await publishAll(true);
        } else {
          result = await withLock(
            INSTANCE_LOCK,
            async () => {
              const store = openStore(config.dbPath);
              let applied: RepriceResult;
              try {
                applied = applyReprice(store);
              } finally {
                store.close();
              }
              // the menu and `status.json` still say what was refused: the next run of the job is a full sync
              if (applied.wouldWrite) writeFileSync(join(config.lockDir, SYNC_REQUEST_FILE), "");
              if (withPublish) {
                await publishAll(false);
                if (!skippedMap && runs.every((run) => run.error === null)) {
                  const after = openStore(config.dbPath);
                  try {
                    clearRepublishPending(after);
                  } finally {
                    after.close();
                  }
                }
              }
              return applied;
            },
            { dir: config.lockDir },
          );
        }
      } catch (error) {
        if (error instanceof LockHeldError) {
          io.err(`reprice: ${error.message}; another meter run is in progress\n`);
          return 1;
        }
        throw error;
      }
      const { fromVersion, models, toVersion, wouldWrite } = result;
      const done = runs.flatMap((run) =>
        run.result === null ? [] : [{ target: run.target, result: run.result }],
      );
      if (flags.json === true) {
        const base = { fromVersion, models, toVersion, wouldWrite };
        const several = config.targets.length > 1;
        const objects = done.map((run) => reportObject(run.result, dryRun, several ? run.target.name : null));
        const publish = several ? objects : objects[0];
        io.out(`${JSON.stringify(done.length === 0 ? base : { ...base, publish })}\n`);
      } else {
        if (!wouldWrite) {
          io.out(`${dryRun ? "dry run: " : ""}prices already at ${toVersion}; nothing to do\n`);
        } else {
          io.out(
            `${dryRun ? "dry run: would move" : "moved"} prices ${fromVersion === "" ? "(none)" : fromVersion} -> ${toVersion} (${models} models) and flag a republish\n`,
          );
        }
        for (const run of done)
          printReport(io, run.result, { dryRun, json: false, config, target: run.target });
      }
      let code = 0;
      for (const run of runs) {
        if (run.error !== null) {
          code = Math.max(code, fail(targetIo(io, config, run.target), "reprice --publish", run.error));
        }
      }
      return code;
    },
  };
}

export const reprice: Command = repriceCommand();
