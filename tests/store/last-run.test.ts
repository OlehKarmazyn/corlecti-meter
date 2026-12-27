import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, setMeta } from "../../src/store/index.js";
import { readLastRun, writeLastRun } from "../../src/store/last-run.js";

function storeWith(value: string | null) {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-last-run-")), "m.db"));
  if (value !== null) setMeta(store, "last_run:default", value);
  return store;
}

test("a run the store never saw reads as null", () => {
  const store = storeWith(null);
  assert.equal(readLastRun(store, "default"), null);
  store.close();
});

test("a written run reads back as it was written", () => {
  const store = storeWith(null);
  writeLastRun(store, "default", { at: "2026-10-09T12:00:00.000Z", outcome: "refused" });
  assert.deepEqual(readLastRun(store, "default"), { at: "2026-10-09T12:00:00.000Z", outcome: "refused" });
  store.close();
});

test("an unknown outcome with a valid time reads as failed and keeps the time", () => {
  const store = storeWith(JSON.stringify({ at: "2026-10-09T12:00:00.000Z", outcome: "weird" }));
  assert.deepEqual(readLastRun(store, "default"), { at: "2026-10-09T12:00:00.000Z", outcome: "failed" });
  store.close();
});

test("a known outcome with a time that is not a time reads as failed with an empty time", () => {
  const store = storeWith(JSON.stringify({ at: "yesterday-ish", outcome: "ok" }));
  assert.deepEqual(readLastRun(store, "default"), { at: "", outcome: "failed" });
  store.close();
});

test("a row of the wrong shape reads as failed with an empty time, never as no run", () => {
  for (const value of ['{"at":5,"outcome":"ok"}', '{"outcome":"ok"}', "[]", "null", "7", "garbage", ""]) {
    const store = storeWith(value);
    assert.deepEqual(readLastRun(store, "default"), { at: "", outcome: "failed" }, JSON.stringify(value));
    store.close();
  }
});
