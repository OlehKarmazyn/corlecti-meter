import { displayMenu, menuBarMenu } from "./display.js";
import { displayOf, figure, type Hidden, isLimitMetric, windowLines } from "./figures.js";
import { healthOf, type Job, staleLines, unknownLines } from "./health.js";
import { freshen, limitsOf, limitTitle, paceOf, planLines } from "./limits.js";
import { openDashboard } from "./rows.js";
import { settingsMenu } from "./settings.js";
import { boardless, targetLines } from "./targets.js";
import { GREY, isLink, type Loose, RED, shownName, TEXT3, text } from "./text.js";
import { ago, ahead, inTime, sinceText } from "./times.js";
import { waitRows } from "./waits.js";

// The menu bar's program. The plugin's script reads the files and hands them over; `run` turns them into the menu.

// the JavaScript of macOS: the standard input is read with its own bridge
declare const ObjC: { import(name: string): void; unwrap(value: unknown): string };
declare const $: Loose;

const METER_ICON =
  "iVBORw0KGgoAAAANSUhEUgAAAA4AAAAsCAYAAABVLInsAAAACXBIWXMAABYlAAAWJQFJUiTwAAABDklEQVR4nO2TsUoDQRCGPy8WQS2DKa4VsRRfQSxTprHPq/gAySPEI1ja+gJiYwIBQbDTK4KFAQvBQC4szMGw7GbvrsiluB+G5Wbmn/9nbhfqQgxkEt/Aoaqdq9pnnowcQzrAjfruu5Rs4r+ctxbxL2R1BnwAv8ARcCb5SciqKSbACdBTNpOQ4lQt4xF4BRZA21Z0EQ1egJXkhkCryFYN7tUv8dp0KZ6KolkULsUGu8BcPaHMimfd6LsAlXEsKuYSOFFZMWqIDepF7HlSKXC37Yr6iJnEIG/0TVgCBxLmiY0lfxki2jADDJ6oYHXkI2nij5V7A9bAVRmrKfAgdq/LEAG+5OyWJb7LeVGwf5+wAQAjUi/4Ca+TAAAAAElFTkSuQmCC";

// Every account of this Mac can list the arguments of a running program, so what the files say (status.json names projects) comes
// on the standard input: status.json, the status line's last.json and the line of the job log, a NUL between them. A text that is
// no UTF-8 is no menu. The arguments are the clock, the user, the installer's own words and paths, and two times of files.
export function run(argv: string[]): string {
  ObjC.import("Foundation");
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const texts = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)).split(
    "\u0000",
  );
  return menu(
    [texts[0] as string].concat(argv.slice(0, 7), [
      texts[2] as string,
      argv[7] as string,
      texts[1] as string,
      argv[8] as string,
    ]),
  );
}

export function menu(argv: string[]): string {
  const raw = argv[0] as string;
  const nowText = argv[1];
  const uid = argv[2] as string;
  const label = argv[3] as string;
  const staleAfter = Number(argv[4]);
  // the job's program and app copy are there (the script looked), and where its error log is
  const programThere = argv[5] === "1" && argv[6] === "1";
  const logPath = argv[7] as string;
  // the last non-empty line of the job log, handed over only for a menu that is already stale (see the end of the script)
  const logLine = typeof argv[8] === "string" ? Array.from(argv[8]).slice(0, 500).join("") : "";
  // when the log was last written (epoch seconds): a refusal older than the status file is not why the menu is stale now
  const logMtime = Number(argv[9]);
  // the status line's last.json, as the script read it (empty when there is none)
  const spoolText = typeof argv[10] === "string" ? argv[10] : "";
  // when the running sync began (epoch seconds, the lock file's time); empty when no sync runs
  const syncingSince =
    typeof argv[11] === "string" && /^[0-9]+$/.test(argv[11]) ? Number(argv[11]) * 1000 : NaN;
  const now = nowText ? new Date(nowText) : new Date();

  // "Sync now" leaves a request beside the lock (`sync-now`: the job's next run is the full sync) and starts the job; a job
  // that is running already answers the request on its next tick. While a sync runs the row says so instead; a lock held
  // for more than half an hour gets the click back.
  const syncRequest = "__LOCK__".replace(/[^/]*$/, "sync-now");
  const syncing = !Number.isNaN(syncingSince) && now.getTime() - syncingSince < 30 * 60 * 1000;
  const syncNow = syncing
    ? `Syncing\u2026 started ${ago(new Date(syncingSince).toISOString(), now)}${GREY}`
    : 'Sync now | bash=/bin/sh param1=-c param2=\'/usr/bin/touch "$0" && /bin/launchctl kickstart "$1"\' param3="' +
      syncRequest +
      '" param4=gui/' +
      uid +
      "/" +
      label +
      " terminal=false refresh=true";

  const unreadable = (why: string): string =>
    [`\u2248 n/a API today${RED}`, "---", text(why) + RED, syncNow].join("\n");

  try {
    let status: Loose = null;
    try {
      status = JSON.parse(raw);
    } catch (_parseError) {
      status = null;
    }
    if (status === null || typeof status !== "object")
      return unreadable("status.json is missing or unreadable");
    if (status.schema !== "corlecti-meter/status@1")
      return unreadable("status.json is from another version of the meter");
    const job: Job = { logPath, logLine, logMtime, uid, label, syncNow };
    return menuOf(status, job, spoolText, staleAfter, programThere, now);
  } catch (_failure) {
    return unreadable("status.json could not be read");
  }
}

