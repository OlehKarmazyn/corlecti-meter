import { BREAK_ONE, type Loose } from "./text.js";

// Whether a project row may carry a click. The name goes into the line as param7="<name>", so it must be data for SwiftBar's own
// parser as well as for the shell. SwiftBar walks the line as grapheme clusters (Swift Characters): a combining or zero-width
// character right after the opening quote fuses with it and the rest of the name is read as more parameters; a "prepend"
// character at the end fuses with the closing quote. So the first and the last character are held to a short list and
// the platform's own segmentation has the last word. Any = would let a name form a parameter at all. A name that could read
// as shell, as a parameter separator or as a flag, or is a bare shell operator (SwiftBar leaves those unquoted), gets no click.
const FIRST_FUSES = /^[\p{M}\p{Z}\p{C}\p{Grapheme_Extend}\p{Emoji_Modifier}\u0E33\u0EB3]/u;
export const LAST_FUSES =
  /[\p{C}\u0D4E\u{111C2}\u{111C3}\u{113D1}\u{1193F}\u{11941}\u{11A3A}\u{11A84}-\u{11A89}\u{11D46}\u{11F02}]$/u;
const OPERATORS = ["&&", "||", ";", "<", ">"];
const SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function segments(of: Intl.Segmenter, value: string): string[] {
  return Array.from(of.segment(value), (part) => part.segment);
}

// the quotes around the name stay quotes: the platform reads them as characters of their own
export function quotesStay(name: string): boolean {
  if (SEGMENTER === null) return false;
  const around = segments(SEGMENTER, `"${name}" `);
  return (
    around.length === segments(SEGMENTER, name).length + 3 &&
    around[0] === '"' &&
    around[around.length - 2] === '"' &&
    around[around.length - 1] === " "
  );
}

export function clickable(name: Loose): boolean {
  if (typeof name !== "string" || name === "" || name.charAt(0) === "-") return false;
  if (/["'\\|=]/.test(name) || BREAK_ONE.test(name)) return false;
  if (FIRST_FUSES.test(name) || LAST_FUSES.test(name) || OPERATORS.indexOf(name) >= 0) return false;
  return quotesStay(name);
}
