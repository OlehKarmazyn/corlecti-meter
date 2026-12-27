import { resolveDeps, type ServiceDeps } from "../service/deps.js";
import { statusLineState } from "../service/statusline.js";
import { inspectStore, type StoreReport } from "../store/index.js";
import { INSTANCE_LOCK, lockState } from "../store/lock.js";
import { checksOf, checkText, SHUT, verdictText } from "./checks.js";
import { type FactPlaces, gatherFacts, troubleOf } from "./facts.js";
import type { Command } from "./index.js";
import { resolveTimezone } from "./timezone.js";

const EMPTY_REPORT: StoreReport = {
  schemaVersion: null,
  hostId: null,
  journalMode: null,
  tables: {},
  halfFree: false,
  blockedFiles: 0,
};

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
}

// `meter doctor`: the checks (`checks.ts`), each with the command that mends it, then how many there are to mend. `--all` adds
// the technical lines, `--json` prints both as one object. It only looks: no database is made, nothing is written, and the
// programs it asks change nothing (`--dry-run` starts none). No timestamps and no PIDs among the technical lines.
export function doctorCommand(deps: ServiceDeps & FactPlaces): Command {
  const resolved = resolveDeps(deps);
  return {
    name: ["doctor"],
    flags: { all: "boolean" },
    // a key it does not know is one of the checks
    lenient: () => true,
    // the zone is looked up here: a store that cannot be opened is one of the checks, not an error before them
    zone: false,
    async run({ flags, config: given, io }) {
      const dryRun = flags["dry-run"] === true;
      const facts = await gatherFacts(
        {
          config: given,
          env: io.env,
          dryRun,
          ...(typeof flags.config === "string" ? { configPath: flags.config } : {}),
        },
        resolved,
        deps,
      );
      let config = given;
      let report = EMPTY_REPORT;
      if (!SHUT.includes(facts.reads.trouble)) {
        try {
          config = resolveTimezone(given, { look: true });
          report = inspectStore(config.dbPath) ?? EMPTY_REPORT;
        } catch (error) {
          // the store could be opened a moment ago and cannot now: one of the checks too
          const trouble = troubleOf(error);
          if (trouble === null) throw error;
          facts.reads.trouble = trouble;
        }
      }
      const shut = SHUT.includes(facts.reads.trouble);
      const checks = checksOf(facts);
      // a history that could not be looked into is a failure of the run too; a dry run only tells
      const code = shut && !dryRun ? 1 : 0;
      const result = {
        checks,
        schemaVersion: report.schemaVersion,
        hostId: report.hostId,
        dbPath: config.dbPath,
        journalMode: report.journalMode,
        tables: report.tables,
        blockedFiles: report.blockedFiles,
        lock: lockState(config.lockDir, INSTANCE_LOCK),
        timezone: config.timezone,
        timezoneSource: config.timezoneSource,
        targets: config.targets.map((target) => target.name),
        statusLine: statusLineState(config, io.env),
        config,
      };
      if (flags.json === true) {
        io.out(`${JSON.stringify(sortKeys(result))}\n`);
        return code;
      }
      io.out(checkText(checks));
      if (flags.all !== true) {
        io.out(`\n${verdictText(checks)} Details: meter doctor --all\n`);
        return code;
      }
      io.out(
        [
          "",
          verdictText(checks),
          "",
          `db: ${result.dbPath}`,
          `schema version: ${result.schemaVersion ?? "none (no database)"}`,
          `host id: ${result.hostId ?? "none"}`,
          `journal mode: ${result.journalMode ?? "none"}`,
          `lock: ${result.lock}`,
          `unread source files: ${result.blockedFiles}`,
          `time zone: ${result.timezone} (${result.timezoneSource})`,
          `publish targets: ${config.targets.map((t) => (t.kind === "corlecti-map" && t.boardId === null ? `${t.name} (no board configured)` : t.name)).join(", ")}`,
          `status line: ${result.statusLine}`,
          ...Object.entries(result.tables).map(([name, count]) => `  ${name}: ${count} rows`),
          ...(report.halfFree
            ? ["more than half of the file is free space: the next `meter sync` gives it back"]
            : []),
          "",
        ].join("\n"),
      );
      return code;
    },
  };
}