/** The menu of a status file this program knows. */
function menuOf(
  status: Loose,
  job: Job,
  spoolText: string,
  staleAfter: number,
  programThere: boolean,
  now: Date,
): string {
  const health = healthOf(status, now, staleAfter, programThere);
  const {
    allTargets,
    targets,
    ingestAt,
    noLogs,
    ingestStale,
    statusStale,
    remotesDown,
    unknown,
    settable,
    red,
  } = health;

  const shown = displayOf(status.display);
  const titleWindow = status[shown.title.window];
  const tw = titleWindow !== null && typeof titleWindow === "object" ? titleWindow : {};
  const WORDS: Record<string, string> = { today: "today", last7: "7d", last30: "30d" };
  // the limits (status.json `limits`, config `limits.enabled`), made current by the status line's last.json, and the pace warning
  const plan = limitsOf(status.limits, now);
  freshen(plan, spoolText, now);
  const pace = paceOf(status.limits, plan);
  // the period word follows the last figure that reads a window; a limit figure carries its own word
  const titleMetrics =
    shown.title.second === null ? [shown.title.metric] : [shown.title.metric, shown.title.second];
  let lastWindowed = -1;
  titleMetrics.forEach((metric, i) => {
    if (!isLimitMetric(metric)) lastWindowed = i;
  });
  const titleWindowed = lastWindowed >= 0;
  const title = titleMetrics
    .map((metric, i) => {
      if (isLimitMetric(metric))
        return limitTitle(
          metric,
          plan,
          titleMetrics.length === 2 &&
            isLimitMetric(titleMetrics[0] as string) &&
            isLimitMetric(titleMetrics[1] as string),
          now,
        );
      return figure(metric, tw, shown.tokens) + (i === lastWindowed ? ` ${WORDS[shown.title.window]}` : "");
    })
    .join(" · ");
  // a title of limit figures only is a bare percent: "MTR" in three stacked bold letters (a template image, @2x) says whose
  // it is. The pace warning is not in the title; it stays beside the 7-day figure in the menu.
  const allLimits = titleMetrics.every(isLimitMetric);
  const titleLine =
    title + (red ? RED : "") + (allLimits ? `${red ? " " : " | "}templateImage=${METER_ICON}` : "");
  let lines = [titleLine, "---"];
  if (!programThere) lines.push(`node or app copy is gone \u2014 rerun "meter install"${RED}`);
  lines = unknownLines(lines, unknown, status.configPath, job.syncNow);
  lines = staleLines(lines, health, status.generatedAt, job, now);

  // logs in a format this version does not know: the one warning of status.json that is a line here too
  (Array.isArray(status.warnings) ? status.warnings : []).forEach((warning: Loose) => {
    if (typeof warning === "string" && /^Claude Code (?:\S+ )?logs only partly read: /.test(warning))
      lines.push(text(warning) + RED);
  });
  // one grey line per remote that cannot be reached; its usage up to its last copy is still counted
  remotesDown.forEach((remote) => {
    lines.push(
      `${shownName(remote.label)}: not reached since ${sinceText(remote.since, status.timezone, now)}${GREY}`,
    );
  });
  // a late file says nothing about now: whoever waited then may be done
  if (!statusStale) Array.prototype.push.apply(lines, waitRows(status.waiting, status.timezone, now));
  // the limits module could not get fresh figures: said whatever `show` holds (the figures below are then only the last good ones)
  if (plan !== null && plan.problem !== null) {
    const problemSince = Number.isNaN(new Date(plan.problem.since).getTime())
      ? ""
      : ` since ${sinceText(plan.problem.since, status.timezone, now)}`;
    lines.push(`Plan limits: ${text(plan.problem.reason)}${problemSince}${RED}`);
  }
  // a notification is switched on and does not come (`notify.problem`): else nobody would know until a limit has run out
  const stopped = status.notify !== null && typeof status.notify === "object" ? status.notify.problem : null;
  if (stopped !== null && typeof stopped === "object" && typeof stopped.reason === "string") {
    lines.push(`Notifications do not come: ${text(stopped.reason)}${RED}`);
    lines.push(`--Since ${sinceText(stopped.since, status.timezone, now)}. What to do: meter doctor${TEXT3}`);
  }

  const ingestLine =
    (typeof status.lastIngestAt === "string"
      ? `Last read: ${ahead(ingestAt, now) ? "in the future" : ago(status.lastIngestAt, now)}`
      : "Last read: never") + (ingestStale ? RED : TEXT3);
  // a stale ingest is a danger line of its own, right under the red headlines; a healthy one sits in the Maps group
  if (ingestStale) lines.push(ingestLine);
  if (noLogs) lines.push(`No Claude Code logs yet: use Claude Code once, then Sync now${GREY}`);

  const WINDOW_LABELS: Record<string, string> = {
    today: "Today",
    last7: "Last 7 days",
    last30: "Last 30 days",
  };
  shown.windows.forEach((key, index) => {
    if (index > 0) lines.push("---");
    let hidden: Hidden | null = null;
    if (index === 0 && titleWindowed && shown.windows.indexOf(shown.title.window) < 0 && tw === Object(tw)) {
      const words: Record<string, string> = { today: "today", last7: "7 days", last30: "30 days" };
      hidden = { win: tw, word: words[shown.title.window] as string };
    }
    Array.prototype.push.apply(
      lines,
      windowLines(
        WINDOW_LABELS[key] as string,
        key,
        status[key],
        shown,
        status.generatedAt,
        status.timezone,
        hidden,
      ),
    );
  });
  // hints only when there is something to say: a number, or whole hits
  if (typeof status.valueMultiple === "number") {
    lines.push(`Value multiple (30 days): ${status.valueMultiple}×${TEXT3}`);
  }
  planLines(lines, plan, shown.show, pace, now);
  const limit = status.rateLimit;
  // the count is the one figure printed as it stands: anything but a whole number is left out, with its line
  if (
    limit &&
    typeof limit === "object" &&
    typeof limit.hits === "number" &&
    Number.isInteger(limit.hits) &&
    limit.hits >= 0
  ) {
    const resets = limit.resetsAt ? inTime(limit.resetsAt, now) : null;
    lines.push(
      "Rate limit: " +
        limit.hits +
        (limit.hits === 1 ? " hit" : " hits") +
        " in 7 days, last " +
        ago(limit.lastAt, now) +
        (resets === null ? "" : `, resets ${resets}`) +
        TEXT3,
    );
  }

  if (targets === null) {
    if (isLink(status.mapUrl)) {
      lines.push("---", `Open map | href=${status.mapUrl}`);
    }
  }
  // no group to hold it: a healthy ingest age stands alone
  if ((targets === null || targets.length === 0) && !ingestStale && !noLogs) lines.push("---", ingestLine);
  if (targets !== null && targets.length > 0) {
    targetLines(
      lines,
      {
        targets,
        runTimes: health.runTimes,
        newestRun: health.newestRun,
        runUnreadable: health.runUnreadable,
        settable,
      },
      !ingestStale && !noLogs ? ingestLine : null,
      now,
    );
  }
  lines.push("---");
  Array.prototype.push.apply(lines, menuBarMenu(shown, settable, plan !== null, titleWindowed));
  Array.prototype.push.apply(lines, displayMenu(shown, settable, plan !== null));
  Array.prototype.push.apply(
    lines,
    settingsMenu(
      // a target that needs what is not known is not in the file: that is no Mac without a board
      unknown.length > 0 && (allTargets || []).every(boardless) ? null : allTargets,
      plan,
      status.limits,
      status.notify,
      status.rhythm,
      status.configPath,
      settable,
    ),
  );
  lines.push(openDashboard(programThere), job.syncNow);
  return lines.join("\n");
}
