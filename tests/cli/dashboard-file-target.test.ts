import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";

test("settings: dashboard --artifact --target <file target> exits 2 and writes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-dash-file-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ publish: [{ name: "files", kind: "file", dir: "~/out" }] }));
  const artifact = join(dir, "artifact");
  let out = "";
  let err = "";
  const code = await main(["dashboard", "--artifact", artifact, "--target", "files", "--config", config], {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  });
  assert.equal(code, 2);
  assert.equal(err, `files is a file target: it writes to ${join(dir, "out")} and has no board\n`);
  assert.equal(out, "");
  assert.equal(existsSync(artifact), false);
});
