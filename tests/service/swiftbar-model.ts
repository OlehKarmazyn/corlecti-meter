// A port of how SwiftBar 2.1.1 reads a plugin line that has `bash=`: `MenuLineParameters.getParams`, the `paramN` ordering,
// `String.escaped` and `quoteIfNeeded` (the command it hands to the shell). The one thing that matters for a project name
// is that SwiftBar walks the line as Swift `Character`s, i.e. grapheme clusters: a combining or zero-width character right after
// the opening quote of `param7="…"` fuses with the quote, so the quote is no longer a quote. Intl.Segmenter does the same walk.
// Checked against SwiftBar's own parser (a harness built from its source) over every assigned code point in three positions of
// a name: the same set of names breaks (the first code point of a name, the last one, none in the middle).

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const characters = (text: string): string[] => Array.from(segmenter.segment(text), (part) => part.segment);

const blank = (character: string): boolean => character === " " || character === "\t";

/** `getParams`: key=value words after the first `|`, a value in quotes may hold blanks. */
export function getParams(line: string): Map<string, string> {
  const params = new Map<string, string>();
  const chars = characters(line);
  let at = 0;
  while (at < chars.length) {
    while (at < chars.length && blank(chars[at] as string)) at++;
    if (at >= chars.length) break;
    const keyStart = at;
    while (at < chars.length && chars[at] !== "=") at++;
    if (at >= chars.length || chars[at] !== "=") break;
    const key = chars
      .slice(keyStart, at)
      .join("")
      .replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, "")
      .toLowerCase();
    at++;
    while (at < chars.length && blank(chars[at] as string)) at++;
    let value = "";
    if (at < chars.length && (chars[at] === '"' || chars[at] === "'")) {
      const quote = chars[at];
      at++;
      let escaped = false;
      while (at < chars.length) {
        const c = chars[at] as string;
        if (escaped) {
          value += `\\${c}`;
          escaped = false;
        } else if (c === "\\") {
          escaped = true;
        } else if (c === quote) {
          at++;
          break;
        } else {
          value += c;
        }
        at++;
      }
    } else {
      const valueStart = at;
      while (at < chars.length && !blank(chars[at] as string)) at++;
      value = chars.slice(valueStart, at).join("");
    }
    params.set(key, value);
  }
  return params;
}

export interface Click {
  title: string;
  params: Map<string, string>;
  /** `bash=` or `shell=` */
  bash: string;
  /** the `paramN` values in numeric order */
  args: string[];
}

/** The click a line carries, or null when it has no `bash=`/`shell=`. */
export function clickOf(line: string): Click | null {
  const bar = line.indexOf("|");
  if (bar < 0) return null;
  const params = getParams(line.slice(bar + 1).replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, ""));
  const bash = params.get("bash") ?? params.get("shell");
  if (bash === undefined) return null;
  const args = [...params.keys()]
    .filter((key) => key.startsWith("param"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((key) => params.get(key) as string);
  return { title: line.slice(0, bar).trimEnd(), params, bash, args };
}

const SPECIAL = " \t\n\"'`$\\|&;()<>[]*?{}!^~#%";
const OPERATORS = ["&&", "||", ";", "|", "<", ">"];

function enclosedInQuotes(text: string): boolean {
  if (text.length < 2 || !text.startsWith("'") || !text.endsWith("'")) return false;
  let at = 1;
  while (at < text.length) {
    while (at < text.length && text[at] !== "'") at++;
    if (at >= text.length) return false;
    if (at + 1 === text.length) return true;
    if (!text.slice(at).startsWith("'\\''")) return false;
    at += 4;
  }
  return false;
}

function quoteIfNeeded(text: string): string {
  if (OPERATORS.includes(text) || ![...text].some((c) => SPECIAL.includes(c))) return text;
  return enclosedInQuotes(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/** The text SwiftBar hands to `zsh -c`: the program, then every `paramN` quoted for the shell. */
export function shellCommand(click: Click): string {
  const program = click.bash.includes(" ") ? `'${click.bash}'` : click.bash;
  return `${program} ${click.args.map(quoteIfNeeded).join(" ")}`;
}
