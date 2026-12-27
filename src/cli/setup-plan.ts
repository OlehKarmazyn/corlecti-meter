import { join } from "node:path";
import { type Config, ConfigError, type PublishTarget } from "../config/index.js";
import { defaultConfig } from "../config/schema.js";
import { type BoardView, boardViews, limitsOf } from "../config/settings.js";
import { changeConfigFile } from "../config/write.js";
import { WAIT_AFTER_MIN } from "../rollup/waiting.js";
import { blockedFolder } from "../service/guard.js";
import type { HooksPreview } from "../service/hooks.js";
import { DEFAULT_KEEP_DAYS } from "../service/keep-chats.js";
import { LABEL, PLUGIN_FILE } from "../service/plan.js";
import type { StatusLinePreview } from "../service/statusline.js";
import { spoolDir } from "../statusline/spool.js";
import type { Question } from "./ask.js";
import { every, type Facts, short } from "./checks.js";
import { addFolder } from "./folder-target.js";

// What `meter setup` asks and what the answers change on this Mac, decided from the facts; nothing here writes. The list is the
// promise: `setup.ts` applies these changes and no other.

export interface Answers {
  where: "mac" | "folder" | "map";
  /** absolute; with `where` "folder" */
  dir: string | null;
  limits: boolean;
  /** a notification before a limit runs out, and about a session that has waited for long, is done or waits */
  notify: boolean;
  /** null: leave the time as it is */
  keepChats: number | null;
  job: boolean;
  menuBar: boolean;
  /** with `where` "map" */
  board: { name: string; limits: boolean };
}

export type ChangeId =
  "program" | "job" | "menu-bar" | "status-line" | "notify" | "sessions" | "keep-chats" | "folder" | "board";

export interface Change {
  id: ChangeId;
  /** every path that is written, made or removed */
  paths: string[];
  what: string;
  /** false: the program's own folder, without which nothing else works */
  canLeaveOut: boolean;
}

/** Something that was asked for, or would be, and that meter does not do; `paste` is the line to add by hand. */
export interface Note {
  id: ChangeId;
  line: string;
  paste: string | null;
}

export interface SetupPlan {
  changes: Change[];
  notes: Note[];
  /** the folder the menu bar file goes to: the one SwiftBar reads, when that is known */
  pluginDir: string;
  /** what the change `notify` turns on */
  notices: Notices;
  /** what the change `sessions` does */
  sessions: Sessions;
}

/** The notices about a session that is done or waits: their two switches, and the hooks of Claude Code that give them. */
export interface Sessions {
  switches: boolean;
  hooks: boolean;
}

/** The notices before a limit runs out, and the one about a session that has waited for long. */
export interface Notices {
  limits: boolean;
  asleep: boolean;
}

export interface SetupView {
  facts: Facts;
  config: Config;
  configPath: string;
  statusLine: StatusLinePreview;
  /** what the hooks' install would do, and `hooksState` as it is now */
  hooks: HooksPreview & { state: string };
  /** this run is the installed copy itself (the menu's `Run setup…`): it cannot install over itself */
  fromCopy: boolean;
  dryRun: boolean;
}

/** From this many days on `setup` does not ask how long chats are kept. */
const LONG_ENOUGH = 90;

const BY_HAND = "https://github.com/OlehKarmazyn/corlecti-meter/blob/main/docs/public-board.md";

const hasBoard = (config: Config): boolean =>
  config.targets.some((target) => target.kind === "corlecti-map" && target.boardId !== null);

const hasTarget = (config: Config): boolean =>
  hasBoard(config) || config.targets.some((target) => target.kind === "file");

/** The questions worth asking on this Mac: at most three. */
export function questionsOf(view: SetupView): Question[] {
  const { facts, config, statusLine } = view;
  const { keepChats: kept } = facts;
  const questions: Question[] = [
    {
      flag: "where",
      title: "Where should the figures go?",
      text: null,
      options: [
        hasTarget(config)
          ? {
              value: "mac",
              label: "As it is now",
              hint: "What is set up already goes on. Nothing is added.",
            }
          : { value: "mac", label: "Only this Mac", hint: "No account, no key, nothing sent." },
        {
          value: "folder",
          label: "Also a folder",
          hint: "The same figures as .csv and .jsonl, for your own scripts.",
        },
        {
          value: "map",
          label: "Also a Corlecti Map board",
          hint: "Corlecti Map is a separate web app: agents and teammates read the figures there. Needs a free account.",
        },
      ],
      suggested: "mac",
    },
  ];
  if (statusLine.changes) {
    questions.push({
      flag: "limits",
      title: "Show how much of your plan is used?",
      text: null,
      options: [
        {
          value: "yes",
          label: "Yes, through the status line of Claude Code",
          hint: `${statusLine.wraps ? "Changes one line in its settings, with a backup: Meter runs the status line you have inside its own." : "Adds one line to its settings, with a backup."} Nothing is sent, no tokens are used.`,
        },
        { value: "no", label: "Not now", hint: "Cost and history work without it." },
      ],
      suggested: "yes",
    });
  }
  if (kept.refusal === null && !kept.managed && kept.days !== null && kept.days < LONG_ENOUGH) {
    questions.push({
      flag: "keep-chats",
      title: "How long should Claude Code keep your chats?",
      text: "Meter keeps the figures either way. This is about reopening old chats. They lie on disk as plain\ntext, so a longer time also keeps any secret that was printed in one.",
      options: [
        {
          value: "leave",
          label: `Leave it at ${kept.days} days`,
          hint: "Enough if you rarely open old chats.",
        },
        { value: "90", label: "90 days", hint: "Worth it if you do: a quarter of work stays searchable." },
        {
          value: "365",
          label: "A year",
          hint: "For people who go back to old work often. Another number of days works too.",
        },
      ],
      suggested: "leave",
    });
  }
  return questions;
}

