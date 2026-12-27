import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The programs that run outside Node, joined from compiled files into one text with no bundler and no generated file: the
// browser script of the dashboard (`web/*.js` in one function body, so the local page and the artifact run the same code) and
// the menu bar's program (`menu/*.js`, put into the plugin by `renderPlugin`). Both take the rules they share from `rules/`.
// Node-side; neither program imports it.
// The rules of these folders, enforced here: a file imports only `./<name>.js` by name (`import { a, b } from "./x.js"`), or,
// from `web/` and `menu/`, a file of `rules/` the same way; it declares each top-level name once across the joined files, and
// uses neither `require(`, `node:` nor a namespace or renamed import.

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*"([^"]*)";?\s*$/;
const SAME_FOLDER = /^\.\/([A-Za-z0-9_-]+)\.js$/;
const FILE_NAME = /^([A-Za-z0-9_-]+)\.js$/;
const DECLARED = /^(?:export\s+)?(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;

const TOP_DECLARATION = /^(?:export\s+)?(?:const|let|var)\b/;
const DESTRUCTURING = /^(?:export\s+)?(?:const|let|var)\s*[[{]/;

/** A comma outside every bracket and string of the line: a declaration of a second name (`const a = 1, b = 2`). */
function hasTopLevelComma(line: string): boolean {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote !== "") {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "/" && line.charAt(i + 1) === "/") return false;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) return true;
  }
  return false;
}

interface Unit {
  /** the file's name, with `rules/` before it for a shared rule */
  name: string;
  text: string;
  imports: string[];
}

interface Folder {
  /** `web`, `menu` or `rules`, as the refusals name it */
  label: string;
  dir: string;
  /** how a file of it imports a shared rule (`../rules/`); null in `rules/` itself */
  shared: string | null;
}

/** The unit an import names; null for an import that is not allowed. */
function targetOf(spec: string, folder: Folder): string | null {
  const own = SAME_FOLDER.exec(spec)?.[1];
  if (own !== undefined) return folder.shared === null ? `rules/${own}.js` : `${own}.js`;
  if (folder.shared === null || !spec.startsWith(folder.shared)) return null;
  const name = FILE_NAME.exec(spec.slice(folder.shared.length))?.[1];
  return name === undefined ? null : `rules/${name}.js`;
}

