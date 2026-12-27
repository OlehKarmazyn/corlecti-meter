import { LAST_FUSES, quotesStay } from "./names.js";
import { BREAK_ONE, GREY, type Loose, TEXT3, text } from "./text.js";

// The rows that carry a click. A click is `sh -c '<fixed text>'` with the target, the verb and the words as separate
// parameters; `meter status` follows, so the menu is rewritten.

// Every click of the Display submenu carries fixed enum words only (nothing of the file goes into it): `meter menubar <verb>
// <word> [<word>]`. Without the program the rows are shown grey.
const MENUBAR_TWO =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" menubar "$2" "$3" && "$0" "$1" status\' param3="__NODE__" param4="__CLI__"';
const MENUBAR_THREE =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" menubar "$2" "$3" "$4" && "$0" "$1" status\' param3="__NODE__" param4="__CLI__"';
export const MENUBAR_CLEAR_SECOND =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" menubar second none && "$0" "$1" menubar title "$2" && "$0" "$1" status\' param3="__NODE__" param4="__CLI__"';
const CONFIG_SET =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" config set "$2" "$3" && "$0" "$1" status\' param3="__NODE__" param4="__CLI__"';
export const NOTIFY_TEST =
  'bash=/bin/sh param1=-c param2=\'"$0" "$1" notify test\' param3="__NODE__" param4="__CLI__" terminal=false';

// one click row of a menu bar submenu at the depth `dashes`; `plain`: the CLI would refuse this click (or it changes nothing), so
// the row is shown without one
export function menuRow(
  out: string[],
  programThere: boolean,
  dashes: string,
  label: string,
  on: boolean,
  words: string[],
  plain?: boolean,
  script?: string,
): void {
  const prefix = dashes + label;
  if (!programThere || plain === true) {
    out.push(prefix + GREY + (on ? " checked=true" : ""));
    return;
  }
  const params = words.map((word, index) => ` param${5 + index}=${word}`).join("");
  out.push(
    prefix +
      " | " +
      (on ? "checked=true " : "") +
      (script !== undefined ? script : words.length === 2 ? MENUBAR_TWO : MENUBAR_THREE) +
      params +
      " terminal=false refresh=true",
  );
}

export function switchRow(
  label: string,
  on: boolean,
  key: Loose,
  value: string | number,
  programThere: boolean,
): string {
  if (programThere && key !== null) {
    return (
      label +
      " | " +
      (on ? "checked=true " : "") +
      CONFIG_SET +
      " param5=" +
      key +
      " param6=" +
      value +
      " terminal=false refresh=true"
    );
  }
  return label + GREY + (on ? " checked=true" : "");
}

// switching a notice on shows a test at once: macOS asks for its permission with the first notification and drops that one
export function noticeRow(
  label: string,
  on: boolean,
  key: string,
  programThere: boolean,
  values?: (string | number)[],
): string {
  const row = switchRow(
    label,
    on,
    key,
    (values || ["true", "false"])[on ? 1 : 0] as string | number,
    programThere,
  );
  return on ? row : row.replace('"$1" status\'', '"$1" status && "$0" "$1" notify test\'');
}

// The row that opens the config file. Its path goes into a quoted parameter: it is a .json file, plain, and its first and last
// character cannot fuse with the quotes (the rule of the project rows); any other path has no row.
export function openConfig(path: Loose): string[] {
  const plain =
    typeof path === "string" &&
    /^\/[^"'\\|]+\.json$/.test(path) &&
    !BREAK_ONE.test(path) &&
    !/\p{C}/u.test(path) &&
    !LAST_FUSES.test(path) &&
    quotesStay(path);
  return plain ? [`--Open config.json | bash=/usr/bin/open param1="${path}" terminal=false`] : [];
}

// one sentence of the program about config.json, at most 120 characters of it
export function sentence(value: string): string {
  const chars = Array.from(value);
  return `--${chars.length > 120 ? `${text(chars.slice(0, 119).join(""))}\u2026` : text(value)}${TEXT3}`;
}

export function openDashboard(programThere: boolean): string {
  if (!programThere) return `Open dashboard${GREY}`;
  // the ready page opens at once; behind it the new logs are read, then the page and status.json are written from one store
  return 'Open dashboard | bash=/bin/sh param1=-c param2=\'"$0" "$1" dashboard --open --refresh\' param3="__NODE__" param4="__CLI__" terminal=false refresh=true';
}
