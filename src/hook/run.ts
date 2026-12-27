import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { NOT_SHOWN, rememberTrouble } from "../cli/notify.js";
import { namesOf } from "../cli/waiting.js";
import { type Config, ConfigError, loadConfig } from "../config/index.js";
import { isPlainSessionId } from "../contract/session-id.js";
import { nowIso } from "../rollup/clock.js";
import { projectNames } from "../rollup/names.js";
import { asksNotice, doneNotice, type Notice, stoppedNotice } from "../rollup/notices.js";
import { type SessionFacts, waitKeys } from "../rollup/waiting.js";
import type { Exec } from "../secrets/index.js";
import { readSettings, settingsPathOf } from "../service/claude-settings.js";
import { realExec } from "../service/exec.js";
import { type Host, hostOf, personAt } from "../service/host-app.js";
import { notifyWay, sendNotice } from "../service/notify.js";
import { lookAtSessions } from "../sources/claude-code/live.js";
import { readFamilies } from "../store/families.js";
import { openStore } from "../store/index.js";
import { claimSessionNotice, type SessionClaim } from "../store/notices.js";
import { SCHEMA_VERSION } from "../store/schema.js";
import { lookAt, type Reader, readSchemaVersion } from "../store/sources.js";
import { CONFIG_FAILED, type HookEvent, logLine } from "./gate.js";

// The rest of the hook, once the switch is on: the noise rules that need a look at the session, at the app it runs in and at
// what was said before, then the notice. It reads the history by short looks and writes only its memory, in one transaction.

/** What the hook reaches outside itself. */
export interface HookMachine {
  env: Record<string, string | undefined>;
  exec: Exec;
  now(): string;
  sleep(ms: number): Promise<void>;
  /** one line of the job's log */
  log(line: string): void;
}

export type Outcome = { said: Notice } | { silent: string };

/** How long after a turn ended the session is looked at: one that a hook sent back, or with a queued message, goes on. */
const SETTLE_MS = 3000;

/** A session still busy then is looked at again, for 5 minutes: a slow hook of another tool keeps a turn that ended busy. */
const BUSY_MS = 5000;
const BUSY_LOOKS = 60;

/** A question asked while the person is at the app is looked at again, for 9 minutes: Claude Code ends a hook after 10. */
const AT_APP_MS = 15_000;
const AT_APP_LOOKS = 36;

/** A task of these kinds does not hold the answer back: it may run for as long as the session lives. */
const BESIDE = new Set(["shell", "monitor"]);
const OVER = new Set(["completed", "failed", "killed", "stopped", "cancelled"]);

/** The links of `started_by` by which another session started this one; `clear` and `resume` are the person going on. */
const BY_ANOTHER = new Set(["subprocess", "launch"]);

/** The terminals in which Claude Code notifies by itself, and the settings of its channel with which it does not. */
const SPEAKS_ITSELF = new Set(["com.googlecode.iterm2", "com.mitchellh.ghostty", "net.kovidgoyal.kitty"]);
const SILENT_CHANNELS = new Set<unknown>(["notifications_disabled", "terminal_bell"]);

function claudeSpeaks(host: Host, env: HookMachine["env"]): boolean {
  if (!SPEAKS_ITSELF.has(host.bundleId)) return false;
  try {
    return !SILENT_CHANNELS.has(readSettings(settingsPathOf(env)).parsed.preferredNotifChannel);
  } catch {
    // settings that cannot be read say nothing of it
    return true;
  }
}

/** A short look at the history; null without one, and when it cannot be read: the hook speaks all the same. */
function looked<T>(config: Config, read: (reader: Reader) => T): T | null {
  try {
    return lookAt(config.dbPath, (reader) => (reader === null ? null : read(reader)));
  } catch {
    return null;
  }
}

