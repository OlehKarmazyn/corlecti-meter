import assert from "node:assert/strict";
import { test } from "node:test";
import { type CacheInput, dueCache } from "../../src/rollup/cache.js";
import { cacheNotice } from "../../src/rollup/notices.js";
import type { OpenWork, SessionFacts } from "../../src/rollup/waiting.js";

// Which sessions are about to lose their one-hour cache. Sunday 20 Dec 2026, 12:00 UTC; the session `s1` made its last request
// at 11:05, so its cache of 180k tokens expires at 12:05. The logs were read at 11:50.

const NOW = "2026-12-20T12:00:00.000Z";
const at = (time: string): string => `2026-12-20T${time}:00.000Z`;

const session = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  sessionId: "s1",
  pid: 501,
  status: "idle",
  statusAt: at("11:06"),
  activeAt: at("11:06"),
  asksPerson: false,
  open: [],
  personAt: at("11:00"),
  ...over,
});

const use = (over = {}) => ({ at: at("11:05"), model: "claude-opus-5-5", hourTokens: 180_000, ...over });

const due = (over: Partial<CacheInput> = {}) =>
  dueCache({
    now: NOW,
    readAt: at("11:50"),
    sessions: [session()],
    uses: new Map([["s1", use()]]),
    said: [],
    ...over,
  });

const OPEN: OpenWork = {
  kind: "background_command",
  callId: "toolu_1",
  inSubAgent: false,
  openedAt: at("11:00"),
  until: null,
};

test("an idle session with a large one-hour cache, 55 minutes after its last request: when it expires and what it costs", () => {
  const [cooling, ...rest] = due().due;
  assert.equal(rest.length, 0);
  assert.equal(cooling?.sessionId, "s1");
  assert.equal(cooling?.pid, 501);
  assert.equal(cooling?.expiresAt, at("12:05"));
  assert.equal(cooling?.tokens, 180_000);
  // writing 180k into the one-hour cache of Opus 5.5 instead of reading it
  assert.ok(Math.abs((cooling?.usd ?? 0) - 1.404) < 0.001, String(cooling?.usd));
});

test("a session that waits for an answer is told of too", () => {
  assert.equal(due({ sessions: [session({ status: "waiting", asksPerson: true })] }).due.length, 1);
});

test("silent: at work, with something open, or active since the logs were read", () => {
  for (const [why, over] of [
    ["busy", { status: "busy" }],
    ["a command goes on after the turn", { status: "shell" }],
    ["something is open", { open: [OPEN] }],
    ["it worked again since the last read", { activeAt: at("11:55") }],
    ["nothing is known of its activity", { activeAt: null }],
  ] as [string, Partial<SessionFacts>][]) {
    assert.deepEqual(due({ sessions: [session(over)] }).due, [], why);
  }
  assert.deepEqual(due({ readAt: null }).due, [], "the logs were never read");
});

test("silent: too early, too late, a small cache, no one-hour cache or no request at all", () => {
  for (const [why, uses] of [
    ["49 minutes ago", [["s1", use({ at: at("11:11") })]]],
    ["an hour ago: it has expired", [["s1", use({ at: at("11:00") })]]],
    ["under 100k", [["s1", use({ hourTokens: 99_999 })]]],
    ["a five-minute cache", [["s1", use({ hourTokens: 0 })]]],
    ["no request", []],
  ] as [string, [string, ReturnType<typeof use>][]][]) {
    assert.deepEqual(due({ uses: new Map(uses) }).due, [], why);
  }
  assert.equal(due({ uses: new Map([["s1", use({ at: at("11:10") })]]) }).due.length, 1, "50 minutes");
  assert.equal(due({ uses: new Map([["s1", use({ hourTokens: 100_000 })]]) }).due.length, 1);
});

test("once per idle stretch: a request after the notice begins a new one", () => {
  const first = due();
  assert.deepEqual(first.said, [{ key: "s1", at: NOW }]);
  assert.deepEqual(due({ said: first.said }).due, []);
  const again = due({
    now: at("13:00"),
    readAt: at("12:50"),
    sessions: [session({ activeAt: at("12:06") })],
    uses: new Map([["s1", use({ at: at("12:05") })]]),
    said: first.said,
  });
  assert.equal(again.due.length, 1);
  assert.deepEqual(again.said, [{ key: "s1", at: at("13:00") }]);
});

test("a model without a price gives no sum", () => {
  const [cooling] = due({ uses: new Map([["s1", use({ model: "claude-unheard-of" })]]) }).due;
  assert.equal(cooling?.usd, null);
});

const cooling = (project: string | null, expiresAt: string, usd: number | null = 1.8) => ({
  project,
  expiresAt,
  tokens: 180_000,
  usd,
});

test("the words for one session: when, how much is written anew and what that costs", () => {
  assert.deepEqual(cacheNotice([cooling("my-app", "2026-12-20T15:20:40.000Z")], "UTC"), {
    title: "The cache of my-app expires soon",
    body: "At 15:20. After that its 180k tokens are written anew, about $1.80 at API prices.",
  });
  assert.deepEqual(cacheNotice([cooling(null, at("15:20"), null)], "Europe/Warsaw"), {
    title: "The cache of A session expires soon",
    body: "At 16:20. After that its 180k tokens are written anew.",
  });
  const large = { ...cooling("my-app", at("15:20"), null), tokens: 1_240_000 };
  assert.match(cacheNotice([large], "UTC").body, /its 1\.2M tokens are written anew\.$/);
});

test("several sessions are one notice, the first to expire first", () => {
  const two = [cooling("blog", at("15:24")), cooling("my-app", at("15:20"))];
  assert.deepEqual(cacheNotice(two, "UTC"), {
    title: "The cache of 2 sessions expires soon",
    body: "my-app at 15:20, blog at 15:24.",
  });
  const many = ["a", "b", "c", "d", "e"].map((name, i) => cooling(name, at(`15:2${i}`)));
  assert.equal(cacheNotice(many, "UTC").body, "a at 15:20, b at 15:21, c at 15:22, d at 15:23, …");
});
