import assert from "node:assert/strict";
import { test } from "node:test";
import { artifactPage } from "../../src/sinks/dashboard/artifact.js";
import { waitingPage } from "../../src/sinks/dashboard/local.js";
import { markOf, withMark } from "../../src/sinks/dashboard/page-state.js";
import { awaitRefresh, refreshWait } from "../../src/sinks/dashboard/web/refresh.js";

const AT = Date.parse("2026-10-09T12:00:00Z");

test("the page looks again a little after the time the last refresh took", () => {
  assert.equal(refreshWait(AT, 10_000, AT + 500), 12_000);
});

test("past that time it looks every 3 seconds", () => {
  assert.equal(refreshWait(AT, 10_000, AT + 14_000), 3_000);
});

test("a very slow last refresh does not make the page wait more than half a minute", () => {
  assert.equal(refreshWait(AT, 170_000, AT), 30_000);
});

test("after three minutes the page stops waiting", () => {
  assert.equal(refreshWait(AT, 10_000, AT + 180_000), null);
});

/** The two elements `awaitRefresh` touches: a body with the mark, and the line. */
function page(body: Record<string, string>, now: number) {
  const line = {
    textContent: "",
    hidden: true,
    busy: false,
    classList: {
      toggle: (_name: string, on: boolean) => {
        line.busy = on;
      },
    },
  };
  const waits: number[] = [];
  let reloads = 0;
  const doc = {
    body: { hasAttribute: (n: string) => n in body, getAttribute: (n: string) => body[n] ?? null },
    querySelector: (selector: string) => (selector === "[data-refresh-line]" ? line : null),
  } as unknown as Document;
  awaitRefresh(doc, {
    now: () => now,
    later: (run, ms) => {
      waits.push(ms);
      run();
    },
    reload: () => {
      reloads++;
    },
  });
  return { line, waits, reloads };
}

test("a page being refreshed says so and loads itself again", () => {
  const seen = page({ "data-refresh": "2026-10-09T12:00:00Z", "data-refresh-ms": "4000" }, AT);
  assert.equal(seen.line.textContent, "Reading new logs…");
  assert.equal(seen.line.hidden, false);
  assert.equal(seen.line.busy, true);
  assert.deepEqual(seen.waits, [5_600]);
  assert.equal(seen.reloads, 1);
});

test("a finished page says nothing and never loads itself again", () => {
  const seen = page({ "data-refresh-ms": "4000" }, AT);
  assert.equal(seen.line.hidden, true);
  assert.deepEqual(seen.waits, []);
});

test("a refresh that did not work is said in words, without another load", () => {
  const seen = page({ "data-refresh-failed": "2026-10-09T12:00:00Z" }, AT);
  assert.equal(seen.line.textContent, "New logs could not be read; these are the earlier figures");
  assert.equal(seen.line.busy, false);
  assert.deepEqual(seen.waits, []);
});

test("a mark changes the body element only, so the script's hash in the CSP still fits", () => {
  const plain = waitingPage();
  const marked = withMark(plain, { state: "refreshing", since: "2026-10-09T12:00:00.000Z", tookMs: 4000 });
  assert.equal(marked.replace(/<body[^>]*>/, "<body>"), plain.replace(/<body[^>]*>/, "<body>"));
  assert.deepEqual(markOf(marked), { state: "refreshing", since: "2026-10-09T12:00:00.000Z", tookMs: 4000 });
});

test("a file of another make has no mark", () => {
  assert.equal(markOf("<html>\n<body>\nhello</body></html>"), null);
});

test("the artifact page never loads itself again: it reads the board", () => {
  assert.doesNotMatch(artifactPage("00000000-0000-4000-8000-000000000001"), /awaitRefresh/);
});