function keepChats(view: SetupView, days: number | null): { change?: Change; note?: Note } {
  const { keepChats: kept, home } = view.facts;
  const path = short(kept.path, home);
  const note = (line: string, paste: string | null = null) => ({
    note: { id: "keep-chats" as const, line, paste },
  });
  if (kept.managed) {
    return days === null ? {} : note("How long chats are kept is set by your organization, so it stays.");
  }
  if (days !== null && kept.days !== null && days <= kept.days) {
    return note(`Chats are kept for ${kept.days} days already. Meter never shortens that.`);
  }
  if (kept.refusal !== null) {
    // said without being asked for only when a longer time could matter
    if (days === null && (kept.days === null || kept.days >= LONG_ENOUGH)) return {};
    return note(
      `${kept.refusal}. To keep chats longer than ${kept.days ?? DEFAULT_KEEP_DAYS} days, add this to ${path} yourself:`,
      `"cleanupPeriodDays": ${days ?? LONG_ENOUGH}`,
    );
  }
  if (days === null) return {};
  const now = kept.days === null ? "not usable now" : `${kept.days}${kept.set ? "" : " (the default)"}`;
  return {
    change: {
      id: "keep-chats",
      paths: [kept.path],
      what: `how long Claude Code keeps chats, cleanupPeriodDays: ${now} → ${days}`,
      canLeaveOut: true,
    },
  };
}

function statusLine(view: SetupView, wanted: boolean): { change?: Change; note?: Note } {
  const { statusLine: line, config, configPath, facts } = view;
  if (!wanted) return {};
  if (line.refused !== null) {
    // the guarded line pasted by hand is there already
    if (facts.statusLine === "installed") return {};
    return {
      note: {
        id: "status-line",
        line: `${line.refused.why}. For the plan limits, add this to ${short(line.path, facts.home)} yourself:`,
        paste: line.refused.snippet,
      },
    };
  }
  if (!line.changes) return {};
  return {
    change: {
      id: "status-line",
      paths: line.wraps ? [line.path, configPath] : [line.path],
      what: `the status line, for the plan limits${line.wraps ? "; yours goes on inside it and is remembered for the undo" : ""}${config.limits.enabled ? "" : " (they are switched off: meter config set limits.enabled true)"}`,
      canLeaveOut: true,
    },
  };
}

/**
 * The notices: before a limit runs out, and about a session that has waited for long. Those of the limits are not offered where
 * they could never come (the limits are off, or nothing brings a reading), and the other not while Claude Code's logs are not
 * read. A limit notice that is on already means that the person chose, so nothing is changed.
 */
function notices(view: SetupView, answers: Answers): { change?: Change; note?: Note; on?: Notices } {
  const { config, configPath, facts } = view;
  const { enabled, notify, oauthUsage } = config.limits;
  const readings = answers.limits || facts.statusLine === "installed" || oauthUsage;
  if (!answers.notify || (notify.fiveHour && notify.week)) return {};
  const limits = enabled && readings;
  if (notify.fiveHour || notify.week || notify.speed) {
    if (!limits) return {};
    const on = notify.week ? "weekly" : "5-hour";
    const line =
      notify.fiveHour || notify.week
        ? `The notification before the ${on} limit runs out is on, the other one is off. Both stay so.`
        : "The notification for a 5-hour limit that burns fast is on, the other two are off. All stay so.";
    return { note: { id: "notify", line, paste: null } };
  }
  const asleep = config.sources.claudeCode.enabled && config.notify.asleepMinutes === null;
  if (!limits && !asleep) return {};
  const waited = `when an agent has waited for ${WAIT_AFTER_MIN} min`;
  const what = limits
    ? `Tell me before a limit runs out: a macOS notification before the 5-hour and before the weekly limit ends, and when the 5-hour limit burns fast${asleep ? `. And one ${waited}, with the name of its project` : ""}`
    : `Tell me ${waited}: a macOS notification with the name of the project`;
  return {
    change: { id: "notify", paths: [configPath], what, canLeaveOut: true },
    on: { limits, asleep },
  };
}

