import { join } from "node:path";

// Pure: the command `meter statusline install` puts into Claude Code's `statusLine`, and the test of whether a command is
// that one. Claude Code runs it through a shell, so every word is single-quoted (`'` becomes `'\''`).
// Two forms are ours. The plain one starts the entry. The guarded one looks first, with nothing but the shell itself, whether
// the Node and the entry are there: `if [ -x '<node>' ] && [ -f '<entry>' ]; then <plain>; fi`, with `else /bin/sh -c '<old>'`
// when it wraps a line. It is for every line of the person's own that ours wraps, which must run whatever became of meter,
// and for a settings file shared with a machine that has no meter. Older versions wrapped in the plain form and guarded the
// entry alone: those lines are still known as ours.

/** The entry's file name in the app copy. */
export const ENTRY_FILE = "statusline.js";

/** The parts of our command that vary: the node that runs it, the store beside which the spool is, the old command. */
export interface OurCommand {
  nodePath: string;
  dbPath: string;
  chain: string | null;
}

/** Our command as found in a settings file, and whether it was the guarded form. */
export interface FoundCommand extends OurCommand {
  guarded: boolean;
}

/** One shell word, whatever it holds. */
export function shellQuote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** `'<node>' '<appDir>/statusline.js' --db '<db>'`, plus ` --chain '<old command>'` when it wraps one. */
export function ourCommand(appDir: string, parts: OurCommand): string {
  const words = [
    shellQuote(parts.nodePath),
    shellQuote(join(appDir, ENTRY_FILE)),
    "--db",
    shellQuote(parts.dbPath),
  ];
  if (parts.chain !== null) words.push("--chain", shellQuote(parts.chain));
  return words.join(" ");
}

/** `if [ -x '<node>' ] && [ -f '<entry>' ]; then <run>; fi`: a line of meter's that does nothing where meter is not. */
export function guarded(nodePath: string, entry: string, run: string): string {
  return `if [ -x ${shellQuote(nodePath)} ] && [ -f ${shellQuote(entry)} ]; then ${run}; fi`;
}

const entryThere = (appDir: string): string => `[ -f ${shellQuote(join(appDir, ENTRY_FILE))} ]`;

function guardedBy(test: string, appDir: string, parts: OurCommand): string {
  const other = parts.chain === null ? "" : ` else /bin/sh -c ${shellQuote(parts.chain)};`;
  return `if ${test}; then ${ourCommand(appDir, parts)};${other} fi`;
}

/** The guarded form of `ourCommand`: without the Node or the entry it exits 0 printing nothing, or runs the line it wraps. */
export function guardedCommand(appDir: string, parts: OurCommand): string {
  return guardedBy(`[ -x ${shellQuote(parts.nodePath)} ] && ${entryThere(appDir)}`, appDir, parts);
}

/** The words of a command made only of plain and single-quoted text (`\x` outside quotes too); null for anything else. */
export function words(command: string): string[] | null {
  const found: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i] as string;
    if (char === " ") {
      if (word !== null) found.push(word);
      word = null;
    } else if (char === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1) return null;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end;
    } else if (char === "\\") {
      if (i + 1 >= command.length) return null;
      word = (word ?? "") + command[++i];
    } else if (/[A-Za-z0-9_./=-]/.test(char)) {
      word = (word ?? "") + char;
    } else return null;
  }
  if (word !== null) found.push(word);
  return found;
}

/**
 * The parts of `command` when it is ours for this `appDir` (any node, any store, with or without `--chain`, plain or
 * guarded, as this version or an older one wrote it), else null. Ours means exactly the text meter makes of those parts: a
 * command edited by hand is not ours any more.
 */
export function parseOurCommand(command: string, appDir: string): FoundCommand | null {
  const plain = parsePlain(command, appDir);
  if (plain !== null) return { ...plain, guarded: false };
  const head = `${entryThere(appDir)}; then `;
  const start = command.indexOf(head);
  if (!command.startsWith("if ") || start === -1) return null;
  const body = command.slice(start + head.length);
  // the plain command ends at a `; ` — but a quoted word inside it may hold one too: try every cut, then make the whole again
  for (let at = body.indexOf("; "); at !== -1; at = body.indexOf("; ", at + 1)) {
    const inner = parsePlain(body.slice(0, at), appDir);
    if (inner === null) continue;
    const made = [guardedCommand(appDir, inner), guardedBy(entryThere(appDir), appDir, inner)];
    if (made.includes(command)) return { ...inner, guarded: true };
  }
  return null;
}

/** The parts of the plain form of our command, else null. */
function parsePlain(command: string, appDir: string): OurCommand | null {
  const parts = words(command);
  if (parts === null || (parts.length !== 4 && parts.length !== 6)) return null;
  const [nodePath, entry, db, dbPath, chainFlag, chain] = parts as [
    string,
    string,
    string,
    string,
    string?,
    string?,
  ];
  if (entry !== join(appDir, ENTRY_FILE) || db !== "--db") return null;
  if (parts.length === 6 && chainFlag !== "--chain") return null;
  const parsed: OurCommand = { nodePath, dbPath, chain: chain ?? null };
  return ourCommand(appDir, parsed) === command ? parsed : null;
}
