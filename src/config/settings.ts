import { type Config, isTargetName } from "./schema.js";

// The settings list: every value `meter config get` prints, the menu's `Settings ›` and the local page's Settings
// panel show, in config order. Each carries the exact line that changes it. Keys are dotted paths, targets by name
// (`publish.<name>.enabled`). The ones marked settable are written by `meter config set`; the others name their own path.

/**
 * One setting: its dotted key, its resolved value (defaults filled in) and the line that changes it; `label` and `group` are
 * the words the local page's panel shows it by (a stranger reads the label, the key stays beside it).
 */
export interface Setting {
  key: string;
  value: unknown;
  change: string;
  label: string;
  group: string;
  /** one plain sentence: what the setting does */
  help: string;
}

/** How `config set` types the word it is given. */
export type ValueKind = "boolean" | "nullable-string" | "nullable-number" | "number" | "string";

const TABLE_SLOTS = ["prompts", "hours", "limits", "limitsNow", "limitCurve"] as const;

const TOP_SETTABLE: Record<string, ValueKind> = {
  "limits.enabled": "boolean",
  "limits.notify.fiveHour": "boolean",
  "limits.notify.week": "boolean",
  "limits.notify.speed": "boolean",
  "limits.notify.speedPoints": "number",
  "limits.notify.back": "boolean",
  "limits.publish": "boolean",
  "limits.oauthUsage": "boolean",
  "limits.plan": "nullable-string",
  "notify.asleepMinutes": "nullable-number",
  "notify.sessionDone": "boolean",
  "notify.sessionAsks": "boolean",
  "notify.cacheExpires": "boolean",
  "service.intervalSeconds": "number",
  "service.publishSeconds": "number",
  planPriceUsd: "nullable-number",
  timezone: "string",
  hostLabel: "string",
};

/** The panel's label of each top-level setting. */
const TOP_LABELS: Record<string, string> = {
  "limits.enabled": "Read plan limits",
  "limits.notify.fiveHour": "Notify before the 5-hour limit ends",
  "limits.notify.week": "Notify before the weekly limit ends",
  "limits.notify.speed": "Notify when the 5-hour limit burns fast",
  "limits.notify.speedPoints": "Fast means, % in 10 minutes",
  "limits.notify.back": "Notify when a used-up limit is back",
  "limits.publish": "Send plan limits to boards",
  "limits.oauthUsage": "Experimental: usage by product",
  "limits.plan": "Plan name",
  "notify.asleepMinutes": "Notify when an agent has waited, minutes",
  "notify.sessionDone": "Notify when a session is done",
  "notify.sessionAsks": "Notify when a session waits for you",
  "notify.cacheExpires": "Notify when the cache of a session expires",
  "service.intervalSeconds": "Read new logs",
  "service.publishSeconds": "Send to boards",
  planPriceUsd: "Plan price, $/month",
  timezone: "Time zone",
  hostLabel: "Computer name on boards",
};

/** The plain sentence of each top-level setting. */
const TOP_HELP: Record<string, string> = {
  "limits.enabled":
    "Reads your plan's 5-hour and weekly usage from Claude Code's status line. Stays on this Mac.",
  "limits.notify.fiveHour":
    "One macOS notification when 80% of the 5-hour limit is used. A click opens this page when Meter's own app or SwiftBar shows it. Stays on this Mac.",
  "limits.notify.week":
    "One macOS notification when the weekly limit may run out before its reset, and one at 90%. Stays on this Mac.",
  "limits.notify.speed":
    "One macOS notification when the 5-hour limit is used so fast that it would end before its reset. Stays on this Mac.",
  "limits.notify.speedPoints": "How much of the 5-hour limit in 10 minutes counts as fast, from 5 to 100.",
  "limits.notify.back":
    "One macOS notification when the 5-hour or the weekly limit, used up to 95% or more, has reset. Stays on this Mac.",
  "limits.publish": "Sends the plan-limit tables to boards that get all projects.",
  "limits.oauthUsage":
    "Asks Anthropic's usage endpoint, with Claude Code's sign-in, how the weekly limit splits by product. Off by default. To turn it on, run the command: it shows the terms first and is then run with --yes.",
  "limits.plan": "Your plan's name; not set means it is taken from Claude Code.",
  "notify.asleepMinutes":
    "One macOS notification when a session of Claude Code has waited this many minutes for something that has not ended, from 5 to 1440; not set means none. It names the project. Stays on this Mac.",
  "notify.sessionDone":
    "One macOS notification when a session of Claude Code is done or has stopped, and you are not at it. It names the project. Needs `meter hooks install`. Stays on this Mac.",
  "notify.sessionAsks":
    "One macOS notification when a session of Claude Code waits for your permission or answer, and you are not at it. It names the project. Needs `meter hooks install`. Stays on this Mac.",
  "notify.cacheExpires":
    "One macOS notification about ten minutes before the one-hour cache of an idle session expires. Stays on this Mac.",
  "service.intervalSeconds":
    "How often the background job reads new logs and makes this page anew. Plan limits are read more often.",
  "service.publishSeconds":
    "How often the background job sends to your boards and folders. Sync now sends at once.",
  planPriceUsd: "With it the menu shows how many times the API-equivalent cost exceeds what you pay.",
  timezone: "Decides where each day starts and ends.",
  hostLabel: "The name written on every row that leaves this Mac.",
};

