#!/bin/bash
# check-docs.sh [ROOT] - every statement in the documentation is checked against the tree.
#
#   ROOT   the tree whose documents are checked (default: this repository). The CLI table (`dist/`) always comes from
#          this repository, so a test can aim the script at a temp tree of documents.
#   exit   0 all checks pass, 1 a check failed (each problem is one line `file:line: message` on stderr), 2 cannot run.
#
# Checks (all on README.md, SECURITY.md, CONTRIBUTING.md, CHANGELOG.md, docs/*.md, docs/artifact/*.md and skills/*/SKILL.md):
#   a  every relative link and every backticked path (src/ docs/ tests/ scripts/ pricing/ ...) exists; `#anchors` match a heading;
#      every picture named by its address on raw.githubusercontent.com is a file of this tree
#   b  every `meter <command> --flag` / `node dist/cli.js ...` in a fence or inline code names a real command and flag (the
#      built CLI is the table); a flag alone in code exists on some command; keys of `json` fences exist (config schema or
#      the contract schemas)
#   c  every `symbol` followed by `in` + a backticked path is found in that file
#   d  the agent doc equals the text embedded in dist/sinks/corlecti-map/agent-doc.js (split like scripts/embed-agent-doc.mjs)
#   e  privacy claims: in README.md, SECURITY.md and docs/security.md every sentence with a negation or restriction word
#      (never, no, not, only, without ...) carries `<!-- claim: id -->`; the id is a row of the table `claim | what is claimed |
#      enforced by` in docs/security.md; each test a row names exists and its quoted title is found in that file
#   f  `<REPO_URL>` is the only placeholder; TODO/FIXME/XXX/TBD, example.com and any other <UPPER_CASE> placeholder fail
#   g  every required document exists; every folder of .claude/skills/ holds a SKILL.md and every path named in its *.md
#      files resolves
#   h  each such skill against CLAUDE.md: every directory of the code block under `## Structure` is named in a backtick
#      span of SKILL.md (skipped with a note when CLAUDE.md is absent from ROOT); no line of 60+ characters of references/practices.md
#      or references/issues.md equals a line of CLAUDE.md (list markers and indents ignored: it catches a copied line, not a paraphrase);
#      `symbol` in `path` pairs of SKILL.md and references/routing.md are found in their files (check c, same rule)
#
# bash 3.2 safe. The Markdown parsing is one node program below (node is only a helper: no file besides this one). It never
# runs `meter install`, `security` or `launchctl`; it reads the built CLI table and the files, and writes nothing.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
ROOT="${1:-$REPO}"

if [ ! -d "$ROOT" ]; then
  echo "check-docs: $ROOT is not a directory" >&2
  exit 2
fi
ROOT="$(cd "$ROOT" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "check-docs: node is not on PATH" >&2
  exit 2
fi
if [ ! -f "$REPO/dist/cli/index.js" ] || [ ! -f "$REPO/dist/sinks/corlecti-map/agent-doc.js" ]; then
  echo "check-docs: $REPO/dist is missing; run npm run build first" >&2
  exit 2
fi

exec node --disable-warning=ExperimentalWarning --input-type=module - "$ROOT" "$REPO" <<'JS'
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.argv[2];
const REPO = process.argv[3];

const REQUIRED = [
  "README.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "CHANGELOG.md",
  "docs/architecture.md",
  "docs/data-model.md",
  "docs/contract-period-v1.md",
  "docs/change-the-map-layout.md",
  "docs/add-a-source.md",
  "docs/add-a-sink.md",
  "docs/security.md",
  "docs/troubleshooting.md",
  "docs/how-agents-read-the-map.md",
];
const PRIVACY_FILES = ["README.md", "SECURITY.md", "docs/security.md"];
const AGENT_DOC = "docs/how-agents-read-the-map.md";
const SKILLS_DIR = ".claude/skills";
const PATH_PREFIXES = ["src", "docs", "tests", "scripts", "pricing", "swiftbar", "design", "tasks", ".claude-plugin", ".claude"];
const PATH_TOKEN = new RegExp(`^(?:${PATH_PREFIXES.map((p) => p.replace(".", "\\.")).join("|")})/\\S*$`);
const SHELL_FENCES = new Set(["sh", "bash", "shell", "console", "zsh", ""]);
const REPO_URL = "<REPO_URL>";
const NEGATION =
  /\b(?:never|no|nothing|none|nobody|nowhere|only|without|not|cannot|nor|neither)\b|\b\w+n't\b/i;

