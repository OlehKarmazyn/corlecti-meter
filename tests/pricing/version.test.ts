import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pricingTable } from "../../src/pricing/cost.js";
import {
  applyReprice,
  assertPricingCurrent,
  ensurePricingVersion,
  PricingVersionMismatchError,
  planReprice,
  pricingState,
} from "../../src/pricing/version.js";
import { getMeta, openStore, type Store, setMeta } from "../../src/store/index.js";

function tempStore(): Store {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-version-")), "m.db"));
}

test("version guard: a fresh store is unstamped and refuses cost reads until ensurePricingVersion stamps it", () => {
  const store = tempStore();
  const embedded = pricingTable().version;
  assert.deepEqual(pricingState(store), { embedded, stored: null });
  assert.throws(() => assertPricingCurrent(store), PricingVersionMismatchError);
  ensurePricingVersion(store);
  assert.deepEqual(pricingState(store), { embedded, stored: embedded });
  assertPricingCurrent(store);
  const rows = store.db.prepare("SELECT count(*) AS n FROM pricing WHERE version = ?").get(embedded);
  assert.equal(rows?.n, Object.keys(pricingTable().models).length);
  assert.equal(getMeta(store, "republish_pending"), null);
  store.close();
});

test("version guard: ensurePricingVersion never overwrites a different stored version", () => {
  const store = tempStore();
  setMeta(store, "pricing_version", "2025-01-01");
  ensurePricingVersion(store);
  assert.equal(pricingState(store).stored, "2025-01-01");
  store.close();
});

test("version guard: a table that adds a model moves the store by itself and flags no republish", () => {
  const store = tempStore();
  const embedded = pricingTable().version;
  ensurePricingVersion(store);
  store.db.prepare("DELETE FROM pricing WHERE model = 'claude-opus-5-6'").run();
  store.db.prepare("UPDATE pricing SET version = '2025-01-01'").run();
  setMeta(store, "pricing_version", "2025-01-01");
  ensurePricingVersion(store);
  assert.deepEqual(pricingState(store), { embedded, stored: embedded });
  const row = store.db.prepare("SELECT input FROM pricing WHERE model = 'claude-opus-5-6'").get();
  assert.equal(row?.input, 4);
  assert.equal(getMeta(store, "republish_pending"), null);
  store.close();
});

test("version guard: a table that changes one stored price does not move the store by itself", () => {
  const store = tempStore();
  ensurePricingVersion(store);
  store.db.prepare("UPDATE pricing SET cache_read = 0.3 WHERE model = 'claude-sonnet-5-5'").run();
  setMeta(store, "pricing_version", "2025-01-01");
  ensurePricingVersion(store);
  assert.equal(pricingState(store).stored, "2025-01-01");
  assert.throws(() => assertPricingCurrent(store), PricingVersionMismatchError);
  store.close();
});

test("version guard: a table that no longer has a stored model does not move the store by itself", () => {
  const store = tempStore();
  ensurePricingVersion(store);
  store.db
    .prepare(
      `INSERT INTO pricing (model, input, output, cache_read, cache_w5m, cache_w1h, version)
       VALUES ('claude-later-9', 1, 5, 0.1, 1.25, 2, '2027-01-01')`,
    )
    .run();
  setMeta(store, "pricing_version", "2027-01-01");
  ensurePricingVersion(store);
  assert.equal(pricingState(store).stored, "2027-01-01");
  store.close();
});

test("version guard: stored differing from embedded throws naming both, until reprice", () => {
  const store = tempStore();
  const embedded = pricingTable().version;
  setMeta(store, "pricing_version", "2025-01-01");
  assert.throws(
    () => assertPricingCurrent(store),
    (error: unknown) => {
      assert.ok(error instanceof PricingVersionMismatchError);
      assert.match(error.message, /2025-01-01/);
      assert.match(error.message, new RegExp(embedded));
      assert.match(error.message, /meter reprice/);
      return true;
    },
  );
  const result = applyReprice(store);
  assert.deepEqual(result, { fromVersion: "2025-01-01", models: 23, toVersion: embedded, wouldWrite: true });
  assertPricingCurrent(store);
  assert.equal(getMeta(store, "republish_pending"), embedded);
  store.close();
});

test("reprice: a second apply is a no-op that writes nothing", () => {
  const store = tempStore();
  const embedded = pricingTable().version;
  applyReprice(store);
  store.db.prepare("DELETE FROM meta WHERE key = 'republish_pending'").run();
  const again = applyReprice(store);
  assert.deepEqual(again, { fromVersion: embedded, models: 23, toVersion: embedded, wouldWrite: false });
  assert.equal(getMeta(store, "republish_pending"), null);
  store.close();
});

test("reprice: planReprice reads without writing, also with no store at all", () => {
  const store = tempStore();
  const embedded = pricingTable().version;
  assert.deepEqual(planReprice(store), {
    fromVersion: "",
    models: 23,
    toVersion: embedded,
    wouldWrite: true,
  });
  assert.equal(getMeta(store, "pricing_version"), "");
  assert.deepEqual(planReprice(null), { fromVersion: "", models: 23, toVersion: embedded, wouldWrite: true });
  store.close();
});
