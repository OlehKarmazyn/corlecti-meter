import { openConfig, sentence } from "./rows.js";
import { boardless } from "./targets.js";
import { BREAK_ONE, GREY, type Loose, positive, RED, TEXT3, text } from "./text.js";
import { ago, ahead } from "./times.js";

// Whether what status.json says is healthy and current, and the lines that say why it is not.

const STALE_MS = 7 * 24 * 3600 * 1000;

export interface Health {
  /** every target of the file, and those with a board (the menu's groups and its health are about what is published) */
  allTargets: Loose[] | null;
  targets: Loose[] | null;
  ingestAt: number;
  noLogs: boolean;
  ingestStale: boolean;
  writtenAt: number;
  statusStale: boolean;
  runTimes: number[];
  newestRun: number;
  runUnreadable: boolean;
  runInFuture: boolean;
  runStale: boolean;
  remotesDown: Loose[];
  unknown: string[];
  settable: boolean;
  red: boolean;
}

/** `staleAfter`: seconds, the installer's; the file's own rhythm wins over it. */
export function healthOf(status: Loose, now: Date, staleAfter: number, programThere: boolean): Health {
  const allTargets: Loose[] | null = Array.isArray(status.targets) ? status.targets : null;
  // a target without a board has no group and no health
  const targets = allTargets === null ? null : allTargets.filter((target) => !boardless(target));
  const ingestAt = typeof status.lastIngestAt === "string" ? new Date(status.lastIngestAt).getTime() : NaN;
  // no log was ever there to read (Claude Code has not run on this Mac yet): said in grey, not a failure
  const noLogs = status.noLogs === true;
  const ingestStale =
    !noLogs && (Number.isNaN(ingestAt) || now.getTime() - ingestAt > STALE_MS || ahead(ingestAt, now));
  const anyRefused = (targets || []).some((target) => target?.lastRun && target.lastRun.outcome !== "ok");
  // nobody rewrote the file for too long (the job is dead, or its status stage refuses and keeps the old file): not healthy,
  // whatever the old file says. A time or a threshold that cannot be read counts as stale.
  // A time from the future (the clock ran ahead, or was set back since) never gets old, so it counts as stale as well.
  // the rhythm of the file wins over the one of the last install: it can be changed in Settings
  const rhythm = status.rhythm !== null && typeof status.rhythm === "object" ? status.rhythm : {};
  const statusLate = positive(rhythm.readLateSeconds) ? rhythm.readLateSeconds : staleAfter;
  const runLate = positive(rhythm.publishLateSeconds) ? rhythm.publishLateSeconds : staleAfter;
  const writtenAt = typeof status.generatedAt === "string" ? new Date(status.generatedAt).getTime() : NaN;
  const statusStale =
    Number.isNaN(writtenAt) ||
    !(statusLate > 0) ||
    now.getTime() - writtenAt > statusLate * 1000 ||
    ahead(writtenAt, now);
  // generatedAt is rewritten by any writer of status.json (a click runs `meter status`), so a dead job does not stop it. The
  // newest real sync (lastRun.at) must be fresh too, when there is one: no lastRun at all is "no sync yet", not red.
  const runTimes: number[] = [];
  let runUnreadable = false;
  (targets || []).forEach((target) => {
    if (target?.lastRun && typeof target.lastRun === "object") {
      const at = typeof target.lastRun.at === "string" ? new Date(target.lastRun.at).getTime() : NaN;
      if (Number.isNaN(at)) runUnreadable = true;
      else runTimes.push(at);
    }
  });
  const newestRun = runTimes.length > 0 ? Math.max.apply(null, runTimes) : NaN;
  const runInFuture = runTimes.some((at) => ahead(at, now));
  let runStale =
    (runTimes.length > 0 || runUnreadable) &&
    (runInFuture || Number.isNaN(newestRun) || !(runLate > 0) || now.getTime() - newestRun > runLate * 1000);
  // remotes (config `remotes`) whose last pull failed: a label and a readable time, or the entry is left out
  const remotesDown = (Array.isArray(status.remotes) ? status.remotes : []).filter(
    (remote: Loose) =>
      remote !== null &&
      typeof remote === "object" &&
      typeof remote.label === "string" &&
      remote.label !== "" &&
      typeof remote.since === "string" &&
      !Number.isNaN(new Date(remote.since).getTime()),
  );
  // what the job met in config.json and does not know (status.json `unknownSettings`): it reads on and publishes nothing
  const unknown: string[] = (Array.isArray(status.unknownSettings) ? status.unknownSettings : []).filter(
    (item: Loose) => typeof item === "string",
  );
  // nothing was published on purpose, so the last sync of a board may be of any age
  if (unknown.length > 0) runStale = false;
  // every command behind a switch refuses such a config: the rows are shown without a click
  const settable = programThere && unknown.length === 0;
  // a remote that cannot be reached is not red: another machine is often simply off, and its last copy is still counted
  const red = ingestStale || anyRefused || statusStale || runStale || !programThere || unknown.length > 0;
  return {
    allTargets,
    targets,
    ingestAt,
    noLogs,
    ingestStale,
    writtenAt,
    statusStale,
    runTimes,
    newestRun,
    runUnreadable,
    runInFuture,
    runStale,
    remotesDown,
    unknown,
    settable,
    red,
  };
}

