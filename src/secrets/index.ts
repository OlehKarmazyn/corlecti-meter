import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { isTargetName } from "../config/schema.js";

// The only module that touches the Map key. The key comes from CORLECTI_MAP_KEY or from the login Keychain item of
// service `corlecti-meter`, one item per publish target: the account (`-a`) is the target's name, and the target
// `default` uses the user name, which is where the single-key setups of before put it. It is returned to the caller and
// never logged, never put in an error message and never in an argv we spawn (the Keychain is only asked to print it).
// Storing it is the owner's command, below: `security` prompts for the value, so the key never appears on a command line.

export const KEYCHAIN_SERVICE = "corlecti-meter";

/** The Keychain item is trusted for this binary (`-T`), so it is spawned by absolute path, never found through PATH. */
const SECURITY_BIN = "/usr/bin/security";

/**
 * What the owner runs to seat the key of the target `default` (-w last, no value: security prompts and the owner pastes
 * it). `-U` updates an item that already exists, so replacing a full-account key with one seated on a single board works.
 */
export const STORE_KEY_COMMAND = `security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a "$USER" -T /usr/bin/security -w`;

/** A key that cannot be used. The message never carries the key. */
export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyError";
  }
}

/** The same for any target: `default` keeps `"$USER"`, another target's account is its name. */
export function storeKeyCommand(account: string): string {
  if (account === "default") return STORE_KEY_COMMAND;
  if (!isTargetName(account)) {
    throw new KeyError(`"${account}" is not a target name; no command is printed for it`);
  }
  return `security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -T /usr/bin/security -w`;
}

export type Exec = (file: string, args: string[]) => Promise<{ stdout: string }>;

const execFileExec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", timeout: 10_000 }, (error, stdout) => {
      // the exit status travels with the error (and nothing the program printed): `deleteKey` reads it
      if (error) reject(Object.assign(new Error(`${file} exited with an error`), { code: error.code }));
      else resolve({ stdout });
    });
  });

/** Printable ASCII only: anything else cannot travel in an Authorization header (and a newline would inject one). */
function checked(key: string, origin: string): string {
  if (!/^[\x21-\x7e]+$/.test(key))
    throw new KeyError(`${origin}: the key has characters not allowed in a header`);
  return key;
}

/**
 * The Keychain account (`-a`) of a target: the user name (`env.USER`, else the login name) for `default`, the target's
 * name for any other. A target named like the user is refused: it would read the `default` item.
 */
function keychainAccount(target: string, env: Record<string, string | undefined>): string {
  const user = env.USER?.trim() || userInfo().username;
  if (target === "default") return user;
  if (target === user) {
    throw new KeyError(
      `target "${target}" has the name of the user, so its Keychain item would be the one of the target "default"; rename the target`,
    );
  }
  return target;
}

/**
 * The key of one target (`account` = the target's name): `CORLECTI_MAP_KEY` first, then the Keychain; null when neither
 * holds a key. A Keychain that does not answer (locked, denied, timed out) is a KeyError that names the account, never "no key"
 * and never what the program printed. With several targets the variable cannot say which one it belongs to, so it is refused (the Keychain is not
 * asked): each target then reads its own item. `targetCount` is how many targets the config has.
 */
export async function readKey(options: {
  env: Record<string, string | undefined>;
  account: string;
  targetCount?: number;
  exec?: Exec;
}): Promise<string | null> {
  const fromEnv = options.env.CORLECTI_MAP_KEY?.trim();
  if (fromEnv) {
    if ((options.targetCount ?? 1) > 1) {
      throw new KeyError(
        "CORLECTI_MAP_KEY is set but the config has several publish targets: the variable cannot say which one it belongs to; unset it, each target reads its own Keychain item",
      );
    }
    return checked(fromEnv, "CORLECTI_MAP_KEY");
  }
  const account = keychainAccount(options.account, options.env);
  const run = options.exec ?? execFileExec;
  let stdout: string;
  try {
    ({ stdout } = await run(SECURITY_BIN, [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      account,
      "-w",
    ]));
  } catch (error) {
    if (isNotFound(error)) return null;
    throw new KeyError(
      `the Keychain did not answer for account "${account}"${exitStatus(error)}, so its key could not be read; unlock the login Keychain and run this again`,
    );
  }
  const fromKeychain = stdout.trim();
  return fromKeychain === "" ? null : checked(fromKeychain, "Keychain");
}

/**
 * `security` answers 44 when the item is not there (errSecItemNotFound). Its text ("could not be found") counts only without
 * an exit status: 50 says the same of the keychain itself, and then nothing is known about the item.
 */
