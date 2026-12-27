import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The quick look of the hook: what is silent by its input, the environment or the switch alone ends here, before the rest
// of the program is loaded. It takes from stdin the fields named in `HookEvent` and no other: nothing of the chat, no
// command and no path goes further. Static imports are `node:fs` and `node:path`.

export interface HookEvent {
  /** `done` and `stopped` belong to `notify.sessionDone`, `asks` to `notify.sessionAsks` */
  kind: "done" | "stopped" | "asks";
  sessionId: string;
  /** Claude Code's word for the error of a `StopFailure` */
  error: string | null;
  /** of each background task its type and status */
  tasks: { type: string; status: string }[];
  /** how many wake-ups the session has set */
  crons: number;
}

export type Gate = { event: HookEvent; configPath: string | undefined } | { silent: string };

/** The kinds of `Notification` with which a session asks its person. */
const ASKS = new Set(["permission_prompt", "elicitation_dialog", "elicitation_url_dialog"]);

/** A session no person works in here: a program's, or one of the desktop app, which speaks itself. */
const NO_PERSON = /^(?:sdk|claude-desktop)/;

const INPUT_FAILED = "the input of Claude Code could not be read";
export const CONFIG_FAILED = "the config could not be read";

type Env = Record<string, string | undefined>;

/**
 * One line in the log of the background job, the only place a hook can say something. The words are Meter's own: never a
 * text of the input, of a session or of another program.
 */
export function logLine(env: Env, line: string): void {
  if (!env.HOME) return;
  try {
    const folder = join(env.HOME, "Library", "Logs", "corlecti-meter");
    mkdirSync(folder, { recursive: true });
    appendFileSync(join(folder, "sync.err.log"), `hook: ${line}\n`);
  } catch {
    // a hook that cannot write stays silent
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const word = (value: unknown): string => (typeof value === "string" ? value : "");

function eventOf(input: Record<string, unknown>): HookEvent | { silent: string } {
  const { hook_event_name: name } = input;
  const kind =
    name === "Stop" ? "done" : name === "StopFailure" ? "stopped" : name === "Notification" ? "asks" : null;
  if (kind === null) return { silent: "another event" };
  if (kind === "asks" && !ASKS.has(word(input.notification_type))) {
    return { silent: "another kind of notification" };
  }
  const tasks = Array.isArray(input.background_tasks) ? input.background_tasks.filter(isObject) : [];
  return {
    kind,
    sessionId: word(input.session_id),
    error: kind === "stopped" ? word(input.error) : null,
    tasks: tasks.map(({ type, status }) => ({ type: word(type), status: word(status) })),
    crons: Array.isArray(input.session_crons) ? input.session_crons.length : 0,
  };
}

/** Whether the config file switches `kind` on; null: it cannot be read. A missing file at the default place is all off. */
function switchedOn(path: string, named: boolean, kind: HookEvent["kind"]): boolean | null {
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return !named && (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
  const notify = isObject(file) && isObject(file.notify) ? file.notify : {};
  return notify[kind === "asks" ? "sessionAsks" : "sessionDone"] === true;
}

/** `args`: the program's arguments, of which `--config <path>` counts. A failure is logged here. */
export function gate(stdin: string, args: readonly string[], env: Env): Gate {
  const failed = (line: string): Gate => {
    logLine(env, line);
    return { silent: line };
  };
  let input: unknown;
  try {
    input = JSON.parse(stdin);
  } catch {
    return failed(INPUT_FAILED);
  }
  if (!isObject(input)) return failed(INPUT_FAILED);
  // a hook that runs inside a sub-agent has its id
  if (input.agent_id !== undefined) return { silent: "a sub-agent" };
  if (NO_PERSON.test(env.CLAUDE_CODE_ENTRYPOINT ?? "")) return { silent: "not a session a person works in" };
  const event = eventOf(input);
  if ("silent" in event) return event;
  const at = args.indexOf("--config");
  const configPath = at === -1 ? undefined : args[at + 1];
  const path = configPath ?? join(env.HOME ?? "", ".config", "corlecti-meter", "config.json");
  const on = switchedOn(path, configPath !== undefined, event.kind);
  if (on === null) return failed(CONFIG_FAILED);
  return on ? { event, configPath } : { silent: "switched off" };
}
