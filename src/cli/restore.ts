import { basename } from "node:path";
import { ConfigError } from "../config/index.js";
import { nowIso } from "../rollup/clock.js";
import { copyAt, copyFolder, isDamaged } from "../store/backup.js";
import { INSTANCE_LOCK, LockHeldError, lockState, withLock } from "../store/lock.js";
import { asideName, fingerprint, PutBackError, putBack, type RestoreSeams } from "../store/restore.js";
import { SCHEMA_VERSION } from "../store/schema.js";
import { type Ask, InputEnded, linesAsker } from "./ask.js";
import { ago, brokenText, type Facts, holdings, lossText, minuteOf, poorerText } from "./checks.js";
import { historyFacts } from "./facts.js";
import type { Command } from "./index.js";
import { askYesNo } from "./setup-answers.js";

export interface RestoreDeps {
  /** default: lines of stdin */
  ask?: Ask;
  seams?: RestoreSeams;
}

const BUSY =
  "restore: another meter run is in progress. Nothing is changed. Run meter restore again when it has ended\n";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What lies at the place of the history now, and where it goes. */
function historyText(
  trouble: Facts["reads"]["trouble"],
  copies: Facts["copies"],
  fingerprinted: string,
): string {
  // no store and no `-wal`
  if (fingerprinted === "- / -") return "There is no history there now.";
  const stays = "It is moved aside, nothing is deleted.";
  if (trouble === "gone" || copies.stored === null) {
    const state =
      trouble === "damaged" ? "damaged" : trouble === "not a store" ? "no history of Meter" : "empty";
    return trouble === "gone" && !copies.emptied
      ? "The history is missing; its -wal, which is left, is moved aside, nothing is deleted."
      : `What is there now is ${state}. ${stays}`;
  }
  return trouble === "damaged"
    ? `The history there now is damaged; ${holdings(copies.stored)} in it can still be counted. ${stays}`
    : `The history there now holds ${holdings(copies.stored)}. ${stays}`;
}

/** Why there is nothing to put back, and the exit code: 1 when a copy is needed. */
function nothing(
  facts: Facts["copies"],
  trouble: Facts["reads"]["trouble"],
  now: string,
): { line: string; code: 0 | 1 } {
  const { folder, closed, best, broken, newer, poorer, stored, own } = facts;
  if (closed === "unreadable") return { line: `${folder} cannot be opened by this user`, code: 1 };
  if (broken.length > 0) return { line: `no copy can be put back${brokenText(broken)}`, code: 1 };
  if (newer && best === null && stored === null)
    return { line: "the copies were made by a newer version of Meter than this one", code: 1 };
  if (stored === null || trouble === "damaged")
    return {
      line:
        own.count === 0
          ? `there is no copy of the history in ${folder}`
          : `no copy in ${folder} can be put back`,
      code: 1,
    };
  const line = "Nothing to put back: no copy holds more than the history.";
  return {
    line: `${line}${poorer === null ? "" : ` ${poorerText(poorer, stored, now)}`} meter restore --from <copy> puts one back all the same`,
    code: 0,
  };
}

