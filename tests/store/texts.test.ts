import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanRemote, limited, usageRest } from "../../src/store/texts.js";

// What of a log is kept at all: a remote without its secrets, what a usage object says beyond its counts, no text over its limit.

test("cleanRemote: the forms of git stay as they are, without user, query and fragment", () => {
  for (const [given, kept] of [
    ["https://github.com/org/repo.git", "https://github.com/org/repo.git"],
    ["https://someone:ghp_tok3n@github.com/org/repo.git", "https://github.com/org/repo.git"],
    ["https://ghp_tok3n@github.com/org/repo.git", "https://github.com/org/repo.git"],
    ["https://user:pa%40ss@example.com/org/repo", "https://example.com/org/repo"],
    ["https://user:p@ss@example.com/org/repo", "https://example.com/org/repo"],
    ["ssh://git@github.com:22/org/repo.git", "ssh://github.com:22/org/repo.git"],
    ["git@github.com:org/repo.git", "github.com:org/repo.git"],
    ["user:secret@host.example:org/repo", "host.example:org/repo"],
    ["github.com:org/repo.git", "github.com:org/repo.git"],
    ["https://example.com/org/repo.git?token=abc", "https://example.com/org/repo.git"],
    ["https://example.com/org/repo.git#token=abc", "https://example.com/org/repo.git"],
  ] as const) {
    assert.equal(cleanRemote(given), kept, given);
  }
});

test("cleanRemote: a password that holds a slash, a question mark or a hash leaves nothing of the remote", () => {
  for (const given of [
    "https://user:pa/ss@example.com/org/repo",
    "https://user:pa?ss@example.com/org/repo",
    "https://user:pa#ss@example.com/org/repo",
    "https://user:secret/repo",
    "user:pa/ss@host.example:org/repo",
    "user:pa?ss@host.example:org/repo",
  ]) {
    assert.equal(cleanRemote(given), null, given);
  }
});

test("cleanRemote: a local path, a helper, a file url, an IPv6 host and a text with a space or a line break are not kept", () => {
  for (const given of [
    null,
    "",
    "/Users/you/repo.git",
    "../repo",
    "file:///Users/you/repo.git",
    "ext::sh -c 'echo secret'",
    "ext::command",
    "https://[2001:db8::1]/org/repo",
    "https://[::1]/org/repo",
    "https://example.com/org/repo\n",
    "https://example.com/org repo",
    "https://example.com/org/repo\u0007",
    "https://example.com",
  ]) {
    assert.equal(cleanRemote(given), null, JSON.stringify(given));
  }
});

test("cleanRemote: 500 characters are kept, 501 are not", () => {
  const head = "https://example.com/";
  const fits = head + "a".repeat(500 - head.length);
  assert.equal(cleanRemote(fits), fits);
  assert.equal(cleanRemote(`${fits}a`), null);
});

test("cleanRemote: what it keeps it keeps again", () => {
  const kept = cleanRemote("https://someone:tok@example.com/org/repo.git?x=1") as string;
  assert.equal(cleanRemote(kept), kept);
});

const COUNTS = {
  input_tokens: 10,
  output_tokens: 20,
  cache_read_input_tokens: 30,
  cache_creation_input_tokens: 40,
  cache_creation: { ephemeral_5m_input_tokens: 40, ephemeral_1h_input_tokens: 0 },
  output_tokens_details: { thinking_tokens: 5 },
  service_tier: "standard",
  speed: "standard",
};

test("usageRest: a usage of counts, tier and speed alone is nothing", () => {
  assert.equal(usageRest(COUNTS), null);
});

test("usageRest: a field that nobody reads stays, a nested one beside the counts too", () => {
  assert.equal(
    usageRest({
      ...COUNTS,
      server_tool_use: { web_search_requests: 2 },
      inference_geo: "eu",
      cache_creation: { ephemeral_5m_input_tokens: 40, something_new: 7 },
    }),
    '{"cache_creation":{"something_new":7},"server_tool_use":{"web_search_requests":2},"inference_geo":"eu"}',
  );
});

test("usageRest: one iteration that says the outer counts again loses them", () => {
  const same = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30 };
  assert.equal(usageRest({ ...COUNTS, iterations: [same] }), null);
  assert.equal(
    usageRest({ ...COUNTS, iterations: [{ ...same, type: "message" }] }),
    '{"iterations":[{"type":"message"}]}',
  );
});

test("usageRest: an iteration with another count, and two iterations, stay whole", () => {
  assert.equal(
    usageRest({ ...COUNTS, iterations: [{ input_tokens: 11 }] }),
    '{"iterations":[{"input_tokens":11}]}',
  );
  assert.equal(
    usageRest({ ...COUNTS, iterations: [{ input_tokens: 10 }, { input_tokens: 10 }] }),
    '{"iterations":[{"input_tokens":10},{"input_tokens":10}]}',
  );
});

test("usageRest: over 1,000 characters is not kept, and what is no object is nothing", () => {
  const long = "x".repeat(1000 - '{"note":""}'.length);
  assert.equal(usageRest({ note: long })?.length, 1000);
  assert.equal(usageRest({ note: `${long}x` }), null);
  for (const given of [null, undefined, 3, "text", [1]]) assert.equal(usageRest(given), null);
});

test("limited: a text over its limit is not kept, and none is cut", () => {
  assert.equal(limited("abc", 3), "abc");
  assert.equal(limited("abcd", 3), null);
  assert.equal(limited(null, 3), null);
});