const problems = [];
const notes = [];
const counts = { files: 0, links: 0, paths: 0, symbols: 0, commands: 0, jsonKeys: 0, claims: 0 };
const shown = (abs) => relative(ROOT, abs) || ".";
const bad = (abs, line, message) => problems.push(`${shown(abs)}${line ? `:${line}` : ""}: ${message}`);

// ---- reading Markdown ---------------------------------------------------------------------------------------------

function parse(abs) {
  const lines = readFileSync(abs, "utf8").split("\n");
  const prose = [];
  const fences = [];
  const headings = [];
  let fence = null;
  lines.forEach((raw, i) => {
    const n = i + 1;
    const mark = raw.match(/^\s*(`{3,}|~{3,})\s*(.*)$/);
    if (fence === null) {
      if (mark) {
        fence = { char: mark[1][0], size: mark[1].length, info: mark[2].trim(), n, lines: [] };
        return;
      }
      prose.push({ n, text: raw });
      const h = raw.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (h) headings.push({ n, text: h[2] });
      return;
    }
    if (mark && mark[1][0] === fence.char && mark[1].length >= fence.size && mark[2].trim() === "") {
      fences.push(fence);
      fence = null;
      return;
    }
    fence.lines.push({ n, text: raw });
  });
  if (fence !== null) {
    bad(abs, fence.n, "a code fence is opened here and never closed");
    fences.push(fence);
  }
  return { lines, prose, fences, headings };
}

const cache = new Map();
function parsed(abs) {
  if (!cache.has(abs)) cache.set(abs, parse(abs));
  return cache.get(abs);
}

/** GitHub's heading anchors: lower case, punctuation dropped, each space a hyphen, repeats get -1, -2. */
function anchorsOf(abs) {
  const seen = new Map();
  const slugs = new Set();
  for (const { text } of parsed(abs).headings) {
    const plain = text
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "");
    const base = plain
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const times = seen.get(base) ?? 0;
    seen.set(base, times + 1);
    slugs.add(times === 0 ? base : `${base}-${times}`);
  }
  return slugs;
}

const blankCode = (text) => text.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
const codeSpans = (text) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);

// ---- a: links and paths -------------------------------------------------------------------------------------------

/** The README shows its pictures by their public address, because npm shows the README too. */
const RAW = /https:\/\/raw\.githubusercontent\.com\/OlehKarmazyn\/corlecti-meter\/main\/([^\s"')>]+)/g;

function checkLinks(abs) {
  for (const { n, text } of parsed(abs).prose) {
    for (const [, path] of text.matchAll(RAW)) {
      counts.links += 1;
      if (!existsSync(join(ROOT, path))) bad(abs, n, `the picture ${path} does not exist`);
    }
    const plain = blankCode(text);
    const targets = [...plain.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]);
    const ref = plain.match(/^\s*\[[^\]]+\]:\s*(\S+)/);
    if (ref) targets.push(ref[1]);
    for (const target of targets) {
      if (/^(?:[a-z][a-z0-9+.-]*:)/i.test(target)) continue;
      counts.links += 1;
      const [pathPart, anchor] = target.split("#");
      const to = pathPart === "" ? abs : resolve(dirname(abs), decodeURI(pathPart));
      if (!existsSync(to)) {
        bad(abs, n, `link target ${target} does not exist`);
      } else if (anchor !== undefined && anchor !== "" && statSync(to).isFile() && to.endsWith(".md")) {
        if (!anchorsOf(to).has(anchor)) bad(abs, n, `link ${target}: no heading with the anchor #${anchor} in ${shown(to)}`);
      }
    }
  }
}

function pathTokens(text) {
  return text
    .split(/\s+/)
    .map((token) => token.replace(/^["'(]+/, "").replace(/["'),;.]+$/, ""))
    .filter((token) => PATH_TOKEN.test(token) && !/[<>*{}$|=…]|\.\.\./.test(token));
}

function checkPathsIn(abs, n, text, base) {
  for (const token of pathTokens(text)) {
    counts.paths += 1;
    const path = token.replace(/:\d+(?:-\d+)?$/, "");
    if (!existsSync(join(base, path))) bad(abs, n, `\`${path}\` does not exist`);
  }
}

function checkPaths(abs) {
  const md = parsed(abs);
  for (const { n, text } of md.prose) for (const span of codeSpans(text)) checkPathsIn(abs, n, span, ROOT);
  for (const fence of md.fences) for (const { n, text } of fence.lines) checkPathsIn(abs, n, text, ROOT);
}

// ---- c: symbols ---------------------------------------------------------------------------------------------------

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

function contains(abs, symbol) {
  const pattern = new RegExp(`(?<![\\w$])${symbol.replace(/\$/g, "\\$")}(?![\\w$])`);
  const files = statSync(abs).isDirectory() ? filesUnder(abs) : [abs];
  return files.some((file) => pattern.test(readFileSync(file, "utf8")));
}

function checkSymbols(abs) {
  const list = "(`[A-Za-z_$][\\w$]*(?:\\(\\))?`(?:,\\s*|\\s+and\\s+|\\s+or\\s+)?)+";
  const pattern = new RegExp(`(${list})\\s+(?:in|of|from)\\s+\`([^\`\\s]+)\``, "g");
  for (const { n, text } of parsed(abs).prose) {
    for (const match of text.matchAll(pattern)) {
      const path = match[3].replace(/:\d+(?:-\d+)?$/, "");
      if (!PATH_TOKEN.test(path) || /[<>*{}$|=…]/.test(path)) continue;
      const target = join(ROOT, path);
      if (!existsSync(target)) continue; // reported by check a
      for (const symbol of [...match[1].matchAll(/`([A-Za-z_$][\w$]*)(?:\(\))?`/g)].map((m) => m[1])) {
        counts.symbols += 1;
        if (!contains(target, symbol)) bad(abs, n, `\`${symbol}\` is not found in \`${path}\``);
      }
    }
  }
}

// ---- b: the CLI and the config keys -------------------------------------------------------------------------------

const cli = await import(pathToFileURL(join(REPO, "dist/cli/index.js")).href);
const commandTable = new Map(cli.commands.map((c) => [c.name.join(" "), new Set(Object.keys(c.flags))]));
let usageText = "";
await cli.main(["--help"], { out: (t) => (usageText += t), err: () => {}, env: {} });
const globalFlags = new Set([...[...usageText.matchAll(/^(?:global|other) flags:(.*)$/gm)].map((m) => m[1]).join(" ").matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1]));
const tableOk = commandTable.size > 0 && globalFlags.size > 0;
const anyFlag = new Set(globalFlags);
for (const flags of commandTable.values()) for (const flag of flags) anyFlag.add(flag);

const TERMINATORS = new Set(["|", "||", "&&", ";", "&", ">", ">>", "<", "#", "2>&1"]);
const BEFORE_COMMAND = new Set(["$", "&&", "||", ";", "|", "(", "$(", "node", "then", "do", "exec", "time", "sudo"]);
const clean = (token) => token.replace(/^[`"'(\[]+/, "").replace(/[`"'),;.\]]+$/, "");

function checkCliText(abs, n, text) {
  const tokens = text.split(/\s+/).filter((t) => t !== "");
  if (tokens.length > 0 && clean(tokens[0]).startsWith("--")) {
    for (const flag of tokens.filter((t) => /^--[a-z][a-z-]*(?:=.*)?$/.test(clean(t)))) {
      const name = clean(flag).slice(2).split("=")[0];
      counts.commands += 1;
      if (!anyFlag.has(name)) bad(abs, n, `flag --${name} exists on no command`);
    }
    return;
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const isCli = t === "meter" || t === "corlecti-meter" || t === "dist/cli.js" || t.endsWith("/dist/cli.js");
    if (!isCli) continue;
    const before = i === 0 ? "$" : tokens[i - 1];
    const atCommand =
      BEFORE_COMMAND.has(before) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(before) || basename(before) === "node";
    if (!atCommand) continue;
    const rest = [];
    for (let j = i + 1; j < tokens.length && !TERMINATORS.has(tokens[j]) && !/^\d?>/.test(tokens[j]); j++) {
      rest.push(tokens[j]);
    }
    counts.commands += 1;
    let name = null;
    const first = rest[0] === undefined ? "" : clean(rest[0]);
    if (first === "" || first.startsWith("-") || /^[<$"'[]/.test(first)) {
      name = null;
    } else if (first === "map") {
      const second = rest[1] === undefined ? "" : clean(rest[1]);
      name = commandTable.has(`map ${second}`) ? `map ${second}` : "";
    } else {
      // the longest match wins, as in the CLI: `limits record` has flags that `limits` lacks, `config get` is two words only
      const second = rest[1] === undefined ? "" : clean(rest[1]);
      const both = `${first} ${second}`;
      name = commandTable.has(both) ? both : commandTable.has(first) ? first : "";
    }
    if (name === "") {
      bad(abs, n, `\`${t} ${rest.slice(0, 2).join(" ")}\`: no such command (commands: ${[...commandTable.keys()].join(", ")})`);
      continue;
    }
    const allowed = new Set([...globalFlags, ...(name === null ? [] : commandTable.get(name))]);
    for (const word of rest) {
      const flag = clean(word).match(/^--([a-z][a-z-]*)(?:=.*)?$/);
      if (flag && !allowed.has(flag[1])) {
        const where = name === null ? "meter" : `meter ${name}`;
        bad(abs, n, `unknown flag --${flag[1]} for \`${where}\` (it takes: ${[...allowed].map((f) => `--${f}`).join(" ")})`);
      }
    }
  }
}

function logicalLines(fence) {
  const out = [];
  let current = null;
  for (const { n, text } of fence.lines) {
    if (current === null) current = { n, text: "" };
    if (text.trimEnd().endsWith("\\")) {
      current.text += `${text.trimEnd().slice(0, -1)} `;
      continue;
    }
    current.text += text;
    out.push(current);
    current = null;
  }
  if (current !== null) out.push(current);
  return out;
}

function checkCli(abs) {
  const md = parsed(abs);
  for (const { n, text } of md.prose) for (const span of codeSpans(text)) checkCliText(abs, n, span);
  for (const fence of md.fences) {
    const language = fence.info.split(/\s+/)[0].toLowerCase();
    if (!SHELL_FENCES.has(language)) continue;
    for (const { n, text } of logicalLines(fence)) checkCliText(abs, n, text);
  }
}

// config keys: the arrays of string literals of src/config/schema.ts (TOP_KEYS, TARGET_KEYS, the section(...) lists)
function configKeys() {
  const source = readFileSync(join(REPO, "src/config/schema.ts"), "utf8");
  const keys = new Set();
  for (const array of source.matchAll(/\[\s*((?:(?:"[A-Za-z]+"|\.\.\.\w+)\s*,?\s*)+)\]/g)) {
    for (const word of array[1].matchAll(/"([A-Za-z]+)"/g)) keys.add(word[1]);
  }
  return keys;
}
const CONFIG_KEYS = configKeys();
const TOP_KEYS = new Set([
  "dbPath", "statusPath", "appDir", "lockDir", "claudeDir", "timezone", "hostLabel", "aliases", "groups", "sources", "publish", "service", "planPriceUsd",
]);

function contractKeys() {
  const keys = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value === null || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "properties" && item !== null && typeof item === "object") Object.keys(item).forEach((k) => keys.add(k));
      walk(item);
    }
  };
  for (const name of ["period", "session", "status", "waiting", "window"]) {
    walk(JSON.parse(readFileSync(join(REPO, `src/contract/${name}.v1.schema.json`), "utf8")));
  }
  return keys;
}
const CONTRACT_KEYS = contractKeys();

/** Keys of a JSON-ish text with their depth and the chain of keys above them; tolerant (`...` and comments are skipped). */
function jsonKeys(text) {
  const out = [];
  const stack = [];
  let pendingKey = null;
  for (const m of text.matchAll(/"((?:[^"\\\n]|\\.)*)"(\s*:)?|([{}[\]])/g)) {
    if (m[3] === "{" || m[3] === "[") {
      stack.push(pendingKey);
      pendingKey = null;
    } else if (m[3] === "}" || m[3] === "]") {
      stack.pop();
    } else if (m[2] !== undefined) {
      out.push({ key: m[1], depth: stack.length, path: stack.filter((k) => k !== null) });
      pendingKey = m[1];
    } else {
      pendingKey = null;
    }
  }
  return out;
}

function checkJson(abs) {
  for (const fence of parsed(abs).fences) {
    const words = fence.info.toLowerCase().split(/\s+/);
    if (words[0] !== "json") continue;
    const text = fence.lines.map((l) => l.text).join("\n");
    const keys = jsonKeys(text);
    const top = keys.filter((k) => k.depth === 1).map((k) => k.key);
    // a record or a status file names its `schema`; anything else with a config top-level key (or marked `json config`) is config
    const isConfig = !top.includes("schema") && (words.includes("config") || top.some((key) => TOP_KEYS.has(key)));
    const known = isConfig ? CONFIG_KEYS : CONTRACT_KEYS;
    for (const { key, path } of keys) {
      if (path.includes("aliases") || path.includes("groups") || path.includes("by_model")) continue; // keys of these maps are free text: a project root, a group name, a model id
      counts.jsonKeys += 1;
      if (!known.has(key)) {
        const line = fence.lines.find((l) => l.text.includes(`"${key}"`))?.n ?? fence.n;
        bad(abs, line, `json key "${key}" is not a ${isConfig ? "config key (src/config/schema.ts)" : "contract key (src/contract/*.v1.schema.json)"}`);
      }
    }
  }
}

// ---- d: the agent doc equals the embedded copy ---------------------------------------------------------------------

async function checkAgentDoc() {
  const abs = join(ROOT, AGENT_DOC);
  if (!existsSync(abs)) return; // reported by check g
  const embedded = await import(pathToFileURL(join(REPO, "dist/sinks/corlecti-map/agent-doc.js")).href);
  // the split of scripts/embed-agent-doc.mjs, read only: this check never runs the embed
  const lines = readFileSync(abs, "utf8").split("\n");
  const start = lines.indexOf("## Root");
  if (start === -1) return bad(abs, 0, "the `## Root` section is missing (it is the board's root block body)");
  let end = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  if (end === -1) end = lines.length;
  const rootBody = `${lines.slice(start + 1, end).join("\n").trim()}\n`;
  const howtoBody = `${[...lines.slice(0, start), ...lines.slice(end)].join("\n").trim()}\n`;
  if (!howtoBody.startsWith("# How agents read this map\n")) bad(abs, 1, "the doc must start with the title `# How agents read this map`");
  for (const [name, doc, built] of [["ROOT_BODY", rootBody, embedded.ROOT_BODY], ["HOWTO_BODY", howtoBody, embedded.HOWTO_BODY]]) {
    if (doc === built) continue;
    let at = 0;
    while (at < doc.length && doc[at] === built[at]) at += 1;
    const line = doc.slice(0, at).split("\n").length;
    bad(abs, 0, `the agent doc differs from ${name} in dist/sinks/corlecti-map/agent-doc.js (first difference near byte ${at}, ${name === "ROOT_BODY" ? "Root section" : "rest of the doc"} line ${line}); run node scripts/embed-agent-doc.mjs and npm run build`);
  }
}

// ---- e: privacy claims --------------------------------------------------------------------------------------------

function tableCells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
}

