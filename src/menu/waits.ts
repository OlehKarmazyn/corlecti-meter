import { GREY, hasWord, type Loose, shownName } from "./text.js";
import { clockText } from "./times.js";

// The sessions of Claude Code that waited for long when the file was written (status.json `waiting`), in the file's order: the
// certain ones first, then the longest. Of a background command it is never said that the session waits: it may be a server.
// A row with a kind this menu does not know, or without a readable time, is left out.

const WAIT_ROWS = 5;
const WAIT_WORDS: Record<string, string> = {
  command: "a command",
  tool: "a tool",
  background_command: "a background command still runs",
};
function readable(iso: Loose): boolean {
  return typeof iso === "string" && !Number.isNaN(new Date(iso).getTime());
}

export function waitRows(waiting: Loose, zone: Loose, now: Date): string[] {
  const sessions: Loose[] =
    waiting !== null && typeof waiting === "object" && Array.isArray(waiting.sessions)
      ? waiting.sessions
      : [];
  const rows: string[] = [];
  sessions.forEach((wait) => {
    if (wait === null || typeof wait !== "object") return;
    const name =
      typeof wait.project === "string" && wait.project !== "" ? shownName(wait.project) : "A session";
    if (wait.kind === "wakeup") {
      if (readable(wait.until))
        rows.push(`Waiting until ${clockText(wait.until, zone, now)}: ${name}${GREY}`);
    } else if (typeof wait.kind === "string" && hasWord(WAIT_WORDS, wait.kind) && readable(wait.since)) {
      rows.push(
        (wait.kind === "background_command" ? "Quiet" : "Waiting") +
          " since " +
          clockText(wait.since, zone, now) +
          ": " +
          name +
          ", " +
          WAIT_WORDS[wait.kind] +
          GREY,
      );
    }
  });
  return rows.length <= WAIT_ROWS
    ? rows
    : rows.slice(0, WAIT_ROWS).concat(`and ${rows.length - WAIT_ROWS} more${GREY}`);
}
