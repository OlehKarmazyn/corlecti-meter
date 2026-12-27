import { ConfigError } from "../config/index.js";
import { menuSource } from "../sinks/dashboard/bundle.js";

// The menu bar plugin (`swiftbar/corlecti-meter.1m.sh`) is a template: install puts the menu's program (the compiled `menu/`)
// in its place, then replaces eight placeholders with what it knows. The values land inside double quotes of a shell script and inside a SwiftBar line, so a character that either could read as
// syntax is refused (Fail-Closed) instead of escaped.

export interface PluginValues {
  /** the absolute node path: only on the plugin's click lines, the refresh never runs it */
  node: string;
  cli: string;
  status: string;
  label: string;
  /** after this many seconds without a new status.json the menu says it is stale */
  staleAfterSeconds: number;
  /** the job's stderr log, named by the menu when the status is stale */
  logPath: string;
  /** the status line's `last.json` in the spool beside the store: the menu's fresher 7-day and 5-hour figures */
  spool: string;
  /** the instance lock file: the menu says "Syncing…" while it names a live process */
  lock: string;
}

/** What may not travel into the plugin: quotes, backslash, backtick, `$`, `|` (SwiftBar's parameter separator) and control characters. */
const UNSAFE = /["'\\`$|]/;

const hasControlCharacter = (value: string): boolean =>
  [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/** The Node an installed plugin file names; null when it names none. */
export function nodeOfPlugin(plugin: string): string | null {
  return /^if \[ -f "([^"]+)" \]/m.exec(plugin)?.[1] ?? null;
}

/**
 * The template with the menu's program in it. A line that is only `JS` would end the script's quoted text early, and the rest of
 * the program would run as shell: refused.
 */
export function withProgram(source: string, program: () => string = menuSource): string {
  const parts = source.split("__PROGRAM__");
  if (parts.length === 1) return source;
  const text = program().trimEnd();
  if (/^JS$/m.test(text)) {
    throw new ConfigError("the menu's program has a line that would end it early; nothing was changed");
  }
  return parts.join(text);
}

export function renderPlugin(source: string, values: PluginValues): string {
  if (!Number.isInteger(values.staleAfterSeconds) || values.staleAfterSeconds <= 0) {
    throw new ConfigError(
      `the stale-after time ${values.staleAfterSeconds} is not a positive whole number of seconds; nothing was changed`,
    );
  }
  const text = {
    node: values.node,
    cli: values.cli,
    status: values.status,
    label: values.label,
    log: values.logPath,
    spool: values.spool,
    lock: values.lock,
  };
  for (const [name, value] of Object.entries(text)) {
    if (UNSAFE.test(value) || hasControlCharacter(value)) {
      throw new ConfigError(
        `the ${name} path "${value}" has a character the menu bar plugin cannot carry (a quote, backslash, backtick, $, | or a control character); nothing was changed`,
      );
    }
  }
  const filled: Record<string, string> = {
    NODE: values.node,
    CLI: values.cli,
    STATUS: values.status,
    LABEL: values.label,
    STALE_AFTER: String(values.staleAfterSeconds),
    LOG: values.logPath,
    SPOOL: values.spool,
    LOCK: values.lock,
  };
  // one pass: what a value holds is never read as a placeholder again
  return withProgram(source).replace(/__([A-Z]+(?:_[A-Z]+)*)__/g, (placeholder, name: string) => {
    const value = filled[name];
    if (value === undefined) {
      throw new ConfigError(`the menu bar plugin still holds ${placeholder}; nothing was changed`);
    }
    return value;
  });
}