/** A setting the job does not know: it reads on and publishes nothing, and the menu says so. */
export function unknownLines(
  lines: string[],
  unknown: string[],
  configPath: Loose,
  syncNow: string,
): string[] {
  if (unknown.length === 0) return lines;
  lines.push(`Nothing is published: a setting is not known to this copy of Meter${RED}`);
  unknown.slice(0, 5).forEach((item) => {
    lines.push(sentence(item));
  });
  lines.push(`--After an update: run "meter install" in Terminal${TEXT3}`);
  lines.push(`--A typing error: correct config.json, then Sync now${TEXT3}`);
  return lines.concat(openConfig(configPath), `--${syncNow}`);
}

/** What the script knows of the job: where its log is, the log's last line and its time, how to reach the job. */
export interface Job {
  logPath: string;
  logLine: string;
  logMtime: number;
  uid: string;
  label: string;
  syncNow: string;
}

// one short red headline; the advice and the two places to look are its submenu, so the menu keeps its width
export function staleLines(
  lines: string[],
  health: Health,
  generatedAt: Loose,
  job: Job,
  now: Date,
): string[] {
  const { statusStale, runStale, writtenAt, newestRun, runInFuture } = health;
  const { logPath, logLine, logMtime, uid, label, syncNow } = job;
  if (!(statusStale || runStale)) return lines;
  const whatIsOld = statusStale
    ? "updated " +
      (Number.isNaN(writtenAt)
        ? "at an unknown time"
        : ahead(writtenAt, now)
          ? "in the future"
          : ago(generatedAt, now))
    : "last sync " +
      (Number.isNaN(newestRun)
        ? "at an unknown time"
        : runInFuture
          ? "in the future"
          : ago(new Date(newestRun).toISOString(), now));
  // the sentences loadConfig and the config sections refuse with: `config: …` or the key path of the setting
  // the sentence the config loader adds when it kept a copy; the line before it is the refusal itself
  const COPY_SENTENCE = ". A copy from before meter's last change is at ";
  let head = logLine;
  let copyPath: string | null = null;
  const cutAt = logLine.lastIndexOf(COPY_SENTENCE);
  if (cutAt >= 0) {
    const kept = /^(\/.+)\.bak\.$/.exec(logLine.slice(cutAt + COPY_SENTENCE.length));
    if (kept !== null) {
      head = logLine.slice(0, cutAt);
      copyPath = kept[1] as string;
    }
  }
  // `config: …` or the key path of the setting. A section name alone is a refusal only with its exact message: the job's
  // own stages print lines such as `publish: board unreachable` too.
  const keyed =
    /^(config|dbPath|statusPath|appDir|lockDir|claudeDir|timezone|hostLabel|aliases|groups|sources|publish|service|planPriceUsd|menuBar|remotes|limits|notify)(?:([.[])[^:]*)?: /.exec(
      head,
    );
  const refusal =
    logMtime * 1000 > writtenAt &&
    keyed !== null &&
    (!/^(?:sources|publish|service|menuBar|remotes|limits|notify)$/.test(keyed[1] as string) ||
      keyed[2] !== undefined ||
      /^(?:(?:sources|publish|service|menuBar|limits|notify): expected (?:an object|at least one target)|remotes: expected an array)$/.test(
        head,
      ));
  const logOpen =
    typeof logPath === "string" && /^\/[^"'\\|]+$/.test(logPath) && !BREAK_ONE.test(logPath)
      ? `--Open the job log | bash=/usr/bin/open param1="${logPath}" terminal=false`
      : `--Job log: ${text(logPath)}${GREY}`;
  if (refusal) {
    lines.push(`Settings file has an error${RED}`);
    // the file named by the refusal, anchored at both ends so that a key with a line break cannot plant another path
    const named =
      /^config: (\/.+) is not valid JSON$/.exec(head) ||
      /^config: cannot read (\/.+?): E[A-Z0-9]+: [a-z ]+, [a-z]+(?: '\1')?$/.exec(head);
    const configPath =
      named !== null ? (copyPath === null || named[1] === copyPath ? (named[1] as string) : null) : copyPath;
    // the shown line names the file as config.json, and leaves out the sentence about the copy (it has its own row)
    let shownLine = head;
    if (configPath !== null)
      shownLine = shownLine
        .split(`${configPath}.bak`)
        .join("config.json.bak")
        .split(configPath)
        .join("config.json");
    lines.push(sentence(shownLine));
    if (copyPath !== null)
      lines.push(`--Fix config.json, or restore the copy meter kept (config.json.bak)${TEXT3}`);
    // a value this copy cannot take may be one of a newer Meter; a file that cannot be read or parsed is not
    if ((keyed as RegExpExecArray)[1] !== "config")
      lines.push(`--After an update of Meter: run "meter install" in Terminal${TEXT3}`);
    const out = lines.concat(openConfig(configPath));
    out.push(`--${syncNow}`);
    out.push(logOpen);
    return out;
  }
  lines.push(`Out of date \u2014 ${whatIsOld}${RED}`);
  // an update that `meter install` did not follow: the job is the old copy and refuses the newer history (`SchemaTooNewError`)
  // and the three refusals about the history (`src/store/`), and a changed price that no run takes by itself (`src/pricing/`),
  // by their fixed words
  const said = (words: string): boolean => logMtime * 1000 > writtenAt && logLine.indexOf(words) >= 0;
  lines.push(
    (said("the history was made by a newer version of Meter")
      ? '--Meter was updated, the background job was not: run "meter install" in Terminal'
      : said("the history is gone")
        ? '--The history is gone: run "meter restore" in Terminal'
        : said("no copy of the history could be made")
          ? '--Meter was updated and could not copy the history first: run "meter sync" in Terminal'
          : said("the history could not be brought to the new format")
            ? '--Meter was updated and could not bring the history to its new format: run "meter sync" in Terminal'
            : said("run `meter reprice`")
              ? '--Meter\'s prices changed, and history is not recounted on its own: run "meter reprice" in Terminal'
              : "--The sync job has not run (a sleeping Mac skips it)") + TEXT3,
  );
  lines.push(`--${syncNow}`);
  // the log path is the installer's, but it goes into a quoted parameter: a quote or a line break in it gets no click
  lines.push(logOpen);
  lines.push(
    "--Show the job in Terminal | bash=/bin/launchctl param1=print param2=gui/" +
      uid +
      "/" +
      label +
      " terminal=true",
  );
  return lines;
}
