import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, type Store } from "../../src/store/index.js";
import { keepClickTarget, readClickTarget } from "../../src/store/notices.js";

// Where a click on a notification goes back to: kept under the key the notification carries.

const NOW = "2026-12-20T12:00:00.000Z";
const CURSOR = { bundleId: "com.todesktop.230313mzl4w4u92", folder: "/work/shop" };

const store = (): Store => openStore(join(mkdtempSync(join(tmpdir(), "meter-clicks-")), "m.db"));

test("a target is read back by its key, and only by it", () => {
  const s = store();
  keepClickTarget(s, "00000000000000a1", CURSOR, NOW);
  keepClickTarget(s, "00000000000000a2", { bundleId: "com.apple.Terminal" }, NOW);
  assert.deepEqual(readClickTarget(s, "00000000000000a1", NOW), CURSOR);
  assert.deepEqual(readClickTarget(s, "00000000000000a2", NOW), { bundleId: "com.apple.Terminal" });
  assert.equal(readClickTarget(s, "00000000000000a3", NOW), null);
  s.close();
});

test("the newest 100 targets are kept", () => {
  const s = store();
  for (let i = 0; i <= 100; i++) keepClickTarget(s, `key${i}`, CURSOR, NOW);
  assert.equal(readClickTarget(s, "key0", NOW), null);
  assert.deepEqual(readClickTarget(s, "key1", NOW), CURSOR);
  assert.deepEqual(readClickTarget(s, "key100", NOW), CURSOR);
  s.close();
});

test("a target older than 14 days is not given, and the next one kept drops it", () => {
  const s = store();
  keepClickTarget(s, "old", CURSOR, "2026-12-06T12:00:00.000Z");
  assert.deepEqual(readClickTarget(s, "old", NOW), CURSOR);
  assert.equal(readClickTarget(s, "old", "2026-12-20T12:00:01.000Z"), null);
  keepClickTarget(s, "new", CURSOR, "2026-12-20T12:00:01.000Z");
  assert.doesNotMatch(
    String(s.db.prepare("SELECT value FROM meta WHERE key = 'click_targets'").get()?.value),
    /"old"/,
  );
  s.close();
});
