import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

// The questions of `meter setup`: a number, a word or Enter. A wrong answer is asked again; the end of the input is no answer.

/** The input ended at a question: nobody answered, so nothing may be changed. */
export class InputEnded extends Error {}

/** Shows `prompt` and returns the line typed, trimmed (empty for Enter alone); throws `InputEnded` when there is none. */
export type Ask = (prompt: string) => Promise<string>;

export function linesAsker(input: Readable, say: (text: string) => void): Ask & { close: () => void } {
  const lines = createInterface({ input, terminal: false });
  const next = lines[Symbol.asyncIterator]();
  const ask = async (prompt: string): Promise<string> => {
    say(`${prompt} `);
    const line = await next.next();
    if (line.done === true) {
      say("\n");
      throw new InputEnded();
    }
    return String(line.value).trim();
  };
  return Object.assign(ask, { close: () => lines.close() });
}

export interface Option {
  /** the word the flag takes */
  value: string;
  label: string;
  hint: string;
}

export interface Question {
  /** the flag that answers it, without the dashes */
  flag: "where" | "limits" | "keep-chats";
  title: string;
  text: string | null;
  options: Option[];
  /** the option Enter takes */
  suggested: string;
}

/** Asks until the answer is an option (its number or its word), or what `other` makes of the typed text. */
export async function choose(
  ask: Ask,
  say: (text: string) => void,
  question: Question,
  heading: string,
  other: (typed: string) => string | { again: string } = () => ({ again: "" }),
): Promise<string> {
  const { options, suggested } = question;
  say(`\n${heading}  ${question.title}\n`);
  if (question.text !== null) say(`${question.text}\n`);
  for (const [i, option] of options.entries()) {
    say(
      `  ${i + 1}  ${option.label}${option.value === suggested ? "  (suggested)" : ""}\n     ${option.hint}\n`,
    );
  }
  const numbers = options.map((_, i) => String(i + 1));
  const enter = options.findIndex((option) => option.value === suggested) + 1;
  const prompt = `Type ${numbers.slice(0, -1).join(", ")} or ${numbers.at(-1)}. Enter means ${enter}:`;
  for (;;) {
    const typed = (await ask(prompt)).toLowerCase();
    if (typed === "") return suggested;
    const option = options[Number(typed) - 1] ?? options.find((item) => item.value === typed);
    if (option !== undefined) return option.value;
    const made = other(typed);
    if (typeof made === "string") return made;
    say(`${made.again === "" ? `"${typed}" is not one of the answers.` : made.again}\n`);
  }
}
