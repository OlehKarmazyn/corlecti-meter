import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_BLOCK_BYTES } from "../../src/contract/period.js";
import { MAX_BLOCK_BYTES as LAYOUT_MAX_BLOCK_BYTES } from "../../src/sinks/corlecti-map/layout.js";

// The 64 KB block body is one number, in the contract; the layout re-exports it and the publish guard measures with it.

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

test("the block body limit is 65 536 bytes", () => {
  assert.equal(MAX_BLOCK_BYTES, 65_536);
});

test("the layout hands out the contract's constant, not a copy", () => {
  assert.equal(LAYOUT_MAX_BLOCK_BYTES, MAX_BLOCK_BYTES);
});

test("the number 65536 is written once in src/, in the contract", () => {
  const files = sources("src").filter((path) => /\b65_?536\b/.test(readFileSync(path, "utf8")));
  assert.deepEqual(files, [join("src", "contract", "period.ts")]);
  const lines = readFileSync(join("src", "contract", "period.ts"), "utf8")
    .split("\n")
    .filter((line) => /\b65_?536\b/.test(line));
  assert.equal(lines.length, 1);
});
