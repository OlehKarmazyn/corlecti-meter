import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { runIngest, settleNotUnderstood } from "../../src/sources/ingest.js";
import type { ParsedFile, Source } from "../../src/sources/types.js";
import { openStore, type Store } from "../../src/store/index.js";
import { readNotUnderstood } from "../../src/store/sources.js";

// The note about records nobody understood goes when a newer parser has read them. An unchanged file is not read again by the
// same parser, so a run that met nothing odd is no proof by itself.

const NOTHING: ParsedFile = { requests: [], events: [], prompts: [], sessions: [], skippedLines: 0 };
const ODD: ParsedFile = { ...NOTHING, skippedLines: 3, notUnderstood: { records: 3, version: "2.9.1" } };

/** A source over files a, b, c; `odd` names those this version of the parser does not understand. */
function source(parserVersion: number, odd: string[]): Source {
  return {
    name: "fake",
    parserVersion,
    discover: () => ["a", "b", "c"].map((path) => ({ path, size: 1, mtime: 1 })),
    parse(file) {
      return odd.includes(file.path) ? ODD : NOTHING;
    },
  };
}

function newStore(): Store {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-understood-")), "m.db"));
}

function run(store: Store, of: Source): void {
  const result = runIngest(of, "/", { reader: store, writer: store });
  settleNotUnderstood(store, of, result, "2026-10-09T12:00:00.000Z");
}

test("the next run of the same parser reads nothing again and leaves the note", () => {
  const store = newStore();
  run(store, source(1, ["b"]));
  run(store, source(1, ["b"]));
  assert.deepEqual(readNotUnderstood(store), {
    at: "2026-10-09T12:00:00.000Z",
    records: 3,
    version: "2.9.1",
    parser: 1,
  });
  store.close();
});

test("a newer parser that understands every file takes the note away", () => {
  const store = newStore();
  run(store, source(1, ["b"]));
  run(store, source(2, []));
  assert.equal(readNotUnderstood(store), null);
  store.close();
});

test("a newer parser that does not understand one of them keeps it, now as its own", () => {
  const store = newStore();
  run(store, source(1, ["b"]));
  run(store, source(2, ["b"]));
  run(store, source(2, ["b"]));
  assert.equal(readNotUnderstood(store)?.parser, 2);
  store.close();
});

test("a newer parser whose run left a file unread keeps it until that file is read", () => {
  const store = newStore();
  run(store, source(1, ["b"]));
  const clean = source(2, []);
  const shut: Source = {
    ...clean,
    parse(file) {
      if (file.path === "b") throw Object.assign(new Error("denied"), { code: "EACCES" });
      return NOTHING;
    },
  };
  run(store, shut);
  assert.equal(readNotUnderstood(store)?.parser, 1);
  run(store, clean);
  assert.equal(readNotUnderstood(store), null);
  store.close();
});

test("a run that is cut off after a file it did not understand has written the note", async () => {
  const store = newStore();
  run(store, source(1, ["a"]));
  await pause(5);
  // `runIngest` lets an error through that is no failed read only when it comes from the store: the odd file is recorded by then
  store.db.exec(
    "CREATE TRIGGER die BEFORE INSERT ON files WHEN NEW.path = 'b' BEGIN SELECT RAISE(ABORT, 'x'); END",
  );
  assert.throws(() => run(store, source(2, ["a"])));
  store.db.exec("DROP TRIGGER die");
  run(store, source(2, ["a"]));
  assert.equal(readNotUnderstood(store)?.parser, 2);
  store.close();
});

test("an older parser never takes away the note of a newer one", () => {
  const store = newStore();
  run(store, source(2, ["b"]));
  run(store, source(1, []));
  assert.equal(readNotUnderstood(store)?.parser, 2);
  store.close();
});

test("a note of both: the older one writes last, and the newer one still does not take it for read", () => {
  const store = newStore();
  run(store, source(2, ["b"]));
  run(store, { ...source(1, ["d"]), discover: () => [{ path: "d", size: 1, mtime: 1 }] });
  run(store, source(2, []));
  assert.equal(readNotUnderstood(store)?.parser, 2);
  store.close();
});

test("a note without a parser version, of a program before this one, stays until it is too old to show", () => {
  const store = newStore();
  store.db
    .prepare("INSERT INTO meta (key, value) VALUES ('not_understood', ?)")
    .run('{"at":"2026-10-09T12:00:00.000Z","records":1,"version":null}');
  run(store, source(2, []));
  assert.equal(readNotUnderstood(store)?.parser, null);
  store.close();
});

test("a folder that is read for the first time by a newer parser: other roots are read again at their next run", () => {
  const store = newStore();
  run(store, source(1, ["b"]));
  // `meter ingest --root <another folder>` with the new program: it takes the note away too early
  run(store, { ...source(2, []), discover: () => [{ path: "z", size: 1, mtime: 1 }] });
  assert.equal(readNotUnderstood(store), null);
  // and the next run over the usual folder brings it back, since every file there is read again
  run(store, source(2, ["b"]));
  assert.equal(readNotUnderstood(store)?.parser, 2);
  store.close();
});
