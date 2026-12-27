import { closeSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";

/** The name of the single-instance lock every writing command takes. */
export const INSTANCE_LOCK = "meter";

export class LockHeldError extends Error {
  constructor(name: string) {
    super(`lock "${name}" is held by a running process`);
    this.name = "LockHeldError";
  }
}

function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** The file of the lock `name` in `dir` (the menu bar reads the instance lock to say a sync is running). */
export function lockPath(dir: string, name: string): string {
  return join(dir, `${name}.lock`);
}

// A PID alone is not an identity: after a reboot (or a killed run whose PID was reused) any live process can carry
// it. The lock therefore holds `<pid> <boot minute>`; a different boot means stale. The minute is rounded and
// compared with a tolerance, because the clock can step; a file without a boot minute is judged by its PID only.
const BOOT_TOLERANCE_MINUTES = 2;

function bootMinute(): number {
  return Math.round((Date.now() / 1000 - uptime()) / 60);
}

function ownerToken(): string {
  return `${process.pid} ${bootMinute()}`;
}

/** Missing file: null. Live owner from this boot: true. Dead PID, other boot, empty or unparsable file: false (stale). */
function ownerAlive(path: string): boolean | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const match = /^(\d+)(?: (\d+))?$/.exec(raw.trim());
  if (match === null) return false;
  const pid = Number(match[1]);
  if (pid <= 0) return false;
  if (match[2] !== undefined && Math.abs(Number(match[2]) - bootMinute()) > BOOT_TOLERANCE_MINUTES)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else - still alive.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function lockState(dir: string, name: string): "free" | "held" {
  return ownerAlive(lockPath(dir, name)) === true ? "held" : "free";
}

/** Create `<dir>/<fileName>` atomically with our owner token already inside (write a temp file, then hard-link it). */
function createExclusive(dir: string, fileName: string): boolean {
  const path = join(dir, fileName);
  const temp = join(dir, `${fileName}.${process.pid}.tmp`);
  const fd = openSync(temp, "w");
  try {
    writeSync(fd, ownerToken());
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(temp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    unlinkSync(temp);
  }
}

/**
 * Remove a stale lock and create ours. Only one process at a time may do this: it must first hold the takeover
 * guard (`<name>.lock.takeover`, created exclusively), so no one ever unlinks a lock another process just
 * created. A loser throws LockHeldError. Under the guard the lock is re-read: only a lock that is still stale
 * is removed.
 */
function takeOver(dir: string, name: string): void {
  const lock = `${name}.lock`;
  const guard = `${lock}.takeover`;
  if (!createExclusive(dir, guard)) {
    if (ownerAlive(join(dir, guard)) !== false) throw new LockHeldError(name);
    // The previous guard holder died inside this few-microsecond window: clear its guard and try once.
    removeFile(join(dir, guard));
    if (!createExclusive(dir, guard)) throw new LockHeldError(name);
  }
  try {
    const state = ownerAlive(join(dir, lock));
    if (state === true) throw new LockHeldError(name);
    if (state === false) removeFile(join(dir, lock));
    if (!createExclusive(dir, lock)) throw new LockHeldError(name);
  } finally {
    removeFile(join(dir, guard));
  }
}

/** Run `fn` while holding `<dir>/<name>.lock` (the directory is created if missing). A live holder fails closed at once. */
export async function withLock<T>(
  name: string,
  fn: () => T | Promise<T>,
  options: { dir: string },
): Promise<T> {
  const { dir } = options;
  mkdirSync(dir, { recursive: true });
  if (!createExclusive(dir, `${name}.lock`)) {
    if (ownerAlive(lockPath(dir, name)) === true) throw new LockHeldError(name);
    takeOver(dir, name);
  }
  try {
    return await fn();
  } finally {
    removeFile(lockPath(dir, name));
  }
}