/** The `claim | what is claimed | enforced by` table of docs/security.md: id -> {line, tests: [{file, title}]}. */
function readClaims() {
  const abs = join(ROOT, "docs/security.md");
  const registry = new Map();
  const tableLines = new Set();
  if (!existsSync(abs)) return { registry, tableLines };
  const md = parsed(abs);
  let inside = false;
  for (const { n, text } of md.prose) {
    if (!/^\s*\|/.test(text)) {
      inside = false;
      continue;
    }
    const cells = tableCells(text);
    if (!inside) {
      if (cells[0]?.toLowerCase() === "claim" && cells.length >= 3) inside = true;
      else continue;
      tableLines.add(n);
      continue;
    }
    tableLines.add(n);
    if (/^[\s:|-]+$/.test(text)) continue;
    const id = (cells[0] ?? "").replace(/`/g, "");
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      bad(abs, n, `claim id "${id}" must be lower case letters, digits and hyphens`);
      continue;
    }
    if (registry.has(id)) bad(abs, n, `claim id "${id}" is a row twice`);
    const tests = [...(cells[2] ?? "").matchAll(/`(tests\/[^`\s]+)`\s*"([^"]+)"/g)].map((m) => ({ file: m[1], title: m[2] }));
    registry.set(id, { line: n, tests });
  }
  return { registry, tableLines };
}

function checkClaimRows(registry) {
  const abs = join(ROOT, "docs/security.md");
  for (const [id, { line, tests }] of registry) {
    counts.claims += 1;
    if (tests.length === 0) bad(abs, line, `claim "${id}" names no test: write \`tests/<file>\` "<test title>" in the third column, or drop the claim`);
    for (const { file, title } of tests) {
      const testPath = join(ROOT, file);
      if (!existsSync(testPath)) bad(abs, line, `claim "${id}": the test file ${file} does not exist`);
      else if (!readFileSync(testPath, "utf8").includes(title)) bad(abs, line, `claim "${id}": the title "${title}" is not found in ${file}`);
    }
  }
}

/** Sentences of the prose of a file, with the claim ids each carries, as [{line, text, ids}]. */
function sentencesOf(abs, exempt) {
  const md = parsed(abs);
  const units = [];
  let para = null;
  const flush = () => {
    if (para !== null) units.push(para);
    para = null;
  };
  for (const { n, text } of md.prose) {
    if (exempt.has(n)) {
      flush();
      continue;
    }
    const line = text.replace(/^\s*>\s?/, "");
    if (line.trim() === "" || /^#{1,6}\s/.test(line) || /^\s*<!--(?!\s*claim:)[\s\S]*-->\s*$/.test(line)) {
      flush();
    } else if (/^\s*\|/.test(line)) {
      flush();
      if (!/^[\s:|-]+$/.test(line)) for (const cell of tableCells(line)) units.push({ n, text: cell });
    } else if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      para = { n, text: line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "") };
    } else if (para === null) {
      para = { n, text: line.trim() };
    } else {
      para.text += ` ${line.trim()}`;
    }
  }
  flush();
  const out = [];
  for (const unit of units) {
    // a tag after the full stop belongs to the sentence before it: move it in front of the stop
    const marked = unit.text
      .replace(/`[^`]*`/g, (span) => span.replaceAll("<!--", "<\u200b!--")) // a mark inside a code span is an example
      .replace(/<!--\s*claim:\s*([a-z0-9-]+)\s*-->/g, "\u0001$1\u0002")
      .replace(/([.!?]+)((?:\s*\u0001[a-z0-9-]+\u0002)+)/g, (_, stop, tags) => `${tags.replace(/\s+/g, "")}${stop}`);
    for (const sentence of marked.split(/(?<=[.!?])\s+/)) {
      const ids = [...sentence.matchAll(/\u0001([a-z0-9-]+)\u0002/g)].map((m) => m[1]);
      const shown = sentence.replace(/\u0001[a-z0-9-]+\u0002/g, "").trim();
      const plain = shown
        .replace(/`[^`]*`/g, "``")
        .replace(/\]\([^)]*\)/g, "]")
        .replace(/<[^>]*>/g, "")
        .trim();
      if (plain !== "") out.push({ line: unit.n, text: shown, plain, ids });
    }
  }
  return out;
}

