import { homedir } from "node:os";
import { type Config, ConfigError, loadConfig } from "../config/index.js";
import { defaultConfig } from "../config/schema.js";
import { visible } from "../rollup/view.js";
import { realExec } from "../service/exec.js";
import { programVersion } from "../service/version.js";
import { configBoards, configGet, configSetDefault } from "./config.js";
import { dashboardCommand } from "./dashboard.js";
import { doctorCommand } from "./doctor.js";
import { DETAILS, nearestCommand, SUMMARIES } from "./help.js";
import { hooksCommands } from "./hooks.js";
import { ingest } from "./ingest.js";
import { installCommand } from "./install.js";
import { limits, limitsRecord } from "./limits.js";
import { mapInit } from "./map.js";
import { menubar } from "./menubar.js";
import { notifyOpenCommand, notifyTestCommand } from "./notify.js";
import { whileUpdating } from "./older-store.js";
import { projects } from "./projects.js";
import { publish } from "./publish.js";
import { query } from "./query.js";
import { report } from "./report.js";
import { reprice } from "./reprice.js";
import { restoreCommand } from "./restore.js";
import { session } from "./session.js";
import { setupCommand } from "./setup.js";
import { statusCommand } from "./status.js";
import { statuslineCommands } from "./statusline.js";
import { readForPage, syncCommand } from "./sync.js";
import { tablesCommand } from "./tables.js";
import { resolveTimezone } from "./timezone.js";
import { uninstallCommand } from "./uninstall.js";
import { waitingCommand } from "./waiting.js";
import { window } from "./window.js";

export type FlagKind = "string" | "boolean";

export interface CommandContext {
  flags: Record<string, string | boolean>;
  args: string[];
  config: Config;
  io: Io;
}

export interface Command {
  /** one or two words; the longest match wins */
  name: string[];
  /** flags this command accepts besides the global ones */
  flags: Record<string, FlagKind>;
  /** flags that are only taken to be refused with a sentence: `--help` leaves them out */
  retired?: readonly string[];
  /** true: the output is another program's as well and keeps its control characters (the colours of a status line) */
  rawOutput?: true;
  /** true: another program starts it, so no list of commands names it */
  hidden?: true;
  /** how many positional words the command takes (default 0; `Infinity`: any number); any further word is a usage error */
  positionals?: number;
  /** the runs that nobody types: they go on without a key of the config they do not know, and publish nothing (`readLeniently`) */
  lenient?(flags: Record<string, string | boolean>): boolean;
  /** false: the command never reads usage, so the stored time zone is not looked up (an unreadable store must not fail it) */
  zone?: false;
  /** false: the command reads no setting, so the config file is never opened and `config` holds the defaults */
  config?: false;
  run(ctx: CommandContext): number | undefined | Promise<number | undefined>;
}

export interface Io {
  out(text: string): void;
  err(text: string): void;
  env: Record<string, string | undefined>;
  /** asks whether Apple's command line tools are there, before the git of macOS is started; absent: not asked (a test) */
  gitTools?: () => boolean;
}

const sync = syncCommand({ exec: realExec });
const dashboard = dashboardCommand({ exec: realExec, read: (ctx) => readForPage(ctx, sync) });

// Command registration: one line per command.
export const commands: Command[] = [
  doctorCommand({ exec: realExec }),
  ingest,
  reprice,
  query,
  window,
  session,
  waitingCommand({ exec: realExec }),
  report,
  statusCommand({ exec: realExec }),
  publish,
  sync,
  mapInit,
  projects,
  menubar,
  limits,
  limitsRecord,
  notifyTestCommand({ exec: realExec }),
  notifyOpenCommand({
    exec: realExec,
    page: (ctx) => dashboard.run({ ...ctx, args: [], flags: { ...ctx.flags, open: true, refresh: true } }),
  }),
  installCommand({ exec: realExec }),
  uninstallCommand({ exec: realExec }),
  restoreCommand(),
  dashboard,
  ...statuslineCommands(),
  ...hooksCommands(),
  configGet,
  configBoards,
  configSetDefault,
  setupCommand({ exec: realExec }),
  tablesCommand,
];

const GLOBAL_FLAGS: Record<string, FlagKind> = {
  db: "string",
  config: "string",
  json: "boolean",
  "dry-run": "boolean",
};

/** Commands whose output has no JSON form: the global `--json` is refused there, never silently ignored. */
const JSON_UNSUPPORTED = new Set([
  "sync",
  "map init",
  "report",
  "config set",
  "notify test",
  "notify open",
  "restore",
]);

class UsageError extends Error {}

/** One line per command: its name and what it does, in the order of `SUMMARIES`. */
function commandLines(registry: Command[]): string {
  const known = registry
    .filter((command) => command.hidden !== true)
    .map((command) => command.name.join(" "));
  const order = Object.keys(SUMMARIES);
  const width = Math.max(...known.map((name) => name.length));
  return known
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
    .map((name) => `  meter ${name.padEnd(width)}  ${SUMMARIES[name] ?? ""}`.trimEnd())
    .join("\n");
}

function usage(registry: Command[]): string {
  return `usage: meter <command> [flags]

commands:
${commandLines(registry)}

global flags: --db <path>  --config <path>  --json  --dry-run
other flags: --help  --version
exit codes: 0 ok, 1 failure, 2 bad usage or bad config
`;
}

