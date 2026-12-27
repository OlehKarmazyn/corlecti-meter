// Sets or removes ONE top-level key of a JSON text, or adds, removes or replaces one part deeper in it, and leaves every
// other byte as it was: the file is somebody's own (Claude Code's settings), with its own indent, line ends and order. The
// caller has parsed the text already, so it is a valid JSON object; the scan below only finds where its parts start and end.

/** A member of an object, or an element of a list (no key). */
interface Part {
  key: string | null;
  /** from the opening quote of the key, or the first byte of the element, to the end of the value */
  start: number;
  valueStart: number;
  end: number;
}

/** An object or a list: where its two brackets are, and what is between them. */
interface Box {
  open: number;
  close: number;
  parts: Part[];
}

/** The way to a part: keys of objects, places in lists. */
export type Path = (string | number)[];

/** The index just after the string that opens at `at`. */
function afterString(raw: string, at: number): number {
  let i = at + 1;
  while (raw[i] !== '"') i += raw[i] === "\\" ? 2 : 1;
  return i + 1;
}

/** The index just after the value that starts at `at`. */
function afterValue(raw: string, at: number): number {
  let i = at;
  let depth = 0;
  while (depth > 0 || !/[\s,}\]]/.test(raw[i] as string)) {
    const char = raw[i] as string;
    if (char === '"') {
      i = afterString(raw, i);
      continue;
    }
    if (char === "{" || char === "[") depth++;
    if (char === "}" || char === "]") depth--;
    i++;
  }
  return i;
}

/** The object or list that opens at `open`. */
function boxAt(raw: string, open: number): Box {
  const object = raw[open] === "{";
  const parts: Part[] = [];
  let i = open + 1;
  for (;;) {
    while (/[\s,]/.test(raw[i] as string)) i++;
    if (raw[i] === "}" || raw[i] === "]") return { open, close: i, parts };
    const start = i;
    let key: string | null = null;
    if (object) {
      i = afterString(raw, i);
      key = JSON.parse(raw.slice(start, i)) as string;
      while (/[\s:]/.test(raw[i] as string)) i++;
    }
    const valueStart = i;
    i = afterValue(raw, i);
    parts.push({ key, start, valueStart, end: i });
  }
}

/** The outer object. */
const rootOf = (raw: string): Box => boxAt(raw, raw.indexOf("{"));

/** Where in `box` the step leads; -1: nowhere. A key named twice is not guessed at. */
function placeOf(box: Box, step: string | number): number {
  if (typeof step === "number") return step < box.parts.length ? step : -1;
  const places = box.parts.flatMap((part, i) => (part.key === step ? [i] : []));
  if (places.length > 1) throw new Error(`the file names "${step}" twice`);
  return places[0] ?? -1;
}

/** The box that holds the last step of `path`, and the place in it. */
function find(raw: string, path: Path): { box: Box; index: number } {
  let box = rootOf(raw);
  for (let i = 0; ; i++) {
    const index = placeOf(box, path[i] as string | number);
    if (index === -1) throw new Error(`the file has no "${path[i]}" where one is expected`);
    if (i === path.length - 1) return { box, index };
    box = boxAt(raw, (box.parts[index] as Part).valueStart);
  }
}

/** Whether the outer object of `raw` names `key` more than once: JSON takes the last, and a writer would have to guess. */
export const namesTwice = (raw: string, key: string): boolean =>
  rootOf(raw).parts.filter((part) => part.key === key).length > 1;

const eolOf = (raw: string): string => (raw.includes("\r\n") ? "\r\n" : "\n");

/** `value` as text: on lines of its own behind `indent`, `step` per level; all on one line without `lines`. */
function textOf(value: unknown, lines: boolean, indent: string, step: string, eol: string): string {
  return lines
    ? JSON.stringify(value, null, step).replaceAll("\n", `${eol}${indent}`)
    : JSON.stringify(value);
}

/** The indent of one level, as the outer object shows it. */
function stepOf(raw: string): string {
  const { open, parts } = rootOf(raw);
  const gap = parts[0] === undefined ? "" : raw.slice(open + 1, parts[0].start);
  return gap.includes("\n") ? gap.slice(gap.lastIndexOf("\n") + 1) : "  ";
}