/** The panel's label of each table switch: the table's own title. */
const TABLE_LABELS: Record<(typeof TABLE_SLOTS)[number], string> = {
  prompts: "Prompts by day",
  hours: "Requests by hour",
  limits: "Plan limits by week",
  limitsNow: "Plan limits now",
  limitCurve: "Plan limit by hour of week",
};

const WHAT = {
  usage: "Cost, tokens and requests per day, project and model: the core of the board.",
  prompts: "How many prompts you typed each day, by project and by model.",
  byHour: "Requests per clock hour of each day. Shows when you work.",
  hours: 'Requests per clock hour of each day, as the table "Requests by hour". Shows when you work.',
  limits: "The highest share of your weekly plan limit, week by week.",
  limitsNow: "The current 5-hour and weekly limit readings.",
  limitCurve: "The weekly limit hour by hour, for the 8 newest weeks.",
} as const;

const TARGET_SETTABLE: Record<string, ValueKind> = {
  enabled: "boolean",
  byHour: "boolean",
  ...Object.fromEntries(TABLE_SLOTS.map((slot) => [`tables.${slot}`, "boolean"])),
};

/** The line that changes a settable key: a boolean's flips it (`oauthUsage` on then says what it means and asks for `--yes`), else `<value>` stands for it. */
function setLine(key: string, kind: ValueKind, value: unknown): string {
  if (kind !== "boolean") return `meter config set ${key} <value>`;
  const next = value !== true;
  return `meter config set ${key} ${next}`;
}

function mapInitLine(target: string): string {
  return `meter map init --board-name <name>${target === "default" ? "" : ` --target ${target}`} --write`;
}