function checkPrivacyClaims() {
  const { registry, tableLines } = readClaims();
  checkClaimRows(registry);
  for (const file of PRIVACY_FILES) {
    const abs = join(ROOT, file);
    if (!existsSync(abs)) continue;
    const exempt = file === "docs/security.md" ? tableLines : new Set();
    for (const { line, text, plain, ids } of sentencesOf(abs, exempt)) {
      for (const id of ids) {
        if (!registry.has(id)) bad(abs, line, `claim id "${id}" is not a row of the claims table in docs/security.md`);
      }
      const word = plain.match(NEGATION);
      if (word && ids.length === 0) {
        bad(abs, line, `"${text.slice(0, 70)}${text.length > 70 ? "…" : ""}" says "${word[0]}" without a claim: end the sentence with <!-- claim: id --> (a row of docs/security.md that names its test), rewrite it without the word, or drop it`);
      }
    }
  }
}

// ---- f: placeholders ----------------------------------------------------------------------------------------------

function checkPlaceholders(abs, file) {
  const text = readFileSync(abs, "utf8");
  text.split("\n").forEach((line, i) => {
    const n = i + 1;
    const word = line.match(/\b(?:TODO|FIXME|XXX|TBD)\b/);
    if (word) bad(abs, n, `${word[0]} left in the text`);
    if (/example\.(?:com|org|net)/i.test(line)) bad(abs, n, "an example.com style address stands for a real one");
    for (const m of line.matchAll(/<([A-Z][A-Z0-9_]{2,})>/g)) {
      if (m[0] !== REPO_URL) bad(abs, n, `placeholder ${m[0]}: ${REPO_URL} is the only one allowed`);
    }
  });
  const occurrences = text.split(REPO_URL).length - 1;
  if (occurrences > 0) {
    notes.push([file, occurrences]);
    if (file === AGENT_DOC) bad(abs, 0, `${REPO_URL} must not be in the agent doc: it is the text of two blocks on the map`);
  }
}