/**
 * The notices about a session that is done or waits: the two switches, and the hooks of Claude Code without which neither
 * comes. A switch that is on already means that the person chose, so the two stay; a missing hook is added all the same.
 */
function sessions(view: SetupView, answers: Answers): { change?: Change; note?: Note; does?: Sessions } {
  const { config, configPath, facts, hooks } = view;
  const { sessionDone, sessionAsks } = config.notify;
  if (!answers.notify || !config.sources.claudeCode.enabled) return {};
  const note = (line: string, paste: string | null = null): Note => ({ id: "sessions", line, paste });
  if (hooks.state === "switched off") {
    return {
      note: note(
        `The hooks of Claude Code are switched off (disableAllHooks in ${short(hooks.path, facts.home)}), so no notification says that a session is done or waits.`,
      ),
    };
  }
  // nothing to write means that they are there as install would write them
  const there =
    hooks.state === "installed" || hooks.state === "by hand" || (!hooks.changes && hooks.refused === null);
  const does = { switches: !sessionDone && !sessionAsks, hooks: !there && hooks.changes };
  const said =
    !there && hooks.refused !== null
      ? note(
          `${hooks.refused.why}. For the notification when a session is done or waits, add this to ${short(hooks.path, facts.home)} yourself:`,
          hooks.refused.snippet,
        )
      : there && sessionDone !== sessionAsks
        ? note(
            `The notification when a session is done is ${sessionDone ? "on" : "off"}, the one when it waits is ${sessionAsks ? "on" : "off"}. Both stay so.`,
          )
        : undefined;
  if (!does.switches && !does.hooks) return { note: said };
  return {
    change: {
      id: "sessions",
      paths: [...(does.hooks ? [hooks.path] : []), ...(does.switches ? [configPath] : [])],
      what: `Tell me when a session is done or waits for me: a notification, through ${does.hooks ? `a hook in ${short(hooks.path, facts.home)}` : there ? "the hook that is there" : "the hook you add by hand (below)"}`,
      canLeaveOut: true,
    },
    note: said,
    does,
  };
}

function menuBar(view: SetupView): { change?: Change; note?: Note; pluginDir: string } {
  const { facts, configPath } = view;
  const { swiftbar, home } = facts;
  if (swiftbar.blocked && typeof swiftbar.folder === "string") {
    return {
      pluginDir: swiftbar.ours,
      note: {
        id: "menu-bar",
        line: `SwiftBar reads ${short(swiftbar.folder, home)}, where Meter puts no file (macOS keeps background jobs out of ${blockedFolder(swiftbar.folder, home)}). Choose another folder in SwiftBar, then run meter setup again.`,
        paste: null,
      },
    };
  }
  const moves = typeof swiftbar.folder === "string" && !swiftbar.same;
  const pluginDir = moves ? (swiftbar.folder as string) : swiftbar.ours;
  const paths = [join(pluginDir, PLUGIN_FILE)];
  if (moves) paths.push(configPath);
  if (moves && swiftbar.file) paths.push(join(swiftbar.ours, PLUGIN_FILE));
  const what = !swiftbar.installed
    ? "the menu bar file. It shows once the free app SwiftBar is installed"
    : moves
      ? "the menu bar file, in the folder SwiftBar reads; the config remembers the folder"
      : view.dryRun
        ? "the menu bar file (if SwiftBar reads another folder, it goes there and the config remembers it)"
        : "the menu bar file, shown by SwiftBar";
  return { pluginDir, change: { id: "menu-bar", paths, what, canLeaveOut: true } };
}

/**
 * Whether plan limits go to the new board. The switch is one for every target, but there is no other to change: a config that
 * can take a board here names none yet.
 */
function limitsText(config: Config, main: PublishTarget, yes: boolean): string {
  if (!yes) return "Plan limits stay on this Mac (limits.publish: false)";
  const limits = { ...config.limits, publish: true };
  const [board] = boardViews({ ...config, limits, targets: [{ ...main, boardId: "new" }] });
  const { sent, why } = limitsOf(board as BoardView);
  return sent
    ? "Plan limits are sent there too (limits.publish: true)"
    : `Plan limits are not sent: ${why?.replace(/\.$/, "")}`;
}