/** The settings of `config`, in config order: per target, then the limits module, the plan price, the zone, the host label. */
export function settingsOf(config: Config): Setting[] {
  const out: Setting[] = [];
  for (const target of config.targets) {
    const group = `Publishing · ${target.name}`;
    const at = (name: string): string => `publish.${target.name}.${name}`;
    const settable = (name: string, label: string, value: unknown, help: string): void => {
      out.push({ key: at(name), value, change: setLine(at(name), "boolean", value), label, group, help });
    };
    const file = target.kind === "file";
    settable(
      "enabled",
      file ? "Write to this folder" : "Publish to this board",
      target.enabled,
      file
        ? "Sends this Mac's usage to this folder on every sync."
        : "Sends this Mac's usage to this board on every sync.",
    );
    settable("byHour", "Hours of the day in each day", target.byHour, WHAT.byHour);
    for (const slot of TABLE_SLOTS) {
      settable(`tables.${slot}`, TABLE_LABELS[slot], target.tables[slot], WHAT[slot]);
    }
    out.push({
      key: at("kind"),
      value: target.kind,
      change: "edit config.json",
      label: "Kind",
      group,
      help: file
        ? "This target writes tables to a folder."
        : "This target publishes to a Corlecti Map board.",
    });
    if (file) {
      out.push({
        key: at("dir"),
        value: target.dir,
        change: "edit config.json",
        label: "Folder",
        group,
        help: "The folder the tables are written to.",
      });
    } else {
      out.push({
        key: at("boardId"),
        value: target.boardId,
        change: mapInitLine(target.name),
        label: "Board",
        group,
        help: "The Corlecti Map board this target publishes to.",
      });
    }
    out.push({
      key: at("projects"),
      value: target.projects,
      change: `meter projects ${target.name} add|remove <project>`,
      label: "Projects published",
      group,
      help: 'Which projects this target publishes under their own name; "all" publishes every project.',
    });
  }
  const top: [string, unknown][] = [
    ["limits.enabled", config.limits.enabled],
    ["limits.notify.fiveHour", config.limits.notify.fiveHour],
    ["limits.notify.week", config.limits.notify.week],
    ["limits.notify.speed", config.limits.notify.speed],
    ["limits.notify.speedPoints", config.limits.notify.speedPoints],
    ["limits.notify.back", config.limits.notify.back],
    ["limits.publish", config.limits.publish],
    ["limits.oauthUsage", config.limits.oauthUsage],
    ["limits.plan", config.limits.plan],
    ["notify.asleepMinutes", config.notify.asleepMinutes],
    ["notify.sessionDone", config.notify.sessionDone],
    ["notify.sessionAsks", config.notify.sessionAsks],
    ["notify.cacheExpires", config.notify.cacheExpires],
    ["service.intervalSeconds", config.service.intervalSeconds],
    ["service.publishSeconds", config.service.publishSeconds],
    ["planPriceUsd", config.planPriceUsd],
    ["timezone", config.timezone],
    ["hostLabel", config.hostLabel],
  ];
  for (const [key, value] of top) {
    out.push({
      key,
      value,
      change: setLine(key, TOP_SETTABLE[key] as ValueKind, value),
      label: TOP_LABELS[key] as string,
      group: key.startsWith("limits.") ? "Plan limits" : "General",
      help: TOP_HELP[key] as string,
    });
  }
  return out;
}

/** One thing a board may receive, as the person sees it: its switch, what it is and whether it really goes there. */
export interface BoardItem {
  /** the settable key that switches it (`publish.<n>.tables.prompts`), or null when it cannot be switched */
  key: string | null;
  label: string;
  /** one sentence: what it is and what it reveals */
  what: string;
  /** the config value of `key`; null when key is null */
  on: boolean | null;
  /** the effective result: this board receives it (when there is data) */
  sent: boolean;
  /** when not sent: the one reason, in plain words; null when sent */
  why: string | null;
}

/** One publish target and what it receives. */
export interface BoardView {
  name: string;
  kind: "corlecti-map" | "file";
  /** `false` only for a Map target that names no board (nothing is published); absent otherwise */
  board?: false;
  enabled: boolean;
  /** "all" or the names published under their own name */
  projects: "all" | string[];
  /** the host text written on every row of this target */
  host: string;
  items: BoardItem[];
}

const OTHER = ' Projects outside the list are counted as "other".';

/**
 * What each target receives: the switch of every optional table and whether the publish really sends it. The `sent` rules
 * mirror `collectTables` (`src/tables/table-collect.ts`): an hour table needs an all-projects target, `byHour` and
 * `tables.hours`; the limit tables need `limits.enabled`, `limits.publish` and an all-projects target.
 */