// `meter restore [--from <copy>] [--yes] [--dry-run]`: puts a copy of the history in its place, by default the one `meter
// doctor` offers. It looks, says what will be moved and what is lost, asks for one yes (the end of the input is none), and only
// then takes the instance lock. A run that holds the lock is not waited for, and a history that changed since the question is
// left as it is. Nothing is deleted (`src/store/restore.ts`), and no other command runs this one.
export function restoreCommand(deps: RestoreDeps = {}): Command {
  return {
    name: ["restore"],
    flags: { from: "string", yes: "boolean" },
    // the store may not open at all
    zone: false,
    async run({ flags, config, io }) {
      const dryRun = flags["dry-run"] === true;
      const now = nowIso(io.env);
      const refuse = (line: string, code: number): number => {
        io.err(`restore: ${line}. Nothing is changed\n`);
        return code;
      };
      const held = (): boolean => lockState(config.lockDir, INSTANCE_LOCK) === "held";
      if (held()) {
        io.err(BUSY);
        return 1;
      }
      const seen = fingerprint(config.dbPath);
      const { trouble, why, copies } = historyFacts(config.dbPath, now, false);
      if (trouble === "out of reach") return refuse(String(why), 1);
      if (trouble === "locked")
        return refuse("another program has the history open: meter doctor says how to find it", 1);

      let copy: Facts["copies"]["best"] = copies.best;
      if (typeof flags.from === "string") {
        const named = copyAt(config.dbPath, flags.from);
        if (named === null)
          throw new ConfigError(
            `restore: ${flags.from} is not one of the copies in ${copyFolder(config.dbPath)}. Nothing is changed. meter restore --dry-run names the one it would take`,
          );
        const name = basename(flags.from);
        if (named === "does not open" || isDamaged(named.path)) return refuse(`${name} is damaged`, 1);
        if (named.version > SCHEMA_VERSION)
          return refuse(`${name} was made by a newer version of Meter than this one`, 1);
        copy = named;
      }
      if (copy === null) {
        const { line, code } = nothing(copies, trouble, now);
        if (code === 1) return refuse(line, code);
        io.out(`${line}\n`);
        return code;
      }

      // for a history that is gone what is newer than the copy went before this
      const loss = lossText(copies.stored, copy, trouble !== "gone" && seen !== "- / -");
      io.out(
        `This ${dryRun ? "would" : "will"} put back the copy of the history made ${ago(copy.at, now)}, with ${holdings(copy)}:

  from  ${copy.path}
  to    ${config.dbPath}

${historyText(trouble, copies, seen)}
${loss}${typeof flags.from === "string" ? "" : brokenText(copies.broken).slice(1)}
`,
      );
      if (dryRun) {
        if (seen !== "- / -") io.out(`Its new name would be ${asideName(config.dbPath, now)}\n`);
        io.out("This was a dry run: nothing is changed.\n");
        return 0;
      }
      if (flags.yes !== true) {
        const lines = deps.ask === undefined ? linesAsker(process.stdin, io.out) : null;
        try {
          if (!(await askYesNo(deps.ask ?? (lines as Ask), io.out, "Put this copy back? y or n:"))) {
            io.out("Nothing is changed.\n");
            return 0;
          }
        } catch (error) {
          if (!(error instanceof InputEnded)) throw error;
          io.err(
            "restore: the input ended before an answer. Nothing is changed. meter restore --yes answers beforehand\n",
          );
          return 2;
        } finally {
          lines?.close();
        }
      }

      const { path } = copy;
      try {
        const aside = await withLock(
          INSTANCE_LOCK,
          () => {
            if (fingerprint(config.dbPath) !== seen) return null;
            return putBack(config.dbPath, path, now, deps.seams);
          },
          { dir: config.lockDir },
        );
        if (aside === null) {
          io.err(
            "restore: the history changed since the question. Nothing is changed. Run meter restore again\n",
          );
          return 1;
        }
        const kept =
          aside.length === 0
            ? ""
            : trouble === "gone"
              ? " The files moved aside stay until you delete them."
              : ` The limit readings recorded after ${minuteOf(copy.at)} are only in the files moved aside: keep those as long as you may want them.`;
        io.out(`\nPut back: ${config.dbPath}\n`);
        if (aside.length > 0) io.out(`Moved aside: ${aside.join(", ")}\n`);
        io.out(`Next: meter sync. It reads again what Claude Code's logs still hold.${kept}\n`);
        return 0;
      } catch (error) {
        if (error instanceof LockHeldError) {
          io.err(BUSY);
          return 1;
        }
        if (!(error instanceof PutBackError)) return refuse(message(error), 1);
        io.err(
          `restore: ${error.message}. The copy is not put back yet, and nothing is lost: ${error.aside.join(", ")}. Run meter restore again\n`,
        );
        return 1;
      }
    },
  };
}
