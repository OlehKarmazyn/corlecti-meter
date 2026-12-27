// The single place that names every config key (camelCase). A new key also gets a row in docs/configuration.md; open an issue first.

import { hostname } from "node:os";
import { resolve } from "node:path";
import { defaultMenuBar, MENU_WINDOWS, METRICS, type MenuBar, SHOW_ITEMS, TOKEN_MODES } from "./menubar.js";
import { nearestName } from "./nearest.js";

/** Which optional Map data tables a target publishes (`usage` and `activity` are the board and have no switch). */
export interface TableSwitches {
  prompts: boolean;
  hours: boolean;
  limits: boolean;
  limitsNow: boolean;
  limitCurve: boolean;
}

const TABLE_SWITCH_KEYS: readonly (keyof TableSwitches)[] = [
  "prompts",
  "hours",
  "limits",
  "limitsNow",
  "limitCurve",
];

export const allTablesOn = (): TableSwitches => ({
  prompts: true,
  hours: true,
  limits: true,
  limitsNow: true,
  limitCurve: true,
});

/** One place the meter publishes to: its own board, key account, project allowlist and privacy options. */
export interface PublishTarget {
  /** `[a-z0-9][a-z0-9-]*`, unique; also the Keychain account (`default` reads the item of the user name) */
  name: string;
  boardId: string | null;
  url: string;
  projects: "all" | string[];
  /** null: the global `hostLabel` */
  hostLabel: string | null;
  /** false: the records carry no `days[].by_hour` */
  byHour: boolean;
  /** the optional data tables this target publishes; an off slot is neither created, read nor written (rows on the board stay) */
  tables: TableSwitches;
  /** the sink this target goes to: absent in the file = `corlecti-map` */
  kind: TargetKind;
  /** `file` only: the absolute folder the tables are written to; null on a Map target */
  dir: string | null;
  /** false: `publish`, `sync` and `reprice --publish` skip the target with one line */
  enabled: boolean;
}

