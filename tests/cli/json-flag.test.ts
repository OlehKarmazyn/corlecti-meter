import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";

async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const dir = mkdtempSync(join(tmpdir(), "meter-json-flag-"));
  let out = "";
  let err = "";
  const code = await main(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  });
  return { code, out, err };
}

for (const argv of [
  ["sync", "--json", "--dry-run"],
  ["map", "init", "--json", "--dry-run", "--board-id", "b1"],
  ["report", "--json"],
]) {
  test(`meter ${argv.slice(0, argv[0] === "map" ? 2 : 1).join(" ")} --json is a usage error: the command has no JSON output`, async () => {
    const result = await run(argv);
    assert.equal(result.code, 2);
    assert.match(result.err, /--json/);
    assert.equal(result.out, "");
  });
}

for (const argv of [
  ["doctor", "--json", "--dry-run"],
  ["status", "--json", "--dry-run"],
]) {
  test(`meter ${argv[0]} --json is still accepted`, async () => {
    const result = await run(argv);
    assert.equal(result.code, 0, result.err);
  });
}