const NOT_FOUND_STATUS = 44;

function isNotFound(error: unknown): boolean {
  const status = (error as { code?: unknown } | null)?.code;
  if (typeof status === "number") return status === NOT_FOUND_STATUS;
  return error instanceof Error && /could not be found/i.test(error.message);
}

/** How `security` ended, for a message: its exit status when there was one (a run that timed out has none). */
function exitStatus(error: unknown): string {
  const status = (error as { code?: unknown } | null)?.code;
  return typeof status === "number" ? ` (exit status ${status})` : "";
}

/**
 * Removes the Keychain item of one target (06's uninstall). True when an item was removed, false when there was none. Any
 * other failure of `security` is a KeyError naming the account (never what the program printed): the item may still be there.
 */
export async function deleteKey(options: {
  account: string;
  env?: Record<string, string | undefined>;
  exec?: Exec;
}): Promise<boolean> {
  const account = keychainAccount(options.account, options.env ?? process.env);
  const run = options.exec ?? execFileExec;
  try {
    await run(SECURITY_BIN, ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account]);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw new KeyError(
      `security could not delete the Keychain item of account "${account}"${exitStatus(error)}`,
    );
  }
}

// The Claude Code sign-in (config `limits`): the OAuth access token Claude Code keeps in the login Keychain, read to ask the
// usage endpoint for the subscription's limit use. READ-ONLY: this module never writes, updates or refreshes that item.
// Refreshing would rotate Claude Code's refresh token and sign Claude Code out; an expired token is a state the caller
// shows ("open Claude Code", which refreshes it), never a reason to refresh here. The token is returned to the caller only;
// no error, log line or file carries it, nor anything else the item held.

/** The Keychain service of Claude Code's own sign-in item (account: the user name). */
export const CLAUDE_CODE_SERVICE = "Claude Code-credentials";

/** The sign-in could not be read. The message is one of a few fixed phrases and never carries what the item held. */
export class ClaudeCodeTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeCodeTokenError";
  }
}

export type ClaudeCodeToken = { state: "ok"; token: string } | { state: "expired" };

/** Long enough for the owner to answer the macOS "allow access" dialog the first time the launchd job reads the item. */
const CLAUDE_CODE_READ_TIMEOUT_MS = 60_000;

const execFileSlow: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", timeout: CLAUDE_CODE_READ_TIMEOUT_MS }, (error, stdout) => {
      if (error) reject(Object.assign(new Error(`${file} exited with an error`), { code: error.code }));
      else resolve({ stdout });
    });
  });

export const NOT_EXPECTED = "the Claude Code sign-in is not in the expected form";

/**
 * The access token of Claude Code's sign-in, or `expired` when its `expiresAt` (ms) is at or before `now`. A missing item,
 * a refused read or an item of another shape is a ClaudeCodeTokenError.
 */
export async function readClaudeCodeToken(options: {
  env: Record<string, string | undefined>;
  now: number;
  exec?: Exec;
}): Promise<ClaudeCodeToken> {
  const user = options.env.USER?.trim() || userInfo().username;
  const run = options.exec ?? execFileSlow;
  let stdout: string;
  try {
    ({ stdout } = await run(SECURITY_BIN, [
      "find-generic-password",
      "-s",
      CLAUDE_CODE_SERVICE,
      "-a",
      user,
      "-w",
    ]));
  } catch (error) {
    if (isNotFound(error)) throw new ClaudeCodeTokenError("no Claude Code sign-in in the Keychain");
    throw new ClaudeCodeTokenError("Keychain refused");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new ClaudeCodeTokenError(NOT_EXPECTED);
  }
  const oauth = (parsed as { claudeAiOauth?: unknown } | null)?.claudeAiOauth;
  if (typeof oauth !== "object" || oauth === null) throw new ClaudeCodeTokenError(NOT_EXPECTED);
  const { accessToken, expiresAt } = oauth as Record<string, unknown>;
  if (typeof accessToken !== "string" || !/^[\x21-\x7e]+$/.test(accessToken)) {
    throw new ClaudeCodeTokenError(NOT_EXPECTED);
  }
  if (expiresAt !== undefined && expiresAt !== null && typeof expiresAt !== "number") {
    throw new ClaudeCodeTokenError(NOT_EXPECTED);
  }
  if (typeof expiresAt === "number" && expiresAt <= options.now) return { state: "expired" };
  return { state: "ok", token: accessToken };
}
