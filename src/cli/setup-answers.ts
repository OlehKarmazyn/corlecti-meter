import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigError } from "../config/index.js";
import { resolvePath } from "../config/schema.js";
import { blockedFolder } from "../service/guard.js";
import { MAX_KEEP_DAYS } from "../service/keep-chats.js";
import { type Ask, choose, type Question } from "./ask.js";
import type { CommandContext, FlagKind } from "./index.js";
import type { Answers } from "./setup-plan.js";

// The answers of `meter setup`: from flags, from a person, or (only to show what would happen) the suggested ones.

export const ANSWER_FLAGS: Record<string, FlagKind> = {
  where: "string",
  dir: "string",
  limits: "string",
  notify: "string",
  "keep-chats": "string",
  job: "string",
  "menu-bar": "string",
};

/** What the flags say; a key that is not there was not answered. */
export type Given = Partial<Omit<Answers, "board">>;

/** Used when nobody was asked: the name a board gets, and plan limits stay on this Mac. */
const BOARD: Answers["board"] = { name: "AI Usage", limits: false };

/** The folder as an absolute path; throws a ConfigError with a sentence for the person who typed it. */
function folderOf(typed: string, home: string): string {
  let dir: string;
  try {
    dir = resolve(resolvePath(typed, home, "the folder"));
  } catch {
    throw new ConfigError(`"${typed}" is not a full path: start it with / or ~/`);
  }
  const blocked = blockedFolder(dir, home);
  if (blocked !== null) {
    throw new ConfigError(`macOS keeps background jobs out of ${blocked}: choose another folder`);
  }
  if (existsSync(dir) && !statSync(dir).isDirectory())
    throw new ConfigError(`${dir} is a file, not a folder`);
  return dir;
}

/** A number of days as typed; null when it is not one Claude Code takes and meter writes. */
function daysOf(typed: string): number | null {
  const days = /^\d{1,4}$/.test(typed) ? Number(typed) : 0;
  return days >= 1 && days <= MAX_KEEP_DAYS ? days : null;
}

/** Reads the answer flags; throws a ConfigError (exit 2) for a value that is none of the answers. */
export function givenAnswers(flags: CommandContext["flags"], home: string): Given {
  const word = (name: string, words: string[]): string | undefined => {
    const value = flags[name];
    if (value === undefined) return undefined;
    if (!words.includes(String(value))) {
      throw new ConfigError(`setup: --${name} takes ${words.join(" or ")}, not "${value}"`);
    }
    return String(value);
  };
  const given: Given = {};
  const where = word("where", ["mac", "folder", "map"]) as Answers["where"] | undefined;
  if (where !== undefined) given.where = where;
  if (typeof flags.dir === "string") {
    if (where !== "folder") throw new ConfigError("setup: --dir goes with --where folder");
    given.dir = folderOf(flags.dir, home);
  }
  for (const [name, key] of [
    ["limits", "limits"],
    ["notify", "notify"],
    ["job", "job"],
    ["menu-bar", "menuBar"],
  ] as const) {
    const said = word(name, ["yes", "no"]);
    if (said !== undefined) given[key] = said === "yes";
  }
  const keep = flags["keep-chats"];
  if (keep !== undefined) {
    const days = daysOf(String(keep));
    if (keep !== "leave" && days === null) {
      throw new ConfigError(
        `setup: --keep-chats takes leave or a number of days from 1 to ${MAX_KEEP_DAYS}, not "${keep}"`,
      );
    }
    given.keepChats = days;
  }
  return given;
}

/** The flags still to be given before `--yes` may apply without a question. */
export function missingFlags(given: Given): string[] {
  const missing = [];
  if (given.where === undefined) missing.push("--where mac|folder|map");
  if (given.where === "folder" && given.dir === undefined) missing.push("--dir <path>");
  if (given.limits === undefined) missing.push("--limits yes|no");
  if (given.notify === undefined) missing.push("--notify yes|no");
  if (given.keepChats === undefined) missing.push("--keep-chats leave|<days>");
  if (given.job === undefined) missing.push("--job yes|no");
  if (given.menuBar === undefined) missing.push("--menu-bar yes|no");
  return missing;
}

/** The answers without asking anybody: what was given, and for the rest the suggested one. */
export function suggestedAnswers(given: Given): Answers {
  return {
    where: "mac",
    dir: null,
    limits: true,
    notify: true,
    keepChats: null,
    job: true,
    menuBar: true,
    board: BOARD,
    ...given,
  };
}

/** Asks what the flags left open: the questions of this Mac, and what an answer needs besides. */
export async function askAnswers(
  ask: Ask,
  say: (text: string) => void,
  questions: Question[],
  given: Given,
  keptNow: number | null,
  home: string,
): Promise<Answers> {
  const answers = suggestedAnswers(given);
  const open = questions.filter(
    ({ flag }) => given[flag === "keep-chats" ? "keepChats" : flag] === undefined,
  );
  for (const [i, question] of open.entries()) {
    const heading = `${i + 1} of ${open.length}`;
    if (question.flag === "where") {
      answers.where = (await choose(ask, say, question, heading)) as Answers["where"];
    } else if (question.flag === "limits") {
      answers.limits = (await choose(ask, say, question, heading)) === "yes";
    } else {
      const said = await choose(ask, say, question, heading, (typed) => {
        const days = daysOf(typed);
        if (days === null) return { again: `"${typed}" is not a number of days from 1 to ${MAX_KEEP_DAYS}.` };
        return keptNow !== null && days < keptNow
          ? { again: `Chats are kept for ${keptNow} days now, and Meter never shortens that.` }
          : String(days);
      });
      answers.keepChats = said === "leave" || Number(said) === keptNow ? null : Number(said);
    }
    if (question.flag !== "where") continue;
    if (answers.where === "folder") answers.dir = await askFolder(ask, say, home);
    if (answers.where === "map") answers.board = await askBoard(ask, say);
  }
  if (answers.where === "folder" && answers.dir === null) answers.dir = await askFolder(ask, say, home);
  return answers;
}

async function askFolder(ask: Ask, say: (text: string) => void, home: string): Promise<string> {
  for (;;) {
    const typed = await ask("Which folder? For example ~/meter-figures:");
    if (typed === "") continue;
    try {
      return folderOf(typed, home);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      say(`${error.message}\n`);
    }
  }
}

async function askBoard(ask: Ask, say: (text: string) => void): Promise<Answers["board"]> {
  const name = (await ask(`A name for the board? Enter means ${BOARD.name}:`)) || BOARD.name;
  return { name, limits: await askYesNo(ask, say, "Send plan limits to that board too? y or n:") };
}

export async function askYesNo(ask: Ask, say: (text: string) => void, prompt: string): Promise<boolean> {
  for (;;) {
    const typed = (await ask(prompt)).toLowerCase();
    if (typed === "y" || typed === "yes") return true;
    if (typed === "n" || typed === "no") return false;
    say("Type y or n.\n");
  }
}
