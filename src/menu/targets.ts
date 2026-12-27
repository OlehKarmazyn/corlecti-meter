import { clickable } from "./names.js";
import { GREY, isLink, type Loose, money, RED, shownName, TEXT3, text } from "./text.js";
import { ago, ahead } from "./times.js";

// The group of the targets: what each last got, its map and its projects, a click per project of a list.

// A click on a project row: `meter projects <target> add|remove <name>`, then `meter status`
const CLICK =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" projects "$2" "$3" "$4" && "$0" "$1" status\' param3="__NODE__" param4="__CLI__"';

export function boardless(target: Loose): boolean {
  return target !== null && typeof target === "object" && target.board === false;
}

/** What the group's headline and rows are made of. */
export interface Targets {
  targets: Loose[];
  runTimes: number[];
  newestRun: number;
  runUnreadable: boolean;
  settable: boolean;
}

export function targetLines(lines: string[], group: Targets, ingestLine: string | null, now: Date): void {
  const { targets, runTimes, newestRun, runUnreadable, settable } = group;
  const groupLines: string[] = [];
  let badSaid: string | null = null;
  const usable = targets.filter((target) => target !== null && typeof target === "object");
  usable.forEach((target) => {
    const name = typeof target.name === "string" ? target.name : "?";
    const nameOk = /^[a-z0-9][a-z0-9-]*$/.test(name);
    const run = target.lastRun;
    let said: string;
    let bad = false;
    if (run && typeof run === "object") {
      const runAt = typeof run.at === "string" ? new Date(run.at).getTime() : NaN;
      said =
        (run.outcome === "ok" ? "ok" : run.outcome === "refused" ? "refused" : "failed") +
        " " +
        (ahead(runAt, now) ? "in the future" : ago(run.at, now));
      bad = run.outcome !== "ok" || ahead(runAt, now);
    } else {
      said = "no sync yet";
    }
    if (bad && badSaid === null) badSaid = `${text(name)} ${said}`;
    // a target that is off is not run: it says so instead of its last run
    if (target.enabled === false) groupLines.push(`--${text(name)}: off${GREY}`);
    else groupLines.push(`--${text(name)}: ${said}${bad ? RED : TEXT3}`);
    if (isLink(target.mapUrl)) {
      groupLines.push(
        `--${usable.length > 1 ? `Open map: ${text(name)}` : "Open map"} | href=${target.mapUrl}`,
      );
    }
    const projects: Loose[] = Array.isArray(target.projects) ? target.projects : [];
    if (projects.length === 0) {
      groupLines.push(`--Projects on ${text(name)}: none yet${GREY}`);
      return;
    }
    groupLines.push(`--Projects on ${text(name)}`);
    // a target that publishes every project has no list a click could add to or remove from: its rows are shown, never
    // clickable. A file of an older build has no projectsMode and keeps its clicks.
    const everything = target.projectsMode === "all";
    projects.forEach((project) => {
      if (project === null || typeof project !== "object" || typeof project.name !== "string") return;
      const shown = `----${shownName(project.name)} · ${money(project.cost30, 2)}`;
      // a name that could read as shell, as a SwiftBar parameter or as a flag is shown, never clickable
      const plain = clickable(project.name);
      if (!everything && settable && nameOk && plain && typeof project.on === "boolean") {
        groupLines.push(
          shown +
            " | " +
            (project.on ? "checked=true " : "") +
            CLICK +
            " param5=" +
            name +
            " param6=" +
            (project.on ? "remove" : "add") +
            ' param7="' +
            project.name +
            '" terminal=false refresh=true',
        );
      } else {
        groupLines.push(shown + GREY);
      }
    });
    if (everything)
      groupLines.push(`----publishes all projects — write a list in config.json to pick${GREY}`);
  });
  // one headline for all targets: the first one that went wrong, else the newest sync; "Maps" while every target is a board
  const word = usable.every((target) => target.kind === undefined || target.kind === "corlecti-map")
    ? "Maps · "
    : "Targets · ";
  let headline: string;
  if (badSaid !== null) headline = word + badSaid;
  else if (runTimes.length > 0) headline = `${word}synced ${ago(new Date(newestRun).toISOString(), now)}`;
  else if (runUnreadable) headline = `${word}synced at an unknown time`;
  else headline = `${word}no sync yet`;
  lines.push("---", headline + (badSaid !== null ? RED : TEXT3));
  if (ingestLine !== null) lines.push(`--${ingestLine}`);
  Array.prototype.push.apply(lines, groupLines);
}