/** The session as this Mac has it now: its facts, null when it is gone, or undefined when that cannot be told. */
async function sessionNow(
  config: Config,
  { env, exec, now }: HookMachine,
  sessionId: string,
): Promise<SessionFacts | null | undefined> {
  try {
    // the session's own environment says where Claude Code keeps its files, when the person moved them
    const own = env.CLAUDE_CONFIG_DIR?.trim() ?? "";
    const claudeDir = isAbsolute(own) ? own : config.claudeDir;
    const look = await lookAtSessions({ claudeDir, exec, now: now(), sessionId });
    return look.told ? (look.sessions[0] ?? null) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The session once its turn has ended: looked at after 3 s, and again while it is still busy. "went on": its person began
 * another turn meanwhile.
 */
async function afterTurn(
  config: Config,
  machine: HookMachine,
  sessionId: string,
): Promise<SessionFacts | null | undefined | "went on"> {
  await machine.sleep(SETTLE_MS);
  const first = await sessionNow(config, machine, sessionId);
  let facts = first;
  for (let looks = 0; facts?.status === "busy" && looks < BUSY_LOOKS; looks++) {
    await machine.sleep(BUSY_MS);
    const next = await sessionNow(config, machine, sessionId);
    // a look that fails is no sign of an end: the next one may tell
    if (next === undefined) continue;
    if (next !== null && next.personAt !== first?.personAt) return "went on";
    facts = next;
  }
  return facts;
}

/** Waits for the person to leave the app while the question stays open. Null: they left it; else why nothing is said. */
async function leftOpen(
  config: Config,
  machine: HookMachine,
  { sessionId, statusAt }: SessionFacts,
  bundleId: string,
): Promise<string | null> {
  for (let looks = 0; looks < AT_APP_LOOKS; looks++) {
    await machine.sleep(AT_APP_MS);
    const facts = await sessionNow(config, machine, sessionId);
    if (facts === undefined) continue;
    if (facts?.status !== "waiting" || facts.statusAt !== statusAt) return "not waiting any more";
    if (!(await personAt(machine.exec, bundleId))) return null;
  }
  return "the person is there";
}

/** The display name of the folder a session works in, for one that began after the last read of the logs. */
function nameOfFolder(folder: string | undefined, config: Config, home: string): string | null {
  return folder?.startsWith("/") ? (projectNames([folder], [], config, home).get(folder) ?? null) : null;
}

/** `say`: this run speaks. `kept`: the history took the memory, so it takes the click's way back too. */
interface Claimed {
  say: boolean;
  kept: boolean;
}

/**
 * Takes the notice in the memory of the history. Without a history, with one of another format (the job brings it up to
 * date, not a hook) and with one that is held, the notice is shown rather than lost.
 */
function claim(config: Config, asked: SessionClaim, log: HookMachine["log"]): Claimed {
  if (!existsSync(config.dbPath) || looked(config, readSchemaVersion) !== SCHEMA_VERSION) {
    return { say: true, kept: false };
  }
  try {
    const store = openStore(config.dbPath);
    try {
      return { say: claimSessionNotice(store, asked), kept: true };
    } finally {
      store.close();
    }
  } catch {
    log("the history is in use, so this notice is not remembered");
    return { say: true, kept: false };
  }
}

export async function runHook(event: HookEvent, config: Config, machine: HookMachine): Promise<Outcome> {
  const { env, exec } = machine;
  const { kind, sessionId, tasks } = event;
  const startedAt = machine.now();
  const silent = (why: string): Outcome => ({ silent: why });
  if (!isPlainSessionId(sessionId)) return silent("no session");
  if (!config.sources.claudeCode.enabled) return silent("the source is off");
  const running = tasks.filter((task) => !OVER.has(task.status));
  if (kind === "done" && running.some((task) => !BESIDE.has(task.type))) return silent("a task still runs");
  if (kind === "done" && event.crons > 0) return silent("a wake-up is set");
  if (kind !== "asks") {
    const by = looked(config, (reader) => readFamilies(reader).startedBy(sessionId));
    if (by !== null && BY_ANOTHER.has(by.via)) return silent("started by another session");
  }

  // when the look fails, the notice comes without what it would have told: silence would hide that it broke
  const facts = await (kind === "asks" ? sessionNow : afterTurn)(config, machine, sessionId);
  if (facts === "went on") return silent("went on");
  if (kind === "asks") {
    if (facts !== undefined && facts?.status !== "waiting") return silent("not waiting any more");
  } else {
    if (facts === null) return silent("gone");
    if (facts !== undefined && facts.status !== "idle" && facts.status !== "shell") return silent("went on");
    if (kind === "done" && facts?.open.some((work) => work.kind === "wakeup")) {
      return silent("a wake-up is set");
    }
  }

  const pid = Number(env.CLAUDE_PID) || facts?.pid;
  const host = pid === undefined ? undefined : await hostOf(exec, pid, env);
  if (host) {
    // under tmux the notification of Claude Code does not reach the terminal unless tmux is told to pass it on
    if (!env.TMUX && claudeSpeaks(host, env)) return silent("Claude Code speaks there");
    if (await personAt(exec, host.bundleId)) {
      if (kind !== "asks" || !facts) return silent("the person is there");
      const why = await leftOpen(config, machine, facts, host.bundleId);
      if (why !== null) return silent(why);
    }
  }

  const command =
    kind === "done" && (running.some((task) => task.type === "shell") || facts?.status === "shell");
  // one "done" and one "stopped" for each prompt of the person, one question for each wait
  const since = kind === "asks" ? facts?.statusAt : facts?.personAt;
  const taken = claim(
    config,
    {
      key: since ? `${kind}:${sessionId}:${since}` : null,
      command,
      // a question marks nothing: the command the person then allows may hang, and that is still to be told
      waitKeys: kind !== "asks" && facts ? waitKeys(sessionId, facts.open) : [],
      now: startedAt,
    },
    machine.log,
  );
  if (!taken.say) return silent("said already");

  const home = env.HOME || homedir();
  const project =
    looked(config, (reader) => namesOf(reader, [{ sessionId }], config, home).get(sessionId)) ??
    nameOfFolder(env.CLAUDE_PROJECT_DIR, config, home);
  const notice =
    kind === "asks"
      ? asksNotice({ project, place: host })
      : kind === "stopped"
        ? stoppedNotice({ project, error: event.error, place: host })
        : doneNotice({
            project,
            tookMs: facts?.personAt ? Date.parse(startedAt) - Date.parse(facts.personAt) : null,
            command,
            place: host,
          });
  const run = { config, env, exec };
  let shown = true;
  try {
    await sendNotice(run, await notifyWay(run), notice, taken.kept ? host?.target : undefined);
  } catch {
    shown = false;
    machine.log("the notice could not be shown");
  }
  if (taken.kept) rememberTrouble(config.dbPath, "show", shown ? null : NOT_SHOWN, startedAt);
  return { said: notice };
}

/** The run of the hook's own process, with the real programs and clock. */
export async function speak(
  event: HookEvent,
  configPath: string | undefined,
  env: HookMachine["env"],
): Promise<void> {
  let config: Config;
  try {
    config = loadConfig({ ...(configPath === undefined ? {} : { path: configPath }), env, lenient: true });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    logLine(env, CONFIG_FAILED);
    return;
  }
  await runHook(event, config, {
    env,
    exec: realExec,
    now: () => nowIso(env),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => logLine(env, line),
  });
}
