import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// The rules run outside Node too (the page, the menu bar), so they reach for nothing; and the program's inner folders take a
// rule from `rules/`, never from the page's code.

const sources = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[])
    .filter((file) => file.endsWith(".ts"))
    .map((file) => join(dir, file));

/** The module each `import` or `export ... from` of a file names, with the words before it. */
const imports = (file: string): { head: string; from: string }[] =>
  [...readFileSync(file, "utf8").matchAll(/^(?:import|export)\b([^;]*?)\bfrom\s*"([^"]+)";/gm)].map(
    (found) => ({
      head: (found[1] ?? "").trim(),
      from: found[2] ?? "",
    }),
  );

test("a rule imports only its neighbours and the types of the contract, and reads no clock", () => {
  const files = sources("src/rules");
  assert.ok(files.length >= 10);
  for (const file of files) {
    for (const { head, from } of imports(file)) {
      const neighbour = /^\.\/[a-z0-9-]+\.js$/.test(from);
      const type = head.startsWith("type") && /^\.\.\/contract\/[a-z0-9-]+\.js$/.test(from);
      assert.ok(neighbour || type, `${file} imports ${head} from ${from}`);
    }
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /["'`]node:|\brequire\(|Date\.now\(|new Date\(\)/, file);
  }
});

test("the terminal, the rollup, the prices and the store take nothing from the page's code but the board's needs", () => {
  const found = ["src/cli", "src/rollup", "src/pricing", "src/store"].flatMap(sources).flatMap((file) =>
    imports(file)
      .filter(({ from }) => /(^|\/)web\//.test(from))
      .map(({ from }) => `${file} <- ${from}`),
  );
  assert.deepEqual(found, ["src/cli/tables.ts <- ../sinks/dashboard/web/needs.js"]);
});
