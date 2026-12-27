import { closeSync, readSync } from "node:fs";
import { openPlain } from "./plain-file.js";

const CHUNK_BYTES = 1 << 20;

/**
 * Calls `fn` with every line of a file (without the newline), reading 1 MB at a time so a multi-hundred-megabyte
 * transcript is never one string. A last line without a newline is delivered too.
 */
export function forEachLine(path: string, fn: (line: string) => void): void {
  const fd = openPlain(path);
  if (fd === null) throw new Error(`${path} is no regular file`);
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    let carry: Buffer[] = [];
    for (;;) {
      const read = readSync(fd, chunk, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      const view = chunk.subarray(0, read);
      let start = 0;
      for (;;) {
        const newline = view.indexOf(0x0a, start);
        if (newline === -1) break;
        const piece = view.subarray(start, newline);
        fn((carry.length === 0 ? piece : Buffer.concat([...carry, piece])).toString("utf8"));
        carry = [];
        start = newline + 1;
      }
      if (start < read) carry.push(Buffer.from(view.subarray(start)));
    }
    if (carry.length > 0) fn(Buffer.concat(carry).toString("utf8"));
  } finally {
    closeSync(fd);
  }
}
