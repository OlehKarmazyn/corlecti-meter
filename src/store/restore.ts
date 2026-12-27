import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { endFailure, prove, stampOf, storeContents } from "./backup.js";

// Puts a copy in the place of the history, for `meter restore`. A person started it; nothing else calls it. Every file that is
// there keeps its bytes under some name, whatever happens and at whatever step the run is killed, and the store has its name back
// only when the copy is whole and nothing of the old history lies beside it.

/** What a run does step by step, injectable for tests. */
export interface RestoreSeams {
  /** copies a file to a name that is free */
  copy?: (from: string, to: string) => void;
  /** told after each step */
  step?: (name: string) => void;
}

/** The copy is not in place, although files were moved. */
export class PutBackError extends Error {
  /** where the files that were moved are now */
  readonly aside: string[];
  constructor(cause: unknown, aside: string[]) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "PutBackError";
    this.aside = aside;
  }
}

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Never over a file that is there; a clone where the disk can make one, which takes no time and no space. */
const copyTo = (from: string, to: string): void =>
  copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);

function flush(path: string): void {
  const file = openSync(path, "r");
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/**
 * Tells whether the files of the history are the same as at an earlier look: a run that wrote in between changes it. A `-wal` of 0
 * bytes counts as none: a mere look at a damaged store leaves one.
 */
export function fingerprint(dbPath: string): string {
  return ["", "-wal"]
    .map((end) => {
      const found = statSync(dbPath + end, { throwIfNoEntry: false });
      return found === undefined || (end === "-wal" && found.size === 0)
        ? "-"
        : `${found.ino} ${found.size} ${found.mtimeMs}`;
    })
    .join(" / ");
}

/** `<db>.old-<stamp>`, a second later as long as one of the names made from it is taken. */
export function asideName(dbPath: string, now: string): string {
  for (let at = Date.parse(now); ; at += 1000) {
    const old = `${dbPath}.old-${stampOf(new Date(at).toISOString())}`;
    if (!["", "-wal", "-shm", "-new"].some((end) => isThere(old + end))) return old;
  }
}

/**
 * The `-wal` that a run which was killed had already kept beside the old store: the same bytes. The one that still lies at the
 * place of the store belongs there, and under any other name the old history would lose its last writes.
 */
function keptTwin(dbPath: string): string | null {
  const wal = `${dbPath}-wal`;
  const size = statSync(wal).size;
  if (size === 0) return null;
  const dir = dirname(dbPath);
  const start = `${basename(dbPath)}.old-`;
  const same = readdirSync(dir)
    .filter((name) => name.startsWith(start) && name.endsWith("-wal"))
    .map((name) => join(dir, name))
    .find((path) => statSync(path).size === size && readFileSync(path).equals(readFileSync(wal)));
  return same ?? null;
}

/**
 * Puts the copy at `from` in the place of the store. Call it under the instance lock. The answer: where the files that were there
 * are now. Before the copy is proven nothing is moved, and a failure until then throws its reason as it is; a later one throws
 * `PutBackError`, and the next call goes on from any state.
 */
export function putBack(dbPath: string, from: string, now: string, seams: RestoreSeams = {}): string[] {
  const step = seams.step ?? (() => {});
  const [wal, shm, next] = [`${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}.new`];
  const old = asideName(dbPath, now);
  const aside: string[] = [];
  const move = (path: string, to: string): void => {
    renameSync(path, to);
    if (!aside.includes(to)) aside.push(to);
  };
  const contents = storeContents(from);
  if (contents === null) throw new Error(`there is no history in ${from}`);
  // left by a run that was killed, or not Meter's at all
  if (isThere(next)) move(next, `${old}-new`);
  try {
    (seams.copy ?? copyTo)(from, next);
    chmodSync(next, 0o600);
    step("copied");
    prove(next, contents);
    flush(next);
    step("proven");
    if (isThere(dbPath)) {
      // the store and its `-wal` cannot be moved in one step, so the `-wal` is kept by a copy before the store goes
      if (isThere(wal)) {
        try {
          copyTo(wal, `${old}-wal`);
          flush(`${old}-wal`);
        } catch (error) {
          // half of it; the whole one still lies beside the store
          rmSync(`${old}-wal`, { force: true });
          throw error;
        }
        step("wal kept");
      }
      move(dbPath, old);
      flush(dirname(dbPath));
      step("store aside");
      if (isThere(wal)) move(wal, `${old}-wal`);
    } else if (isThere(wal)) move(wal, keptTwin(dbPath) ?? `${old}-wal`);
    step("wal aside");
    if (isThere(shm)) move(shm, `${old}-shm`);
    step("shm aside");
    if ([dbPath, wal, shm].some(isThere)) throw new Error("another program has the history open");
    renameSync(next, dbPath);
    flush(dirname(dbPath));
  } catch (error) {
    // this run made it, and the copy it was made from is still there
    rmSync(next, { force: true });
    throw aside.length === 0 ? error : new PutBackError(error, aside);
  }
  step("in place");
  endFailure(dbPath);
  return aside;
}
