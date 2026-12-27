import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";

// Files whose place somebody else chose: a cloned repository, a path in a transcript. At such a place there can be a pipe or a
// device, and opening or reading one may never return. So only a regular file is opened, without waiting, and the open file is
// asked once more what it is, in case it was swapped in between.

const { O_RDONLY, O_NONBLOCK, O_NOCTTY } = constants;

/** An open regular file, or null for anything else that is there; throws as `openSync` does. The caller closes it. */
export function openPlain(path: string): number | null {
  if (!statSync(path).isFile()) return null;
  const fd = openSync(path, O_RDONLY | O_NONBLOCK | O_NOCTTY);
  try {
    if (fstatSync(fd).isFile()) return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  closeSync(fd);
  return null;
}

/** The files of git that are read here hold one line, or a few settings. */
export const SMALL_BYTES = 64 * 1024;

/** The text of a regular file of at most 64 KB, null for anything else that is there; throws as `openSync` does. */
export function readSmall(path: string): string | null {
  const fd = openPlain(path);
  if (fd === null) return null;
  try {
    // one byte more than allowed: a file that grew since is seen too
    const buffer = Buffer.alloc(SMALL_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    return length > SMALL_BYTES ? null : buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}
