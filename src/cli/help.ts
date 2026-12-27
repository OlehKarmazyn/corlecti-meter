import { MENU_WINDOWS, METRICS, SHOW_ITEMS, TOKEN_MODES } from "../config/menubar.js";
import { nearestName } from "../config/nearest.js";

// What `meter --help` says of each command, in the order it lists them. Its test holds the names to the registered commands.

const PERIODS = "YYYY-MM-DD, YYYY-MM, today, last7, last30 or activity";

export const SUMMARIES: Readonly<Record<string, string>> = {
  setup: "set everything up: asks at most three things, shows every change first",
  doctor: "check that everything works, with the command that mends what does not",
  dashboard: "make the page with your figures; --open shows it in the browser",
  query: "print one period as a table, or as JSON with --json",
  window: "show where the 5-hour limit went: when, and which sessions took it",
  session: "show what one session did: cost, time, waits, sub-agents, failed calls",
  waiting: "show which sessions of Claude Code have waited for long, and what for",
  report: "print one period as Markdown",
  sync: "read new logs, then update the menu bar, folders and boards",
  ingest: "read new logs into the history, nothing else",
  limits: "read and print how much of your plan is used",
  "limits record": "store a plan-limit figure you type",
  "notify test": "show one sample of a notification",
  "notify open": "what a click on a notification runs; not for typing",
  "statusline install": "connect the status line of Claude Code, for the plan limits",
  "statusline uninstall": "take it out again and put yours back",
  statusline: "what the status line runs; not for typing",
  "hooks install": "connect the hooks of Claude Code, for notices about a session",
  "hooks uninstall": "take them out again",
  "config get": "print the settings, or one of them",
  "config set": "change one setting",
  "config boards": "list the boards and what each is sent",
  menubar: "choose what the menu bar shows",
  projects: "list projects, group folders, choose what a target is sent",
  "map init": "make a Corlecti Map board, or adopt one",
  publish: "send the figures to your boards and folders now",
  tables: "with --schema: print the columns of the tables a board gets",
  status: "write the file that the menu bar reads",
  reprice: "count the history again with the prices of this version",
  restore: "put a copy of the history back in its place; asks first",
  install: "install the program, the background job and the menu bar file",
  uninstall: "remove what install made; your history stays",
};

/**
 * What `meter <command> --help` adds for a command whose arguments cannot be guessed: the accepted words and one example.
 */
export const DETAILS: Readonly<Record<string, string>> = {
  query: `--period takes ${PERIODS} (default: this month).
--by takes project (default), model, day, folder or session (each with everything it started from a program).
--titles adds the names of the sessions to --by session --json.
example: meter query --period last7 --by model`,
  ingest: `--rebuild-summary first makes the totals of the history again from its requests and says how many rows did not agree;
with --dry-run it only compares.
example: meter ingest --rebuild-summary --dry-run`,
  window: `without a flag: the running window, or the newest one.
--at takes a time inside another one: 14:30 (its latest passing), "2026-11-12 14:30" or 2026-11-12T13:30:00Z.
--list prints the newest 20 windows.
--titles adds the names of the sessions to --json.
example: meter window --at 14:30`,
  session: `takes the id of a session, its first 8 characters or more, or the word current (inside Claude Code: this session).
--calls lists every call: when, how long, failed or not.
--commands adds the first line of the command to the longest calls, on this terminal only.
--titles adds the names of the sessions to --json.
example: meter session current`,
  waiting: `--after takes the minutes of silence from which on a session is named, 1 to 1440 (default: the number set for
the notice, else 45).
example: meter waiting --after 20`,
  report: `--period takes ${PERIODS} (default: this month).
example: meter report --period 2026-11`,
  menubar: `meter menubar                              print the current choice
meter menubar title <figure> [<window>]    what the menu bar title shows
meter menubar second <figure|none>         a second figure in the title
meter menubar tokens <${TOKEN_MODES.join("|")}>
meter menubar show <detail> on|off
meter menubar window <window> on|off
figures: ${METRICS.join(", ")}
details: ${SHOW_ITEMS.join(", ")}
windows: ${MENU_WINDOWS.join(", ")}
example: meter menubar title tokens last7`,
  projects: `meter projects                                  list the projects
meter projects <target> add|remove <name...>    change what a target is sent
meter projects --roots                          list every folder the history knows
meter projects --group <name> '<path>'...       show several folders as one project
meter projects --ungroup <name> [<target>...]   undo that
A <target> is a name the list prints, such as default. A <path> may end in *.
example: meter projects --group Shop '~/work/shop*'`,
  restore: `without a flag it takes the copy that \`meter doctor\` offers.
--from takes the path of another copy, in the folder backups beside the history.
--yes answers the question beforehand. --dry-run only says what would be moved.
Nothing is deleted: the old files keep a name of their own.
example: meter restore --dry-run`,
  "config get": `<key> is a name that \`meter config get\` lists.
example: meter config get timezone`,
  "config set": `<key> is a name that \`meter config get\` lists.
A switch takes true or false. timezone takes a name such as Europe/Berlin.
planPriceUsd takes a number or null. limits.plan takes a name or null.
service.intervalSeconds and service.publishSeconds take seconds.
limits.notify.speedPoints takes a whole number from 5 to 100: percent of the 5-hour limit in 10 minutes.
example: meter config set timezone Europe/Berlin`,
  "limits record": `<percent> is how much of the window is used, 0 to 100.
--window takes seven_day (the week, default), five_hour or seven_day_<model>.
--resets and --at take a time such as 2026-12-28T09:00:00Z.
example: meter limits record 42 --resets 2026-12-28T09:00:00Z`,
};

/** The command a mistyped one was meant to be: at most two letters off; null when none is near. */
export function nearestCommand(words: string[], names: string[]): string | null {
  // the words after the command are its arguments: compare as many as the name has
  for (const off of [0, 1, 2]) {
    const found = names.find(
      (name) => nearestName(words.slice(0, name.split(" ").length).join(" "), [name], off) !== null,
    );
    if (found !== undefined) return found;
  }
  return null;
}
