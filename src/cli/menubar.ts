import { ConfigError, configPathOf, type MenuBar, parseMenuBar } from "../config/index.js";
import { MENU_WINDOWS, METRICS, SHOW_ITEMS, TOKEN_MODES } from "../config/menubar.js";
import { changeMenuBar } from "../config/write.js";
import { LockHeldError } from "../store/lock.js";
import type { Command } from "./index.js";
import { withInstanceLock } from "./projects.js";

// `meter menubar`: what the menu bar shows. Without arguments it prints the resolved `menuBar`; each verb changes
// one thing and is the only writer of the `menuBar` key. Every argument is a fixed word of an enum, because the plugin
// builds its Display submenu clicks from them (`meter menubar … && meter status`).

const VERBS = "title, second, tokens, show, window";

function oneOf<T extends string>(word: string | undefined, legal: readonly T[], verb: string, extra = ""): T {
  if (word !== undefined && (legal as readonly string[]).includes(word)) return word as T;
  throw new ConfigError(
    `menubar: ${verb}: expected ${extra}one of ${legal.join(", ")}, got ${JSON.stringify(word ?? "")}`,
  );
}

function onOff(word: string | undefined, verb: string): boolean {
  if (word === "on") return true;
  if (word === "off") return false;
  throw new ConfigError(`menubar: ${verb}: expected on or off, got ${JSON.stringify(word ?? "")}`);
}

/** The list with `item` on or off, in the fixed order of `legal`. */
function toggled<T extends string>(list: T[], legal: readonly T[], item: T, on: boolean): T[] {
  return legal.filter((entry) => (entry === item ? on : list.includes(entry)));
}

/** Turns the words after `menubar` into a change of the resolved value; throws a ConfigError for any word outside the enums. */
function planOf(args: string[]): (current: MenuBar) => MenuBar {
  const [verb, first, second] = args;
  const arity = (count: number, form: string): void => {
    if (args.length - 1 !== count) {
      throw new ConfigError(`menubar: ${verb}: expected \`${form}\``);
    }
  };
  switch (verb) {
    case "title": {
      if (args.length > 3) throw new ConfigError("menubar: title: expected `title <metric> [<window>]`");
      const metric = oneOf(first, METRICS, "title");
      const window = second === undefined ? null : oneOf(second, MENU_WINDOWS, "title");
      return (current) => ({
        ...current,
        title: { ...current.title, metric, window: window ?? current.title.window },
      });
    }
    case "second": {
      arity(1, "second <metric|none>");
      const metric = first === "none" ? null : oneOf(first, METRICS, "second", "none or ");
      return (current) => ({ ...current, title: { ...current.title, second: metric } });
    }
    case "tokens": {
      arity(1, "tokens <mode>");
      const mode = oneOf(first, TOKEN_MODES, "tokens");
      return (current) => ({ ...current, tokens: mode });
    }
    case "show": {
      arity(2, "show <item> on|off");
      const item = oneOf(first, SHOW_ITEMS, "show");
      const on = onOff(second, "show");
      return (current) => ({ ...current, show: toggled(current.show, SHOW_ITEMS, item, on) });
    }
    case "window": {
      arity(2, "window <name> on|off");
      const name = oneOf(first, MENU_WINDOWS, "window");
      const on = onOff(second, "window");
      return (current) => {
        const windows = toggled(current.windows, MENU_WINDOWS, name, on);
        if (windows.length === 0) throw new ConfigError("menubar: at least one window must stay on");
        return { ...current, windows };
      };
    }
    default:
      throw new ConfigError(`menubar: unexpected argument ${JSON.stringify(verb)}; expected one of ${VERBS}`);
  }
}

/** A click in the menu can land while the hourly sync holds the lock (about 35 s), so this command waits up to a minute. */
const LOCK_WAIT_MS = 60_000;

export function menubarCommand(lockWaitMs = LOCK_WAIT_MS): Command {
  return {
    name: ["menubar"],
    flags: {},
    positionals: 3,
    zone: false,
    async run({ flags, args, config, io }) {
      if (args.length === 0) {
        io.out(`${JSON.stringify(config.menuBar, null, 2)}\n`);
        return 0;
      }
      const step = planOf(args);
      // the result goes through the schema's own parser, so a combination the file would refuse is never written
      const plan = (current: MenuBar): MenuBar => parseMenuBar(step(current));
      if (flags["dry-run"] === true) {
        io.out(`${JSON.stringify(plan(config.menuBar), null, 2)}\n`);
        return 0;
      }
      // read, changed and replaced under the instance lock from the value the file holds at that moment
      const path = configPathOf({ path: flags.config as string | undefined, env: io.env });
      try {
        const written = await withInstanceLock(config.lockDir, () => changeMenuBar(path, plan), lockWaitMs);
        io.out(`${JSON.stringify(written, null, 2)}\n`);
        io.err("The menu shows it after the next read of the limits or logs. At once: meter status\n");
      } catch (error) {
        if (!(error instanceof LockHeldError)) throw error;
        io.err(`menubar: ${error.message}; another meter run is in progress\n`);
        return 1;
      }
      return 0;
    },
  };
}

export const menubar: Command = menubarCommand();