function destination(view: SetupView, answers: Answers): { change?: Change; note?: Note } {
  const { config, configPath, facts } = view;
  if (answers.where === "folder") {
    const dir = answers.dir as string;
    let added = true;
    try {
      changeConfigFile(configPath, (file) => {
        added = addFolder(file, dir, facts.home);
        return false;
      });
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      return { note: { id: "folder", line: error.message, paste: null } };
    }
    if (!added) {
      return {
        note: {
          id: "folder",
          line: `The figures go to ${short(dir, facts.home)} already.`,
          paste: null,
        },
      };
    }
    return {
      change: {
        id: "folder",
        paths: [dir, configPath],
        what: "a copy of the daily figures, .csv and .jsonl; the config remembers the folder",
        canLeaveOut: true,
      },
    };
  }
  if (answers.where === "map") {
    const main = config.targets.find((target) => target.name === "default");
    if (hasBoard(config)) {
      const boards = facts.targets.filter(({ kind, boardId }) => kind !== "file" && boardId !== null);
      const sent = boards.some(({ name }) => facts.limits.sentTo.includes(name));
      const limits = sent
        ? "plan limits go there too (meter config set limits.publish false stops that)"
        : "plan limits stay on this Mac";
      return {
        note: {
          id: "board",
          line: `The figures go to a Corlecti Map board already; ${limits}.`,
          paste: null,
        },
      };
    }
    if (main === undefined || main.kind === "file") {
      return {
        note: {
          id: "board",
          line: `A board beside the folder in config.json is added by hand: ${BY_HAND}`,
          paste: null,
        },
      };
    }
    return {
      change: {
        id: "board",
        paths: [configPath],
        what: `one board on Corlecti Map, "${answers.board.name}": the daily figures are sent there. ${limitsText(config, main, answers.board.limits)}. Needs a key from your own terminal`,
        canLeaveOut: true,
      },
    };
  }
  return {};
}

/** Where the program, the store and what lies beside it go: the one support folder, and each place a config moved elsewhere. */
function programPaths(config: Config, home: string): string[] {
  const support = defaultConfig(home, config.timezone).lockDir;
  const places = [config.appDir, config.dbPath, spoolDir(config.dbPath), config.statusPath, config.lockDir];
  const inside = (path: string): boolean => path === support || path.startsWith(`${support}/`);
  return [...new Set(places.map((path) => (inside(path) ? support : path)))];
}

/** Everything the answers change, in the order it is shown, and what is not done with the reason. */
export function planSetup(view: SetupView, answers: Answers): SetupPlan {
  const { facts, config } = view;
  const changes: Change[] = [];
  const notes: Note[] = [];
  const add = (part: { change?: Change; note?: Note }): void => {
    if (part.change !== undefined) changes.push(part.change);
    if (part.note !== undefined) notes.push(part.note);
  };
  let pluginDir = facts.swiftbar.ours;
  if (view.fromCopy) {
    add({
      note: {
        id: "program",
        line: "This is the installed copy, so the program, the background job and the menu bar file stay as they are.",
        paste: null,
      },
    });
  } else {
    add({
      change: {
        id: "program",
        paths: programPaths(config, facts.home),
        what: "the program, your history with up to three copies of it beside it (each takes as much room as the history), and Corlecti Meter.app, which shows the notifications",
        canLeaveOut: false,
      },
    });
    if (answers.job) {
      const library = join(facts.home, "Library");
      add({
        change: {
          id: "job",
          paths: [join(library, "LaunchAgents", `${LABEL}.plist`), join(library, "Logs", "corlecti-meter")],
          what: `the background job and its log. It wakes every 5 minutes for the plan limits and the sessions that wait, and reads new logs ${every(facts.intervalSeconds)}, so nothing is lost when chats are deleted`,
          canLeaveOut: true,
        },
      });
    }
    if (answers.menuBar) {
      const bar = menuBar(view);
      pluginDir = bar.pluginDir;
      add(bar);
    }
  }
  add(statusLine(view, answers.limits));
  const told = notices(view, answers);
  add(told);
  const session = sessions(view, answers);
  add(session);
  add(keepChats(view, answers.keepChats));
  add(destination(view, answers));
  return {
    changes,
    notes,
    pluginDir,
    notices: told.on ?? { limits: false, asleep: false },
    sessions: session.does ?? { switches: false, hooks: false },
  };
}

/** The numbered list, `left` marked as left out. */
export function changeText(changes: readonly Change[], left: ReadonlySet<ChangeId>, home: string): string {
  return changes
    .map((change, i) => {
      const paths = change.paths.map((path) => short(path, home));
      const [first, ...rest] = paths;
      const out = left.has(change.id) ? "(left out) " : "";
      return [`  ${i + 1}  ${out}${first}`, ...rest, change.what].join("\n     ").concat("\n");
    })
    .join("");
}

export function noteText(notes: readonly Note[]): string {
  return notes
    .map(
      (note) =>
        `  · ${note.line}\n${note.paste === null ? "" : `    ${note.paste.replaceAll("\n", "\n    ")}\n`}`,
    )
    .join("");
}
