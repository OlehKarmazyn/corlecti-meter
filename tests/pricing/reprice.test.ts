import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { pricingTable, valueMultiple } from "../../src/pricing/cost.js";
import { getMeta, openStore, setMeta } from "../../src/store/index.js";

async function run(argv: string[], dir: string): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: (text: string) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  };
  const code = await main(argv, io);
  return { code, out, err };
}

test("reprice --dry-run --json on a missing store reports the bump and creates nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-reprice-"));
  const db = join(dir, "m.db");
  const result = await run(["reprice", "--dry-run", "--json", "--db", db], dir);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    `{"fromVersion":"","models":23,"toVersion":"${pricingTable().version}","wouldWrite":true}\n`,
  );
  assert.equal(existsSync(db), false);
});

test("reprice --dry-run on an existing store leaves meta and pricing untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-reprice-"));
  const db = join(dir, "m.db");
  const store = openStore(db);
  setMeta(store, "pricing_version", "2025-01-01");
  store.close();
  const result = await run(["reprice", "--dry-run", "--json", "--db", db], dir);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /"fromVersion":"2025-01-01"/);
  assert.match(result.out, /"wouldWrite":true/);
  const after = openStore(db);
  assert.equal(getMeta(after, "pricing_version"), "2025-01-01");
  assert.equal(getMeta(after, "republish_pending"), null);
  assert.equal(after.db.prepare("SELECT count(*) AS n FROM pricing").get()?.n, 0);
  after.close();
});

test("reprice sets pricing_version and republish_pending; the second run is a no-op with the same keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-reprice-"));
  const db = join(dir, "m.db");
  const version = pricingTable().version;
  const first = await run(["reprice", "--json", "--db", db], dir);
  assert.equal(first.code, 0, first.err);
  assert.equal(first.out, `{"fromVersion":"","models":23,"toVersion":"${version}","wouldWrite":true}\n`);
  const store = openStore(db);
  assert.equal(getMeta(store, "pricing_version"), version);
  assert.equal(getMeta(store, "republish_pending"), version);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM pricing").get()?.n, 23);
  store.close();
  const second = await run(["reprice", "--json", "--db", db], dir);
  assert.equal(second.code, 0, second.err);
  assert.equal(
    second.out,
    `{"fromVersion":"${version}","models":23,"toVersion":"${version}","wouldWrite":false}\n`,
  );
});

test("reprice prints a plain line without --json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-reprice-"));
  const result = await run(["reprice", "--dry-run", "--db", join(dir, "m.db")], dir);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /dry run/);
  assert.match(result.out, new RegExp(pricingTable().version));
});

test("valueMultiple: ratio of API-equivalent spend to the plan price; null without a plan price", () => {
  assert.equal(valueMultiple(460, 200), 2.3);
  assert.equal(valueMultiple(460, null), null);
  assert.equal(valueMultiple(460, 0), null);
});

test("the first writing ingest stamps an empty store with the embedded price version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-reprice-"));
  const db = join(dir, "m.db");
  const root = mkdtempSync(join(tmpdir(), "meter-reprice-root-"));
  mkdirSync(join(root, "projects"));
  const result = await run(["ingest", "--root", root, "--db", db], dir);
  assert.equal(result.code, 0, result.err);
  const store = openStore(db);
  assert.equal(getMeta(store, "pricing_version"), pricingTable().version);
  assert.equal(getMeta(store, "republish_pending"), null);
  store.close();
});
