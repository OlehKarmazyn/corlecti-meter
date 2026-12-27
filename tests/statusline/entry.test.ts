import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The compiled entry `statusline.js`, run as Claude Code runs it: a process, stdin piped in.

const ENTRY = fileURLToPath(new URL("../../src/statusline.js", import.meta.url));

test("--chain hands the command stdin byte for byte and passes its stdout, stderr and exit code through", () => {
  const root = mkdtempSync(join(tmpdir(), "meter-statusline-"));
  const dir = join(root, `it's a "dir" with $HOME`);
  mkdirSync(dir);
  const got = join(dir, "got");
  const command = `cat > '${got.replaceAll("'", "'\\''")}'; printf ok; printf oops >&2; exit 3`;
  const input = Buffer.concat([
    Buffer.from(`{"a":"sp ace ' \\" $HOME \`x\` \\\\ é","rate_limits":{}}`),
    Buffer.from([0xff, 0xfe, 0x00, 0x80]),
    Buffer.from("\n"),
  ]);
  const result = spawnSync(process.execPath, [ENTRY, "--chain", command], { input });
  assert.equal(result.status, 3);
  assert.equal(result.stdout.toString(), "ok");
  assert.equal(result.stderr.toString(), "oops");
  assert.deepEqual(readFileSync(got), input);
});

test("--chain with --db captures and chains in one run", () => {
  const root = mkdtempSync(join(tmpdir(), "meter-statusline-"));
  mkdirSync(join(root, "spool"));
  const input = Buffer.from('{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}');
  const result = spawnSync(
    process.execPath,
    [ENTRY, "--db", join(root, "m.db"), "--chain", "printf 'my line'"],
    {
      input,
    },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout.toString(), "my line");
  const lines = readFileSync(
    join(root, "spool", readdirSync(join(root, "spool")).find((n) => n.endsWith(".jsonl")) ?? ""),
    "utf8",
  );
  assert.match(lines, /^\{"at":"[^"]+","window":"seven_day","used_pct":42,"resets_at":1765500000\}\n$/);
});

test("a chained command killed by a signal exits 1", () => {
  const result = spawnSync(process.execPath, [ENTRY, "--chain", "kill -9 $$"], { input: "{}" });
  assert.equal(result.status, 1);
});

test("without flags the entry prints nothing and exits 0", () => {
  const result = spawnSync(process.execPath, [ENTRY], {
    input: '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.toString(), "");
  assert.equal(result.stderr.toString(), "");
});

test("eight sessions at once leave eight whole lines and a readable last.json", async () => {
  const root = mkdtempSync(join(tmpdir(), "meter-statusline-"));
  mkdirSync(join(root, "spool"));
  const runs = [0, 1, 2, 3, 4, 5, 6, 7].map(
    (i) =>
      new Promise<number | null>((done) => {
        const child = spawn(process.execPath, [ENTRY, "--db", join(root, "m.db")]);
        child.on("close", done);
        child.stdin.end(`{"rate_limits":{"seven_day":{"used_percentage":${10 + i},"resets_at":1765500000}}}`);
      }),
  );
  assert.deepEqual(await Promise.all(runs), [0, 0, 0, 0, 0, 0, 0, 0]);
  const names = readdirSync(join(root, "spool"));
  const lines = names
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => readFileSync(join(root, "spool", name), "utf8").split("\n"))
    .filter((line) => line !== "");
  // every session saw a different percentage, so the throttle let each one through (a later one may see a changed value)
  assert.equal(lines.length, 8);
  for (const line of lines) assert.equal(JSON.parse(line).window, "seven_day");
  assert.equal(
    typeof JSON.parse(readFileSync(join(root, "spool", "last.json"), "utf8")).seven_day.used_pct,
    "number",
  );
  assert.deepEqual(
    names.filter((name) => name.endsWith(".tmp")),
    [],
  );
});

/** Every import of a compiled file: `[specifier, dynamic]`. */
function importsOf(file: string): [string, boolean][] {
  const source = readFileSync(file, "utf8");
  const found: [string, boolean][] = [];
  for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"'();]*?from\s*["']([^"']+)["']/g)) {
    found.push([match[1] as string, false]);
  }
  for (const match of source.matchAll(/(?:^|\n)\s*import\s*["']([^"']+)["']/g))
    found.push([match[1] as string, false]);
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
    found.push([match[1] as string, true]);
  return found;
}

test("the entry's import closure is node:fs, node:path and files under statusline/; the only dynamic import is node:child_process", () => {
  const base = dirname(ENTRY);
  const files = new Set<string>();
  const statics = new Set<string>();
  const dynamics = new Set<string>();
  const walk = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    for (const [specifier, dynamic] of importsOf(file)) {
      if (specifier.startsWith(".")) walk(join(dirname(file), specifier));
      else (dynamic ? dynamics : statics).add(specifier);
    }
  };
  walk(ENTRY);
  // positive control: the scan finds the module the spool writes with
  assert.ok(statics.has("node:fs"));
  assert.deepEqual([...statics].sort(), ["node:fs", "node:path"]);
  assert.deepEqual([...dynamics], ["node:child_process"]);
  for (const file of files) {
    const rel = relative(base, file);
    assert.ok(rel === "statusline.js" || rel.startsWith("statusline/"), `${rel} is outside statusline/`);
  }
  assert.ok(files.size >= 3, `${[...files].join(", ")}`);
});