function parse(folder: Folder, file: string): Unit {
  const name = folder.shared === null ? `rules/${file}` : file;
  const text = readFileSync(join(folder.dir, file), "utf8");
  const imports: string[] = [];
  const kept: string[] = [];
  text.split("\n").forEach((line, i) => {
    const refuse = (why: string): never => {
      throw new Error(`${name}:${i + 1}: ${why}`);
    };
    if (/^import\b/.test(line)) {
      const found = IMPORT.exec(line);
      const target = found === null ? null : targetOf(found[2] ?? "", folder);
      if (found === null || target === null)
        refuse(
          `import not allowed in ${folder.label}/ (only \`import { a } from "./name.js"\`${folder.shared === null ? "" : ` or from "${folder.shared}name.js"`}): ${line.trim()}`,
        );
      else if (/\bas\b/.test(found[1] ?? ""))
        refuse(`a renamed import (\`as\`) is not allowed in ${folder.label}/`);
      else imports.push(target);
      return;
    }
    if (TOP_DECLARATION.test(line) && (DESTRUCTURING.test(line) || hasTopLevelComma(line)))
      refuse(
        `one name per top-level declaration in ${folder.label}/ (no \`const a, b\` or destructuring): ${line.trim()}`,
      );
    const bad = /\brequire\(|["'`]node:|^export\s*[{*]|^export\s+default\b/.exec(line);
    if (bad !== null) refuse(`not allowed in ${folder.label}/: ${bad[0].trim()}`);
    kept.push(line);
  });
  return { name, text: kept.join("\n"), imports };
}

/**
 * The compiled files of `dir` but the skipped ones, and the shared rules they import (no other one), each after what it
 * imports, as one text without its `import` and `export` words. `shared` is the way from `dir` to `rules/`.
 */
function joinScripts(dir: string, label: string, shared: string, skip: readonly string[] = []): Joined {
  const own: Folder = { label, dir, shared };
  const rules: Folder = { label: "rules", dir: resolve(dir, shared), shared: null };
  const units = readdirSync(dir)
    .filter((f) => f.endsWith(".js") && !skip.includes(f))
    .sort()
    .map((f) => parse(own, f));
  const byName = new Map(units.map((u) => [u.name, u]));
  const ruleFiles = new Set(existsSync(rules.dir) ? readdirSync(rules.dir) : []);
  const unitOf = (name: string): Unit | undefined => {
    const known = byName.get(name);
    const file = name.startsWith("rules/") ? name.slice("rules/".length) : null;
    if (known !== undefined || file === null || !ruleFiles.has(file)) return known;
    const read = parse(rules, file);
    byName.set(name, read);
    return read;
  };
  const ordered: Unit[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (unit: Unit, path: string[]): void => {
    if (state.get(unit.name) === "done") return;
    if (state.get(unit.name) === "visiting")
      throw new Error(`import cycle: ${[...path, unit.name].join(" -> ")}`);
    state.set(unit.name, "visiting");
    for (const target of unit.imports) {
      const dep = unitOf(target);
      if (dep === undefined)
        throw new Error(
          `${unit.name} imports ${target}, which is not in ${target.startsWith("rules/") ? "rules" : label}/`,
        );
      visit(dep, [...path, unit.name]);
    }
    state.set(unit.name, "done");
    ordered.push(unit);
  };
  for (const unit of units) visit(unit, []);
  const owner = new Map<string, string>();
  for (const unit of [...ordered].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    for (const found of unit.text.matchAll(DECLARED)) {
      const name = found[1] ?? "";
      const other = owner.get(name);
      if (other !== undefined)
        throw new Error(`the top-level name ${name} is declared in both ${other} and ${unit.name}`);
      owner.set(name, unit.name);
    }
  }
  return {
    body: ordered.map((u) => `// ${u.name}\n${u.text.replace(/^export\s+/gm, "")}`).join("\n"),
    names: ordered.map((u) => u.name),
  };
}

interface Joined {
  body: string;
  /** the units of the text, in its order */
  names: string[];
}

/**
 * The menu bar's program: the compiled `menu/` with the rules it imports. Plain declarations, since the runner of macOS calls
 * `run` of the script's top level. `dir` is the compiled `menu/`. A refresh pays for every byte, so indentation and the comments
 * that stand on lines of their own are left out; no string of the program may span lines.
 */
export function menuSource(
  dir: string = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "menu"),
): string {
  return joinScripts(dir, "menu", "../rules/")
    .body.replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*\n/gm, "")
    .replace(/^[ \t]*\/\/.*\n/gm, "")
    .replace(/^\s+/gm, "");
}

/**
 * The local page reads no board, so the live read and the decoder stay out of its script, and its style is in an element of its
 * own. The script writes markup in one place (`bring` of `interact.ts`), and only what the page's own renderers made.
 */
export const LOCAL_SKIP = ["boot.js", "live.js", "decode.js", "needs.js", "style.js"];
/** The artifact has its rows from the board and its style in an element of its own; it is not refreshed by the meter. */
export const ARTIFACT_SKIP = ["style.js", "refresh.js", "pack.js"];

/**
 * The bundle: an IIFE that sets `globalThis.MeterDashboard`. `dir` is the compiled `web/` directory next to this module;
 * `skip` names files left out: the local page's list by default, `ARTIFACT_SKIP` for the artifact. What a left-out file declares
 * is not exported.
 */
export function bundleSource(
  dir: string = join(dirname(fileURLToPath(import.meta.url)), "web"),
  skip: readonly string[] = LOCAL_SKIP,
): string {
  const { body, names } = joinScripts(dir, "web", "../../../rules/", skip);
  const exported = [
    "renderPage",
    "model",
    "interact",
    "pageViews",
    ...(names.includes("decode.js") ? ["decodeTable"] : []),
    ...(names.includes("pack.js") ? ["storedViews"] : []),
    ...(names.includes("refresh.js") ? ["bindCopy", "awaitRefresh"] : []),
    ...(names.includes("boot.js") ? ["bootLive"] : []),
  ];
  return `(function(){"use strict";\n${body}\nglobalThis.MeterDashboard = {${exported.join(", ")}};\n})();`;
}