export function boardViews(config: Config): BoardView[] {
  return config.targets.map((target): BoardView => {
    const list = target.projects !== "all";
    const file = target.kind === "file";
    const at = (name: string): string => `publish.${target.name}.${name}`;
    const none = !file && target.boardId === null;
    const off = none ? "No board is configured." : target.enabled ? null : "Publishing to this board is off.";
    const item = (
      key: string | null,
      label: string,
      what: string,
      on: boolean | null,
      reasons: [boolean, string][],
    ): BoardItem => {
      const hit = off !== null ? off : (reasons.find(([bad]) => bad)?.[1] ?? null);
      return { key, label, what, on, sent: hit === null, why: hit };
    };
    const listOnly: [boolean, string] = [list, "Only a board with all projects gets it."];
    const switchedOff = (on: boolean): [boolean, string] => [!on, "Switched off."];
    const limit = (slot: "limits" | "limitsNow" | "limitCurve", label: string): BoardItem => {
      const on = target.tables[slot];
      return item(at(`tables.${slot}`), label, WHAT[slot], on, [
        [!config.limits.enabled, "Plan limits are not read (limits.enabled is off)."],
        [!config.limits.publish, 'Plan limits stay on this Mac: turn on "Send plan limits to boards".'],
        listOnly,
        switchedOff(on),
      ]);
    };
    return {
      name: target.name,
      kind: file ? "file" : "corlecti-map",
      ...(none ? { board: false as const } : {}),
      enabled: target.enabled,
      projects: target.projects,
      host: target.hostLabel ?? config.hostLabel,
      items: [
        item(null, "Cost and tokens by day", WHAT.usage + (list ? OTHER : ""), null, []),
        item(
          at("tables.prompts"),
          "Prompts by day",
          WHAT.prompts + (list ? OTHER : ""),
          target.tables.prompts,
          [switchedOff(target.tables.prompts)],
        ),
        // the hours leave only as the table `Requests by hour`, which needs both `byHour` and `tables.hours`: one item, switched
        // by the table's key; `byHour` off is named as the reason (it stays in the terminal table)
        item(at("tables.hours"), "Requests by hour of day", WHAT.hours, target.tables.hours, [
          listOnly,
          [!target.byHour, "Hours are off for this board (byHour is false)."],
          switchedOff(target.tables.hours),
        ]),
        limit("limits", "Plan limits by week"),
        limit("limitsNow", "Plan limits now"),
        limit("limitCurve", "Plan limit by hour of week"),
      ],
    };
  });
}

/** Whether a target receives plan limits; when not, the reason. */
export function limitsOf(view: BoardView): { sent: boolean; why: string | null } {
  const items = view.items.filter((item) => item.key?.includes(".tables.limit"));
  return { sent: items.some((item) => item.sent), why: items[0]?.why ?? null };
}

/** A key `config set` writes, how its word is typed and where it lives in the file. */
export interface SettableKey {
  kind: ValueKind;
  /** null: a top-level or `limits` key; else the name of the target it belongs to */
  target: string | null;
  /** the path inside the target object (or from the top of the file), split at the dots */
  path: string[];
}

/**
 * The settable key `key` names, or a sentence that says why `config set` refuses it and what changes it instead. Target
 * names are not checked against the file here (the writer does, under the lock).
 */
export function settableKey(key: string): SettableKey | { refuse: string } {
  // own keys only: `__proto__`, `constructor` and the like are no setting (an object literal inherits them)
  const top = Object.hasOwn(TOP_SETTABLE, key) ? TOP_SETTABLE[key] : undefined;
  if (top !== undefined) return { kind: top, target: null, path: key.split(".") };
  const words = key.split(".");
  if (words[0] === "publish" && words.length >= 3) {
    const name = words[1] as string;
    const rest = words.slice(2).join(".");
    const kind =
      isTargetName(name) && Object.hasOwn(TARGET_SETTABLE, rest) ? TARGET_SETTABLE[rest] : undefined;
    if (kind !== undefined) return { kind, target: name, path: words.slice(2) };
    if (rest === "projects")
      return { refuse: `${key} is changed by: meter projects ${name} add|remove <project>` };
    if (rest === "boardId") return { refuse: `${key} is changed by: ${mapInitLine(name)}` };
    return { refuse: `${key} is not a setting of config set; edit config.json` };
  }
  if (words[0] === "menuBar") return { refuse: `${key} is changed by: meter menubar` };
  if (words[0] === "groups") {
    return { refuse: `${key} is changed by: meter projects --group <name> <prefix...> | --ungroup <name>` };
  }
  if (words[0] === "limits" && words[1] === "statusLine") {
    return { refuse: `${key} is written only by: meter statusline install|uninstall` };
  }
  return { refuse: `${key} is not a setting of config set (meter config get lists them); edit config.json` };
}

const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

/** The word typed by the key: `true|false`, `null` where nullable, a number where a number goes, else the word itself. */
export function typedValue(kind: ValueKind, word: string): unknown {
  if (kind === "boolean") return word === "true" ? true : word === "false" ? false : word;
  if (word === "null" && kind !== "string" && kind !== "number") return null;
  // plain decimal only: `1e3`, `0x10`, ` 5`, `Infinity` stay words, which the schema refuses
  if ((kind === "nullable-number" || kind === "number") && PLAIN_DECIMAL.test(word)) return Number(word);
  return word;
}