/** The kinds of publish target; open an issue before adding one. */
export const TARGET_KINDS = ["corlecti-map", "file"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

/** The targets that hold a Map key (a `file` target has none): what the key rule and the install plan count. */
export function mapTargets(config: Pick<Config, "targets">): PublishTarget[] {
  return config.targets.filter((target) => target.kind === "corlecti-map");
}

/**
 * A second machine whose Claude Code logs the meter pulls over ssh (rsync) and counts as its own host (`remote:<label>`).
 * Opt-in: no entry, no pull.
 */
export interface Remote {
  /** the host label its rows carry; also the folder `<support>/remotes/<label>/` */
  label: string;
  /** a plain ssh host or alias (`[A-Za-z0-9._@-]+`), never a shell string */
  ssh: string;
  /** the remote Claude Code folder, as the remote shell reads it (`~/.claude` by default) */
  claudeDir: string;
  /** remote path prefix -> local path prefix, applied longest first before project resolution */
  pathMap: [string, string][];
  /** false: kept in the file, neither pulled nor ingested */
  enabled: boolean;
}

export interface Config {
  dbPath: string;
  statusPath: string;
  appDir: string;
  lockDir: string;
  claudeDir: string;
  timezone: string;
  /** where `timezone` came from: the config file, the store's pinned zone or the system */
  timezoneSource: "config" | "store" | "system";
  /** the `host` of contract objects: the computer name */
  hostLabel: string;
  /** project root -> display name */
  aliases: Record<string, string>;
  /** display name -> path prefixes: every root under one of them shows as that name (folder prefix, or a string prefix ending in `*`) */
  groups: Record<string, string[]>;
  sources: { claudeCode: { enabled: boolean } };
  /** the publish targets, in config order; never empty (no `publish` key is one `default` target without a board) */
  targets: PublishTarget[];
  /** `intervalSeconds`: between two reads of the logs; `publishSeconds`: between two publishes of the scheduled job */
  service: { intervalSeconds: number; publishSeconds: number; swiftbarPluginDir: string };
  planPriceUsd: number | null;
  /** what the menu bar shows; always fully resolved, defaults filled in */
  menuBar: MenuBar;
  /** other machines whose logs are pulled and counted under their own host label; empty by default */
  remotes: Remote[];
  /** the subscription's limit use (5-hour, 7-day): read locally by default, the endpoint and publishing each an opt-in */
  limits: Limits;
  /**
   * notices about a session of Claude Code, all off by default. `asleepMinutes`: it has waited that long (null: none);
   * `sessionDone` and `sessionAsks`: its turn ended, it waits for the person (said by the hooks, `meter hooks install`);
   * `cacheExpires`: its one-hour cache is about to expire
   */
  notify: { asleepMinutes: number | null; sessionDone: boolean; sessionAsks: boolean; cacheExpires: boolean };
  /** what `readLeniently` left out, one sentence each; absent when it knew everything. While it is there nothing is published */
  unknownSettings?: string[];
  /** file key `limits.statusLine.previous`: the `statusLine` of Claude Code's settings that `meter statusline install` wrapped, verbatim; null: none */
  statusLinePrevious: StatusLinePrevious | null;
}

/** A status line of Claude Code's settings: `type` "command" and its `command`; every other key (`padding`, ...) kept as it was. */
export interface StatusLinePrevious {
  type: "command";
  command: string;
  [key: string]: unknown;
}

/** The plan limits module (plan limits source, opt-in endpoint, publishing). */
export interface Limits {
  /** read limits at all, locally (the status-line spool, manual readings, the plan in `~/.claude.json`); default on */
  enabled: boolean;
  /** also ask Anthropic's undocumented usage endpoint with Claude Code's token (the only source of the split); default off */
  oauthUsage: boolean;
  /** limit data may reach a publish target; default off */
  publish: boolean;
  /** a typed plan name that overrides the one Claude Code's profile names; null: the profile's */
  plan: string | null;
  /**
   * macOS notifications before a limit runs out, default off: one switch per limit, `speed` for a 5-hour limit that
   * burns fast, `speedPoints` of it in 10 minutes or more, and `back` for a used-up limit that has reset
   */
  notify: { fiveHour: boolean; week: boolean; speed: boolean; speedPoints: number; back: boolean };
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * A key, or a word of a closed list, that this program does not know: a typing error, or a setting of a newer Meter. `at` is
 * what `readLeniently` leaves out to go on without it.
 */
export class UnknownSettingError extends ConfigError {
  constructor(
    message: string,
    readonly at: readonly (string | number)[],
  ) {
    super(message);
  }
}

/** The steps to a place of the file: `publish[0].kind` is `publish`, 0, `kind`. */
function stepsOf(path: string): (string | number)[] {
  return [...path.matchAll(/\[(\d+)\]|[^.[\]]+/g)].map((step) =>
    step[1] === undefined ? step[0] : Number(step[1]),
  );
}

const DEFAULT_URL = "https://map.corlecti.com/api/mcp";

/** A target name is also its Keychain account and a shell word the owner pastes, so it is plain: `[a-z0-9][a-z0-9-]*`. */
export function isTargetName(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(name);
}

/** What a board id is compared by: ids are UUIDs, so letter case and surrounding blanks do not make another board. */
function boardKey(id: string): string {
  return id.trim().toLowerCase();
}

/** Whether two board ids name one board. */
export function sameBoardId(a: string, b: string): boolean {
  return boardKey(a) === boardKey(b);
}

function defaultTarget(): PublishTarget {
  return {
    name: "default",
    boardId: null,
    url: DEFAULT_URL,
    projects: "all",
    hostLabel: null,
    byHour: true,
    tables: allTablesOn(),
    kind: "corlecti-map",
    dir: null,
    enabled: true,
  };
}

export function defaultConfig(home: string, timezone: string): Config {
  const support = `${home}/Library/Application Support/corlecti-meter`;
  return {
    dbPath: `${support}/meter.db`,
    statusPath: `${support}/status.json`,
    appDir: `${support}/app`,
    lockDir: support,
    claudeDir: `${home}/.claude`,
    timezone,
    timezoneSource: "system",
    hostLabel: hostname()
      .replace(/\.local$/i, "")
      .toLowerCase(),
    aliases: {},
    groups: {},
    sources: { claudeCode: { enabled: true } },
    targets: [defaultTarget()],
    service: {
      intervalSeconds: 900,
      publishSeconds: 3600,
      swiftbarPluginDir: `${home}/Library/Application Support/SwiftBar/Plugins`,
    },
    planPriceUsd: null,
    menuBar: defaultMenuBar(),
    remotes: [],
    limits: {
      enabled: true,
      oauthUsage: false,
      publish: false,
      plan: null,
      notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
    },
    notify: { asleepMinutes: null, sessionDone: false, sessionAsks: false, cacheExpires: false },
    statusLinePrevious: null,
  };
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const didYouMean = (key: string, allowed: readonly string[]): string => {
  const near = nearestName(key, allowed, 3);
  return near === null ? "" : `. Did you mean ${near}?`;
};

function section(value: unknown, path: string, allowed: readonly string[]): Json {
  if (!isObject(value)) throw new ConfigError(`${path}: expected an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      throw new UnknownSettingError(`${path}.${key}: unknown key${didYouMean(key, allowed)}`, [
        ...(path === "config" ? [] : stepsOf(path)),
        key,
      ]);
  }
  return value;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value === "")
    throw new ConfigError(`${path}: expected a non-empty string`);
  return value;
}

/** A name that travels (host label, alias): non-empty and never a path. */
function label(value: unknown, path: string): string {
  const name = text(value, path);
  if (name.includes("/"))
    throw new ConfigError(`${path}: a name must not contain "/" (it would publish a path)`);
  return name;
}

/** The one place path values are normalised: `~/` is expanded, anything not absolute is refused. */
export function resolvePath(value: string, home: string, label: string): string {
  const expanded = value === "~" ? home : value.startsWith("~/") ? `${home}${value.slice(1)}` : value;
  if (!expanded.startsWith("/")) {
    throw new ConfigError(`${label}: expected an absolute path (or one starting with ~/), got "${value}"`);
  }
  return expanded;
}

/**
 * A `groups` prefix split for matching: `star` when it ends in `*` (a string prefix, `literal` the text before it); else a
 * folder prefix whose `literal` is the prefix without trailing `/`.
 */
export function prefixLiteral(prefix: string): { literal: string; star: boolean } {
  if (prefix.endsWith("*")) return { literal: prefix.slice(0, -1), star: true };
  return { literal: prefix.replace(/\/+$/, ""), star: false };
}

/** Names a group may not take: the folded remainder, the null root and the home directory already mean something. */
function reservedName(name: string): boolean {
  // not an array literal: the docs checks read every array of words in this file as config keys
  return name === "other" || name === "unknown" || name === "home";
}

/**
 * `groups`: display name -> path prefixes. A name is a `label` and not a reserved one; a prefix is a non-empty string, `~`
 * expanded, absolute, with `*` only as its last character. One prefix (`/x/Map`, `/x/Map/`, `/x/Map*`, `/x/Map/*` count as
 * one) in two groups is refused, naming both. The stored value is the `resolvePath` result.
 */
function parseGroups(value: unknown, home: string): Record<string, string[]> {
  if (!isObject(value)) throw new ConfigError("groups: expected an object");
  const groups: Record<string, string[]> = {};
  const owners = new Map<string, string>();
  for (const [name, prefixes] of Object.entries(value)) {
    const path = `groups.${name}`;
    label(name, path);
    if (reservedName(name)) {
      throw new ConfigError(`${path}: "${name}" is a name the meter already uses; choose another group name`);
    }
    if (!Array.isArray(prefixes) || prefixes.length === 0) {
      throw new ConfigError(`${path}: expected a non-empty array of path prefixes`);
    }
    const stored = prefixes.map((prefix, i) => {
      if (typeof prefix !== "string" || prefix === "") {
        throw new ConfigError(`${path}: expected a non-empty array of path prefixes (item ${i} is not)`);
      }
      if (prefix.slice(0, -1).includes("*")) {
        throw new ConfigError(
          `${path}: "${prefix}" has a "*" before its end; only a trailing "*" is allowed`,
        );
      }
      return resolvePath(prefix, home, path);
    });
    for (const prefix of stored) {
      const key = prefixLiteral(prefix).literal.replace(/\/+$/, "");
      const owner = owners.get(key);
      if (owner !== undefined && owner !== name) {
        throw new ConfigError(`${path}: the prefix "${prefix}" is in the groups "${owner}" and "${name}"`);
      }
      owners.set(key, name);
    }
    groups[name] = stored;
  }
  return groups;
}

const TARGET_KEYS = [
  "boardId",
  "url",
  "projects",
  "hostLabel",
  "byHour",
  "tables",
  "kind",
  "dir",
  "enabled",
] as const;

/** A key that had one legal value and did nothing: a config that still says it keeps loading. */
const RETIRED_TARGET_KEY = "dayBlocks";

/** `tables`: an object whose keys are the four switches, each a boolean; a missing one stays on. */
function parseTables(value: unknown, path: string): TableSwitches {
  if (!isObject(value)) throw new ConfigError(`${path}: expected an object`);
  const switches = allTablesOn();
  for (const [key, flag] of Object.entries(value)) {
    if (!(TABLE_SWITCH_KEYS as readonly string[]).includes(key)) {
      throw new UnknownSettingError(`${path}: unknown key "${key}"${didYouMean(key, TABLE_SWITCH_KEYS)}`, [
        ...stepsOf(path),
        key,
      ]);
    }
    if (typeof flag !== "boolean") throw new ConfigError(`${path}.${key}: expected true or false`);
    switches[key as keyof TableSwitches] = flag;
  }
  return switches;
}

/**
 * One publish target. `named` (an element of the array form) needs `name` and, for a Map target, `boardId`; the object form
 * is the target `default` and may leave the board out (publishing is then not configured). A `file` target has a `dir` and
 * neither `boardId` nor `url`.
 */
function parseTarget(value: unknown, path: string, named: boolean, home: string): PublishTarget {
  const known = named ? ["name", ...TARGET_KEYS] : TARGET_KEYS;
  const fields = section(value, path, [...known, RETIRED_TARGET_KEY]);
  const target = defaultTarget();
  if (named) {
    const name = text(fields.name, `${path}.name`);
    if (!isTargetName(name)) {
      throw new ConfigError(
        `${path}.name: "${name}" is not a target name (lowercase letters, digits and "-", starting with a letter or digit)`,
      );
    }
    target.name = name;
  }
  if ("boardId" in fields) {
    target.boardId = fields.boardId === null ? null : text(fields.boardId, `${path}.boardId`);
  }
  if ("kind" in fields) {
    if (!(TARGET_KINDS as readonly unknown[]).includes(fields.kind)) {
      const message = `${path}.kind: expected one of ${TARGET_KINDS.join(", ")}`;
      // a kind of its own has keys of its own: the whole target is what is not known
      throw typeof fields.kind === "string"
        ? new UnknownSettingError(message, stepsOf(path))
        : new ConfigError(message);
    }
    target.kind = fields.kind as TargetKind;
  }
  if (target.kind === "file") {
    for (const key of ["boardId", "url"] as const) {
      if (key in fields)
        throw new ConfigError(`${path}.${key}: a file target has no board; it writes to its dir`);
    }
    if (!("dir" in fields)) throw new ConfigError(`${path}.dir: a file target needs a dir`);
    target.dir = resolvePath(text(fields.dir, `${path}.dir`), home, `${path}.dir`);
  } else if ("dir" in fields) {
    throw new ConfigError(`${path}.dir: only a file target has a dir`);
  }
  if ("enabled" in fields) {
    if (typeof fields.enabled !== "boolean") throw new ConfigError(`${path}.enabled: expected true or false`);
    target.enabled = fields.enabled;
  }
  if (named && target.kind === "corlecti-map" && target.boardId === null) {
    throw new ConfigError(`${path}.boardId: a target in a list needs a board id`);
  }
  if ("url" in fields) target.url = text(fields.url, `${path}.url`);
  if ("projects" in fields) {
    const projects = fields.projects;
    if (projects === "all") target.projects = "all";
    else if (Array.isArray(projects)) {
      target.projects = projects.map((name, i) => text(name, `${path}.projects[${i}]`));
    } else {
      const message = `${path}.projects: expected "all" or an array of strings`;
      // never read as the default, which is every project
      throw typeof projects === "string"
        ? new UnknownSettingError(message, stepsOf(path))
        : new ConfigError(message);
    }
  }
  if (RETIRED_TARGET_KEY in fields && fields[RETIRED_TARGET_KEY] !== "off") {
    throw new ConfigError(`${path}.${RETIRED_TARGET_KEY}: no longer used; remove this line`);
  }
  if ("hostLabel" in fields) {
    target.hostLabel = fields.hostLabel === null ? null : label(fields.hostLabel, `${path}.hostLabel`);
  }
  if ("byHour" in fields) {
    if (typeof fields.byHour !== "boolean") throw new ConfigError(`${path}.byHour: expected true or false`);
    target.byHour = fields.byHour;
  }
  if ("tables" in fields) target.tables = parseTables(fields.tables, `${path}.tables`);
  return target;
}

/** `publish`: one object (the target `default`) or a non-empty array of named targets, each with its own board. */
function parseTargets(value: unknown, home: string): PublishTarget[] {
  if (!Array.isArray(value)) return [parseTarget(value, "publish", false, home)];
  if (value.length === 0) throw new ConfigError("publish: expected at least one target");
  const targets = value.map((item, i) => parseTarget(item, `publish[${i}]`, true, home));
  const byName = new Map<string, number>();
  const byBoard = new Map<string, string>();
  const byDir = new Map<string, string>();
  for (const [i, target] of targets.entries()) {
    if (byName.has(target.name)) throw new ConfigError(`publish[${i}].name: "${target.name}" is used twice`);
    byName.set(target.name, i);
    if (target.dir !== null) {
      const folder = resolve(target.dir);
      const owner = byDir.get(folder);
      if (owner !== undefined) {
        throw new ConfigError(
          `publish[${i}].dir: the targets "${owner}" and "${target.name}" write to the same folder`,
        );
      }
      byDir.set(folder, target.name);
    }
    if (target.kind !== "corlecti-map") continue;
    const key = boardKey(target.boardId as string);
    const other = byBoard.get(key);
    if (other !== undefined) {
      throw new ConfigError(
        `publish[${i}].boardId: the targets "${other}" and "${target.name}" publish to the same board`,
      );
    }
    byBoard.set(key, target.name);
  }
  return targets;
}

const SSH_HOST = /^[A-Za-z0-9._@-]+$/;
// the remote shell expands `~`; nothing else in it may mean anything to a shell
const REMOTE_DIR = /^(~|~\/[A-Za-z0-9._/-]*|\/[A-Za-z0-9._/-]*)$/;

function remotePrefix(value: unknown, path: string): string {
  const prefix = text(value, path);
  if (!prefix.startsWith("/"))
    throw new ConfigError(`${path}: expected an absolute path prefix, got "${prefix}"`);
  return prefix;
}

/** `remotes`: an array of machines to pull from; each label is unique and is not a local host label. */
function parseRemotes(value: unknown, localLabels: readonly string[]): Remote[] {
  if (!Array.isArray(value)) throw new ConfigError("remotes: expected an array");
  const seen = new Set<string>();
  return value.map((item, i) => {
    const path = `remotes[${i}]`;
    const fields = section(item, path, ["label", "ssh", "claudeDir", "pathMap", "enabled"]);
    const name = label(fields.label, `${path}.label`);
    if (name === "." || name === "..") throw new ConfigError(`${path}.label: "${name}" is not a name`);
    if (seen.has(name)) throw new ConfigError(`${path}.label: "${name}" is used twice`);
    if (localLabels.includes(name)) {
      throw new ConfigError(`${path}.label: "${name}" is the host label of this computer`);
    }
    seen.add(name);
    const ssh = text(fields.ssh, `${path}.ssh`);
    if (!SSH_HOST.test(ssh) || ssh.startsWith("-") || ssh.includes("@-")) {
      throw new ConfigError(
        `${path}.ssh: expected a plain ssh host or alias (letters, digits, ".", "_", "@", "-")`,
      );
    }
    let claudeDir = "~/.claude";
    if ("claudeDir" in fields) {
      claudeDir = text(fields.claudeDir, `${path}.claudeDir`).replace(/\/+$/, "") || "/";
      if (!REMOTE_DIR.test(claudeDir) || claudeDir.split("/").includes("..")) {
        throw new ConfigError(
          `${path}.claudeDir: expected an absolute path or one starting with ~/ (letters, digits, ".", "_", "-", "/")`,
        );
      }
    }
    const pathMap: [string, string][] = [];
    if ("pathMap" in fields) {
      if (!Array.isArray(fields.pathMap))
        throw new ConfigError(`${path}.pathMap: expected an array of pairs`);
      for (const [j, pair] of fields.pathMap.entries()) {
        if (!Array.isArray(pair) || pair.length !== 2) {
          throw new ConfigError(
            `${path}.pathMap[${j}]: expected a pair ["<remote prefix>", "<local prefix>"]`,
          );
        }
        pathMap.push([
          remotePrefix(pair[0], `${path}.pathMap[${j}][0]`),
          remotePrefix(pair[1], `${path}.pathMap[${j}][1]`),
        ]);
      }
    }
    let enabled = true;
    if ("enabled" in fields) {
      if (typeof fields.enabled !== "boolean")
        throw new ConfigError(`${path}.enabled: expected true or false`);
      enabled = fields.enabled;
    }
    return { label: name, ssh, claudeDir, pathMap, enabled };
  });
}

/** One value of an enum: the message names the path and the legal values. */
function oneOf<T extends string>(value: unknown, legal: readonly T[], path: string, orNull = false): T {
  if (typeof value === "string" && (legal as readonly string[]).includes(value)) return value as T;
  const message = `${path}: expected ${orNull ? "null or " : ""}one of ${legal.join(", ")}, got ${JSON.stringify(value)}`;
  if (typeof value !== "string") throw new ConfigError(message);
  // the parts of the title depend on each other, so it goes as a whole
  throw new UnknownSettingError(message, stepsOf(path.startsWith("menuBar.title.") ? "menuBar.title" : path));
}

/** A list of enum values without duplicates, returned in the enum's fixed order. */
function enumList<T extends string>(value: unknown, legal: readonly T[], path: string): T[] {
  if (!Array.isArray(value)) throw new ConfigError(`${path}: expected an array`);
  const seen = new Set<T>();
  for (const [i, item] of value.entries()) {
    const entry = oneOf(item, legal, `${path}[${i}]`);
    if (seen.has(entry)) throw new ConfigError(`${path}[${i}]: "${entry}" is listed twice`);
    seen.add(entry);
  }
  return legal.filter((entry) => seen.has(entry));
}

/** The `menuBar` key: every sub-key optional, defaults filled in; `undefined` is the defaults. */
export function parseMenuBar(value: unknown): MenuBar {
  const out = defaultMenuBar();
  if (value === undefined) return out;
  const fields = section(value, "menuBar", ["title", "windows", "show", "tokens"]);
  if ("title" in fields) {
    const title = section(fields.title, "menuBar.title", ["metric", "window", "second"]);
    if ("metric" in title) out.title.metric = oneOf(title.metric, METRICS, "menuBar.title.metric");
    if ("window" in title) out.title.window = oneOf(title.window, MENU_WINDOWS, "menuBar.title.window");
    if ("second" in title && title.second !== null) {
      out.title.second = oneOf(title.second, METRICS, "menuBar.title.second", true);
    }
    if (out.title.second === out.title.metric) {
      throw new ConfigError("menuBar.title.second: must differ from menuBar.title.metric");
    }
  }
  if ("windows" in fields) {
    out.windows = enumList(fields.windows, MENU_WINDOWS, "menuBar.windows");
    if (out.windows.length === 0) throw new ConfigError("menuBar.windows: expected at least one window");
  }
  if ("show" in fields) out.show = enumList(fields.show, SHOW_ITEMS, "menuBar.show");
  if ("tokens" in fields) out.tokens = oneOf(fields.tokens, TOKEN_MODES, "menuBar.tokens");
  return out;
}

/** `limits.statusLine.previous`: a status line Claude Code runs (`type` "command", a string `command`), kept verbatim. */
export function parseStatusLinePrevious(value: unknown): StatusLinePrevious {
  if (!isObject(value) || value.type !== "command" || typeof value.command !== "string") {
    throw new ConfigError(
      'limits.statusLine.previous: expected an object with "type": "command" and a string "command"',
    );
  }
  return value as StatusLinePrevious;
}

/** The sections of the config file. The menu bar plugin has a copy: it knows a refused config by the first word of its message. */
export const TOP_KEYS = [
  "dbPath",
  "statusPath",
  "appDir",
  "lockDir",
  "claudeDir",
  "timezone",
  "hostLabel",
  "aliases",
  "groups",
  "sources",
  "publish",
  "service",
  "planPriceUsd",
  "menuBar",
  "remotes",
  "limits",
  "notify",
] as const;

/** Overlay a parsed config file onto `base`. Unknown keys and wrong types throw ConfigError naming the key. */
export function applyFile(base: Config, file: unknown, home: string): Config {
  const top = isObject(file) ? file : null;
  if (top === null) throw new ConfigError("config: expected a JSON object");
  section(top, "config", TOP_KEYS);
  const out: Config = structuredClone(base);

  for (const key of ["dbPath", "statusPath", "appDir", "lockDir", "claudeDir"] as const) {
    if (key in top) out[key] = resolvePath(text(top[key], key), home, key);
  }
  if ("timezone" in top) {
    const zone = text(top.timezone, "timezone");
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
    } catch {
      throw new ConfigError(`timezone: unknown time zone "${zone}"; a name looks like Europe/Berlin`);
    }
    out.timezone = zone;
    out.timezoneSource = "config";
  }
  if ("hostLabel" in top) out.hostLabel = label(top.hostLabel, "hostLabel");
  if ("aliases" in top) {
    if (!isObject(top.aliases)) throw new ConfigError("aliases: expected an object");
    const aliases: Record<string, string> = {};
    for (const [root, name] of Object.entries(top.aliases)) aliases[root] = label(name, `aliases.${root}`);
    out.aliases = aliases;
  }
  if ("groups" in top) out.groups = parseGroups(top.groups, home);
  if ("sources" in top) {
    const sources = section(top.sources, "sources", ["claudeCode"]);
    if ("claudeCode" in sources) {
      const claudeCode = section(sources.claudeCode, "sources.claudeCode", ["enabled"]);
      if ("enabled" in claudeCode) {
        if (typeof claudeCode.enabled !== "boolean") {
          throw new ConfigError("sources.claudeCode.enabled: expected true or false");
        }
        out.sources.claudeCode.enabled = claudeCode.enabled;
      }
    }
  }
  if ("publish" in top) out.targets = parseTargets(top.publish, home);
  if ("service" in top) {
    const service = section(top.service, "service", [
      "intervalSeconds",
      "publishSeconds",
      "swiftbarPluginDir",
    ]);
    if ("intervalSeconds" in service) {
      out.service.intervalSeconds = positiveSeconds(service.intervalSeconds, "service.intervalSeconds");
    }
    if ("publishSeconds" in service) {
      out.service.publishSeconds = positiveSeconds(service.publishSeconds, "service.publishSeconds");
    }
    if ("swiftbarPluginDir" in service) {
      out.service.swiftbarPluginDir = resolvePath(
        text(service.swiftbarPluginDir, "service.swiftbarPluginDir"),
        home,
        "service.swiftbarPluginDir",
      );
    }
  }
  if ("planPriceUsd" in top) {
    const price = top.planPriceUsd;
    if (price !== null && (typeof price !== "number" || !Number.isFinite(price) || price <= 0)) {
      throw new ConfigError("planPriceUsd: expected null or a number greater than 0");
    }
    out.planPriceUsd = price;
  }
  if ("menuBar" in top) out.menuBar = parseMenuBar(top.menuBar);
  if ("remotes" in top) {
    const local = [out.hostLabel, ...out.targets.flatMap((t) => (t.hostLabel === null ? [] : [t.hostLabel]))];
    out.remotes = parseRemotes(top.remotes, local);
  }
  if ("limits" in top) {
    const limits = section(top.limits, "limits", [
      "enabled",
      "oauthUsage",
      "publish",
      "plan",
      "notify",
      "statusLine",
    ]);
    for (const key of ["enabled", "oauthUsage", "publish"] as const) {
      if (!(key in limits)) continue;
      const value = limits[key];
      if (typeof value !== "boolean") throw new ConfigError(`limits.${key}: expected true or false`);
      out.limits[key] = value;
    }
    if ("plan" in limits) {
      const plan = limits.plan;
      if (plan !== null && (typeof plan !== "string" || plan === "")) {
        throw new ConfigError("limits.plan: expected null or a non-empty string");
      }
      out.limits.plan = plan;
    }
    if ("notify" in limits) {
      const notify = section(limits.notify, "limits.notify", [
        "fiveHour",
        "week",
        "speed",
        "speedPoints",
        "back",
      ]);
      for (const key of ["fiveHour", "week", "speed", "back"] as const) {
        if (!(key in notify)) continue;
        const value = notify[key];
        if (typeof value !== "boolean") throw new ConfigError(`limits.notify.${key}: expected true or false`);
        out.limits.notify[key] = value;
      }
      if ("speedPoints" in notify) {
        const points = notify.speedPoints;
        if (typeof points !== "number" || !Number.isInteger(points) || points < 5 || points > 100) {
          throw new ConfigError("limits.notify.speedPoints: expected a whole number from 5 to 100");
        }
        out.limits.notify.speedPoints = points;
      }
    }
    if ("statusLine" in limits) {
      const statusLine = section(limits.statusLine, "limits.statusLine", ["previous"]);
      if ("previous" in statusLine) out.statusLinePrevious = parseStatusLinePrevious(statusLine.previous);
    }
  }
  if ("notify" in top) {
    const notify = section(top.notify, "notify", [
      "asleepMinutes",
      "sessionDone",
      "sessionAsks",
      "cacheExpires",
    ]);
    for (const key of ["sessionDone", "sessionAsks", "cacheExpires"] as const) {
      if (!(key in notify)) continue;
      const value = notify[key];
      if (typeof value !== "boolean") throw new ConfigError(`notify.${key}: expected true or false`);
      out.notify[key] = value;
    }
    if ("asleepMinutes" in notify) {
      const minutes = notify.asleepMinutes;
      if (
        minutes !== null &&
        (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 5 || minutes > 1440)
      ) {
        throw new ConfigError("notify.asleepMinutes: expected null or a whole number from 5 to 1440");
      }
      out.notify.asleepMinutes = minutes;
    }
  }
  return out;
}

function positiveSeconds(value: unknown, key: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${key}: expected a positive integer`);
  }
  return value;
}

const HOUR_S = 3600;

/** Seconds without a read after which the figures count as late: three intervals, and never under an hour (a Mac sleeps). */
export function readLateAfter(service: { intervalSeconds: number }): number {
  return Math.max(3 * service.intervalSeconds, HOUR_S);
}

/** The same for a publish: three of whichever rhythm is the slower, since the job publishes only when it reads. */
export function publishLateAfter(service: Config["service"]): number {
  return Math.max(3 * service.publishSeconds, readLateAfter(service));
}
