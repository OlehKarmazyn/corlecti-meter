import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// The pull of a remote's Claude Code logs (config `remotes`): `rsync -a` over ssh into `<support>/remotes/<label>/`, which the
// claude-code source then reads like the local logs. Every argument goes in an argv array; no shell ever sees a config value.
// `--no-links`: a symbolic link of the remote would point at a file of this computer. The folder behind one is not copied either
// (`--copy-dirlinks` fails the whole pull on a link that points nowhere and copies a loop of links dozens of times), so the links left out are
// counted and said.
// No `--delete`: Claude Code prunes old transcripts on the remote, and the copy may keep them.

/** What a run of a program returned: its exit status (null when it was killed), and the spawn error when it did not start. */
export interface RunResult {
  status: number | null;
  /** set when the program could not be started, or was killed at the time limit (`code` `ETIMEDOUT`) */
  error?: NodeJS.ErrnoException;
  /** what the program printed */
  output?: string;
}

/** The one way a pull starts a program; tests inject a fake, so a test never reaches the network. */
export type PullRunner = (command: string, args: string[], timeoutMs: number) => RunResult;

/** A quiet rsync prints a line per file it could not take; a program that prints more than this is stopped. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export const spawnRunner: PullRunner = (command, args, timeoutMs) => {
  const result = spawnSync(command, args, {
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    ...(result.error === undefined ? {} : { error: result.error }),
  };
};

export interface RemoteSpec {
  label: string;
  ssh: string;
  claudeDir: string;
}

/** `links`: the symbolic links among what was asked for; nothing behind them was copied. */
export type PullOutcome = { ok: true; links: number } | { ok: false; reason: string };

/** ssh never asks (no password, no host key prompt) and gives up on a machine that does not answer. */
const SSH = "ssh -o BatchMode=yes -o ConnectTimeout=10";
/** rsync stops when no data moves for this many seconds */
const IO_TIMEOUT_SECONDS = 120;
/** the whole rsync call; the first pull of a large history is the long one */
const RUN_TIMEOUT_MS = 30 * 60 * 1000;

/** The folder a remote's copy lands in: `<support>/remotes/<label>/` (support = the folder of the store). */
export function remoteRoot(support: string, label: string): string {
  return join(support, "remotes", label);
}

/** The line rsync prints for a link it leaves out, with its name: only counted, never repeated. */
const LEFT_OUT = /^skipping non-regular file /gm;

/** One failure class for the one line a run prints: no path, no stderr. */
function reasonOf(result: RunResult): string {
  if (result.error?.code === "ETIMEDOUT") return "timed out";
  if (result.error?.code === "ENOENT") return "rsync not found";
  if (result.error !== undefined) return "rsync could not start";
  if (result.status === 255) return "ssh failed";
  return result.status === null ? "rsync was stopped" : `rsync exit ${result.status}`;
}

/**
 * Pull `projects/` and `history.jsonl` of the remote's Claude Code folder into `root`, in one rsync call that filters the folder
 * to those two: a remote without `history.jsonl` (or without `projects/`) is pulled without an error. A failure names its
 * class; what was already copied stays and is read.
 */
export function pullRemote(remote: RemoteSpec, root: string, run: PullRunner = spawnRunner): PullOutcome {
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    // a file where the folder goes, or a folder that may not be written: a failed pull, never a stop of the local ingest
    return { ok: false, reason: "copy folder could not be made" };
  }
  const args = [
    "-a",
    "--no-links",
    "-e",
    SSH,
    `--timeout=${IO_TIMEOUT_SECONDS}`,
    "--include=/projects/***",
    "--include=/history.jsonl",
    "--exclude=*",
    `${remote.ssh}:${remote.claudeDir}/`,
    `${root}/`,
  ];
  const result = run("rsync", args, RUN_TIMEOUT_MS);
  return result.error === undefined && result.status === 0
    ? { ok: true, links: result.output?.match(LEFT_OUT)?.length ?? 0 }
    : { ok: false, reason: reasonOf(result) };
}