/** `raw` with one more part at the end of `box`, laid out as its neighbours are. */
function append(raw: string, box: Box, key: string | null, value: unknown): string {
  const { open, close, parts } = box;
  const eol = eolOf(raw);
  const first = parts[0];
  let lines: boolean;
  let indent: string;
  let step: string;
  if (first !== undefined) {
    // the white space before the first part says how the box is laid out: on lines of its own, or all on one
    const gap = raw.slice(open + 1, first.start);
    lines = gap.includes("\n");
    indent = lines ? gap.slice(gap.lastIndexOf("\n") + 1) : "";
    step = open === raw.indexOf("{") ? indent : stepOf(raw);
  } else {
    // an empty box says nothing: the file does, and a file that is `{}` and no more gets lines
    lines = /^\{\s*\}$/.test(raw.trim()) || raw.trim().includes("\n");
    step = stepOf(raw);
    const line = raw.slice(raw.lastIndexOf("\n", open) + 1);
    indent = `${/^[ \t]*/.exec(line)?.[0] ?? ""}${step}`;
  }
  const colon = lines ? ": " : ":";
  const member = `${key === null ? "" : `${JSON.stringify(key)}${colon}`}${textOf(value, lines, indent, step, eol)}`;
  const last = parts.at(-1);
  if (last !== undefined) {
    return `${raw.slice(0, last.end)},${lines ? `${eol}${indent}` : ""}${member}${raw.slice(last.end)}`;
  }
  const inside = lines
    ? `${eol}${indent}${member}${eol}${indent.slice(0, -step.length || undefined)}`
    : member;
  return `${raw.slice(0, open + 1)}${inside}${raw.slice(close)}`;
}

/** `raw` without the part at `index` of `box`; the last one leaves the two brackets alone. */
function cut(raw: string, box: Box, index: number): string {
  const at = box.parts[index] as Part;
  const next = box.parts[index + 1];
  if (next !== undefined) return raw.slice(0, at.start) + raw.slice(next.start);
  const before = box.parts[index - 1];
  if (before !== undefined) return raw.slice(0, before.end) + raw.slice(at.end);
  return raw.slice(0, box.open + 1) + raw.slice(box.close);
}

/** `raw` with `key` set to `value` (undefined removes it): in its place when it is there, else after the last member. */
export function setKey(raw: string, key: string, value: unknown): string {
  if (namesTwice(raw, key)) throw new Error(`the file names "${key}" twice`);
  const box = rootOf(raw);
  const index = placeOf(box, key);
  if (value === undefined) return index === -1 ? raw : cut(raw, box, index);
  if (index === -1) return append(raw, box, key, value);
  const at = box.parts[index] as Part;
  // the white space before the first member says whether a value here takes lines of its own
  const gap = raw.slice(box.open + 1, (box.parts[0] as Part).start);
  const lines = gap.includes("\n");
  const indent = lines ? gap.slice(gap.lastIndexOf("\n") + 1) : "";
  return raw.slice(0, at.valueStart) + textOf(value, lines, indent, indent, eolOf(raw)) + raw.slice(at.end);
}

/**
 * `raw` with `element` at the end of the list at `path`; an object or the list that is missing on the way is made. Throws
 * when a value on the way is of another shape.
 */
export function addElement(raw: string, path: string[], element: unknown): string {
  let box = rootOf(raw);
  for (const [i, key] of path.entries()) {
    const index = placeOf(box, key);
    if (index === -1) {
      const value = path.slice(i + 1).reduceRight<unknown>((inner, name) => ({ [name]: inner }), [element]);
      return append(raw, box, key, value);
    }
    const open = (box.parts[index] as Part).valueStart;
    const list = i === path.length - 1;
    if (raw[open] !== (list ? "[" : "{")) throw new Error(`"${key}" is not ${list ? "a list" : "an object"}`);
    box = boxAt(raw, open);
  }
  return append(raw, box, null, element);
}

/** `raw` without the member or element at `path`. */
export function removePart(raw: string, path: Path): string {
  const { box, index } = find(raw, path);
  return cut(raw, box, index);
}

/** `raw` with another value, on one line, at `path`. */
export function setAt(raw: string, path: Path, value: unknown): string {
  const { box, index } = find(raw, path);
  const at = box.parts[index] as Part;
  return raw.slice(0, at.valueStart) + JSON.stringify(value) + raw.slice(at.end);
}