// ---- g: the required documents and the skills' own files -------------------------------------------------------

function checkRequired() {
  for (const file of REQUIRED) {
    if (!existsSync(join(ROOT, file))) bad(join(ROOT, file), 0, "this document is missing");
  }
  const license = join(ROOT, "LICENSE");
  if (existsSync(license) && !/^MIT License/.test(readFileSync(license, "utf8"))) bad(license, 1, "the licence is MIT: the text must start with `MIT License`");
}

/** The directories of the code block under the `Structure` heading of CLAUDE.md (the first token of each line, ending in `/`), or null. */
function structureDirs(abs) {
  const md = parsed(abs);
  const heading = md.headings.find((h) => /^Structure\b/i.test(h.text));
  if (heading === undefined) return null;
  const next = md.headings.find((h) => h.n > heading.n);
  const fence = md.fences.find((f) => f.n > heading.n && (next === undefined || f.n < next.n));
  if (fence === undefined) return null;
  const dirs = [];
  for (const { text } of fence.lines) {
    const token = text.trim().split(/\s+/)[0] ?? "";
    if (/^[\w.-]+(?:\/[\w.-]+)*\/$/.test(token)) dirs.push(token);
  }
  return dirs.length === 0 ? null : dirs;
}

/** h1: the routing table of SKILL.md names every directory of CLAUDE.md's Structure (a path under it counts: `src/cli/index.ts`). */
function checkStructureRows(skillMd, claudeMd) {
  const dirs = structureDirs(claudeMd);
  if (dirs === null) return bad(claudeMd, 0, "no `Structure` code block: the routing table of the skill cannot be checked against it");
  const named = [];
  for (const { text } of parsed(skillMd).prose) {
    for (const span of codeSpans(text)) for (const token of span.split(/\s+/)) named.push(token.replace(/^["'(]+/, ""));
  }
  for (const dir of dirs) {
    if (!named.some((token) => token.startsWith(dir))) {
      bad(skillMd, 0, `\`${dir}\` is a directory of the Structure in CLAUDE.md that no backtick span of this file names: add it to the routing table`);
    }
  }
}

const RESTATED_MIN = 60;
const asLine = (raw) => raw.trim().replace(/^(?:[-*+>]\s+|\d+[.)]\s+)/, "").replace(/\s+/g, " ");

/** h2: a line of practices.md / issues.md that is a line of CLAUDE.md is a restated rule; the entry links CLAUDE.md instead. */
function checkRestated(abs, claudeMd) {
  const law = new Map();
  readFileSync(claudeMd, "utf8")
    .split("\n")
    .forEach((raw, i) => {
      const line = asLine(raw);
      if (line.length >= RESTATED_MIN && !law.has(line)) law.set(line, i + 1);
    });
  readFileSync(abs, "utf8")
    .split("\n")
    .forEach((raw, i) => {
      const at = law.get(asLine(raw));
      if (at !== undefined) bad(abs, i + 1, `this line is line ${at} of CLAUDE.md: link CLAUDE.md instead of restating it`);
    });
}

/** The folders of .claude/skills/, sorted: each is a skill and must hold a SKILL.md (checkSkill says so when it does not). */
function skillDirs() {
  const base = join(ROOT, SKILLS_DIR);
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .sort()
    .map((name) => join(base, name))
    .filter((dir) => statSync(dir).isDirectory());
}

function checkSkills() {
  const dirs = skillDirs();
  if (dirs.length === 0) {
    notes.push([`no skill under ${SKILLS_DIR} in this tree: skill paths not checked`, 0]);
    return;
  }
  for (const dir of dirs) checkSkill(dir);
}

function checkSkill(dir) {
  for (const abs of filesUnder(dir).filter((f) => f.endsWith(".md"))) {
    counts.files += 1;
    for (const { n, text } of parsed(abs).prose) {
      for (const span of codeSpans(text)) {
        for (const token of span.split(/\s+/)) {
          const path = token.replace(/^["'(]+/, "").replace(/["'),;.]+$/, "").replace(/:\d+(?:-\d+)?$/, "");
          if (/[<>*{}$|=…]|\.\.\./.test(path)) continue;
          counts.paths += 1;
          if (PATH_TOKEN.test(path) && !existsSync(join(ROOT, path))) bad(abs, n, `\`${path}\` does not exist`);
          else if (basename(abs) === "SKILL.md" && /^references\/\S+$/.test(path) && !existsSync(join(dir, path))) {
            bad(abs, n, `\`${path}\` does not exist in the skill`); // relative to the skill folder; only SKILL.md names them so
          }
        }
      }
    }
  }
  const skillMd = join(dir, "SKILL.md");
  const refs = join(dir, "references");
  if (!existsSync(skillMd)) bad(dir, 0, "the skill has no SKILL.md");
  const claudeMd = join(ROOT, "CLAUDE.md");
  if (!existsSync(claudeMd)) {
    notes.push(["CLAUDE.md is not in this tree: the Structure directories are not checked against SKILL.md", 0]);
    notes.push(["CLAUDE.md is not in this tree: restated lines are not looked for in practices.md and issues.md", 0]);
  } else {
    if (existsSync(skillMd)) checkStructureRows(skillMd, claudeMd);
    for (const name of ["practices.md", "issues.md"]) if (existsSync(join(refs, name))) checkRestated(join(refs, name), claudeMd);
  }
  for (const abs of [skillMd, join(refs, "routing.md")]) if (existsSync(abs)) checkSymbols(abs);
}

// ---- run ------------------------------------------------------------------------------------------------------------

function docFiles() {
  const files = ["README.md", "SECURITY.md", "CONTRIBUTING.md", "CHANGELOG.md"].filter((f) => existsSync(join(ROOT, f)));
  const dir = join(ROOT, "docs");
  if (existsSync(dir)) for (const name of readdirSync(dir).sort()) if (name.endsWith(".md")) files.push(`docs/${name}`);
  const kit = join(ROOT, "docs/artifact");
  if (existsSync(kit)) for (const name of readdirSync(kit).sort()) if (name.endsWith(".md")) files.push(`docs/artifact/${name}`);
  const skills = join(ROOT, "skills");
  if (existsSync(skills))
    for (const name of readdirSync(skills).sort()) if (existsSync(join(skills, name, "SKILL.md"))) files.push(`skills/${name}/SKILL.md`);
  return files;
}

let exitCode = 0;
try {
  if (!tableOk) throw new Error("cannot read the command table from dist/cli/index.js");
  checkRequired();
  for (const file of docFiles()) {
    const abs = join(ROOT, file);
    counts.files += 1;
    checkLinks(abs);
    checkPaths(abs);
    checkSymbols(abs);
    checkCli(abs);
    checkJson(abs);
    checkPlaceholders(abs, file);
  }
  await checkAgentDoc();
  checkPrivacyClaims();
  checkSkills();
} catch (error) {
  console.error(`check-docs: internal error: ${error instanceof Error ? error.stack : String(error)}`);
  exitCode = 2;
}

if (exitCode === 0) {
  for (const [what, n] of notes) {
    if (n === 0) console.log(`note: ${what}`);
    else console.log(`note: ${REPO_URL} is the one placeholder allowed: ${n} in ${what}`);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`check-docs: ${problems.length} problem${problems.length === 1 ? "" : "s"}`);
    exitCode = 1;
  } else {
    console.log(
      `check-docs: ok (${counts.files} files, ${counts.links} links, ${counts.paths} paths, ${counts.symbols} symbols, ${counts.commands} commands, ${counts.jsonKeys} json keys, ${counts.claims} claims)`,
    );
  }
}
// exitCode, not process.exit: a pipe of more than 64 KB would be cut
process.exitCode = exitCode;
JS