/** `meter <command> --help`: the flags of one command, from the registry the parser itself reads. */
function commandUsage(command: Command): string {
  const flags = Object.entries({ ...command.flags, ...GLOBAL_FLAGS })
    .filter(([name]) => command.retired?.includes(name) !== true)
    .map(([name, kind]) => (kind === "string" ? `--${name} <value>` : `--${name}`));
  const words = (command.positionals ?? 0) > 0 ? " [arguments]" : "";
  const summary = SUMMARIES[command.name.join(" ")];
  const details = DETAILS[command.name.join(" ")];
  return `usage: meter ${command.name.join(" ")}${words} [flags]
${summary === undefined ? "" : `\n${summary}\n`}${details === undefined ? "" : `\n${details}\n`}
flags: ${flags.join("  ")}
every command: https://github.com/OlehKarmazyn/corlecti-meter/blob/main/docs/README.md#commands
`;
}

function findCommand(words: string[], registry: Command[]): Command | null {
  const matches = registry.filter((command) => command.name.every((word, i) => words[i] === word));
  matches.sort((a, b) => b.name.length - a.name.length);
  return matches[0] ?? null;
}

function parseFlags(
  tokens: string[],
  allowed: Record<string, FlagKind>,
): { flags: Record<string, string | boolean>; args: string[] } {
  const flags: Record<string, string | boolean> = {};
  const args: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as string;
    if (!token.startsWith("--")) {
      args.push(token);
      continue;
    }
    const [name = "", inline] = token.slice(2).split(/=(.*)/s, 2);
    const kind = allowed[name];
    if (kind === undefined) throw new UsageError(`unknown flag --${name}`);
    if (kind === "boolean") {
      if (inline !== undefined) throw new UsageError(`flag --${name} takes no value`);
      flags[name] = true;
      continue;
    }
    const value = inline ?? tokens[++i];
    if (value === undefined || (inline === undefined && value.startsWith("--"))) {
      throw new UsageError(`flag --${name} needs a value`);
    }
    if (value === "") throw new UsageError(`flag --${name} needs a non-empty value`);
    flags[name] = value;
  }
  return { flags, args };
}

/** What a command prints, with every control character but the end of a line and a tab made visible. */
function visibleIo(io: Io): Io {
  const lines = (text: string): string => text.replace(/[^\n\t]+/g, visible);
  return { ...io, out: (text) => io.out(lines(text)), err: (text) => io.err(lines(text)) };
}

/** Run the CLI; returns the exit code (0 ok, 1 failure, 2 bad usage or bad config). Never calls process.exit. */
export async function main(argv: string[], given: Io, registry: Command[] = commands): Promise<number> {
  let io = visibleIo(given);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    io.out(usage(registry));
    return 0;
  }
  if (argv[0] === "--version" || argv[0] === "-v") {
    io.out(`${programVersion()}\n`);
    return 0;
  }
  const words: string[] = [];
  while (words.length < 2 && argv[words.length] !== undefined && !argv[words.length]?.startsWith("--")) {
    words.push(argv[words.length] as string);
  }
  const command = findCommand(words, registry);
  if (command === null) {
    // `meter config` is no command, but the first word of some
    const under = words.length === 1 ? registry.filter((item) => item.name[0] === words[0]) : [];
    if (under.length > 0) {
      const text = `usage: meter ${words[0]} <command> [flags]\n\ncommands:\n${commandLines(under)}\n`;
      const asked = argv.includes("--help");
      if (asked) io.out(text);
      else io.err(text);
      return asked ? 0 : 2;
    }
    const near = nearestCommand(
      words,
      registry.map((item) => item.name.join(" ")),
    );
    const typed = words.join(" ") || "(none)";
    io.err(
      near === null
        ? `unknown command: ${typed}\n${usage(registry)}`
        : `unknown command: ${typed}. Did you mean meter ${near}?\nEvery command: meter --help\n`,
    );
    return 2;
  }
  if (command.rawOutput === true) io = given;
  if (argv.slice(command.name.length).includes("--help")) {
    io.out(commandUsage(command));
    return 0;
  }
  let lockDir: string | null = null;
  try {
    const { flags, args } = parseFlags(argv.slice(command.name.length), {
      ...GLOBAL_FLAGS,
      ...command.flags,
    });
    const extra = args[command.positionals ?? 0];
    if (extra !== undefined) {
      const longer = registry
        .filter((item) => item.name.length > command.name.length)
        .map((item) => item.name.join(" "));
      const near = nearestCommand([...command.name, extra], longer);
      const hint = near === null ? "" : `. Did you mean meter ${near}?`;
      throw new UsageError(`unexpected argument "${extra}"${hint}`);
    }
    if (flags.json === true && JSON_UNSUPPORTED.has(command.name.join(" "))) {
      throw new UsageError(`meter ${command.name.join(" ")} has no JSON output; --json is not accepted`);
    }
    const loaded =
      command.config === false
        ? defaultConfig(io.env.HOME || homedir(), Intl.DateTimeFormat().resolvedOptions().timeZone)
        : loadConfig({
            path: typeof flags.config === "string" ? flags.config : undefined,
            env: io.env,
            flags: typeof flags.db === "string" ? { db: flags.db } : undefined,
            lenient: command.lenient?.(flags) === true,
          });
    const config = command.zone === false || command.config === false ? loaded : resolveTimezone(loaded);
    lockDir = config.lockDir;
    return (await command.run({ flags, args, config, io })) ?? 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\nIts words and flags: meter ${command.name.join(" ")} --help\n`);
      return 2;
    }
    if (error instanceof ConfigError) {
      io.err(`${error.message}\n`);
      return 2;
    }
    const told = lockDir === null ? error : whileUpdating(error, lockDir);
    io.err(`error: ${told instanceof Error ? told.message : String(told)}\n`);
    return 1;
  }
}
