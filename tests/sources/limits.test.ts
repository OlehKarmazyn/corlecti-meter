import assert from "node:assert/strict";
import { test } from "node:test";
import { ClaudeCodeTokenError } from "../../src/secrets/index.js";
import { fetchLimits, LimitsShapeError, parseUsage, USAGE_URL } from "../../src/sources/limits/index.js";

// The usage endpoint's answer, parsed; the fetch and the token reader are injected, so nothing here touches the network or
// the Keychain. The token is a fake (`cc_test_fake_token`).

test("parse: a recorded body gives the known windows as percents with ISO reset times; unknown keys are counted", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 12.0, resets_at: "2026-12-01T15:00:00.123456+00:00" },
    seven_day: { utilization: 63.0, resets_at: "2026-12-05T09:00:00+00:00" },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 4.5, resets_at: "2026-12-05T09:00:00+00:00" },
    iguana_necktie: null,
    extra_usage: { is_enabled: false, monthly_limit: null },
  });
  assert.deepEqual(parsed, {
    windows: [
      { window: "five_hour", utilization: 12, resetsAt: "2026-12-01T15:00:00.123Z" },
      { window: "seven_day", utilization: 63, resetsAt: "2026-12-05T09:00:00.000Z" },
      { window: "seven_day_sonnet", utilization: 4.5, resetsAt: "2026-12-05T09:00:00.000Z" },
    ],
    ignored: 3,
    breakdown: null,
    breakdownSkipped: 0,
    scopedSkipped: 0,
  });
});

test("parse: a window with resets_at null keeps its figure and no reset time", () => {
  const parsed = parseUsage({
    five_hour: { utilization: 0, resets_at: null },
    seven_day: { utilization: 63, resets_at: "2026-12-05T09:00:00+00:00" },
  });
  assert.deepEqual(parsed.windows[0], { window: "five_hour", utilization: 0, resetsAt: null });
});

test("parse: a body without five_hour or seven_day is a shape error", () => {
  assert.throws(() => parseUsage({ seven_day: { utilization: 63, resets_at: null } }), LimitsShapeError);
  assert.throws(() => parseUsage({ five_hour: { utilization: 1, resets_at: null } }), LimitsShapeError);
});

test("parse: both main windows null is a shape error (no figure to show)", () => {
  assert.throws(() => parseUsage({ five_hour: null, seven_day: null }), LimitsShapeError);
});

test("parse: a known window whose utilization is not a number is a shape error", () => {
  assert.throws(
    () =>
      parseUsage({
        five_hour: { utilization: "12", resets_at: null },
        seven_day: { utilization: 63, resets_at: null },
      }),
    LimitsShapeError,
  );
});

test("parse: a reset time that is not a date is a shape error", () => {
  assert.throws(
    () =>
      parseUsage({
        five_hour: { utilization: 12, resets_at: "soon" },
        seven_day: { utilization: 63, resets_at: null },
      }),
    LimitsShapeError,
  );
});

test("parse: an array or a string is a shape error", () => {
  assert.throws(() => parseUsage([]), LimitsShapeError);
  assert.throws(() => parseUsage("five_hour"), LimitsShapeError);
});

const BODY = JSON.stringify({
  five_hour: { utilization: 12, resets_at: "2026-12-01T15:00:00+00:00" },
  seven_day: { utilization: 63, resets_at: "2026-12-05T09:00:00+00:00" },
});

test("fetch: one GET to the usage endpoint with the bearer token and the oauth beta header", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const outcome = await fetchLimits({
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(BODY, { status: 200 });
    },
    readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
  });
  assert.equal(outcome.kind, "ok");
  assert.equal(USAGE_URL, "https://api.anthropic.com/api/oauth/usage");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://api.anthropic.com/api/oauth/usage");
  assert.equal(calls[0]?.init?.method, "GET");
  const headers = new Headers(calls[0]?.init?.headers);
  assert.equal(headers.get("authorization"), "Bearer cc_test_fake_token");
  assert.equal(headers.get("anthropic-beta"), "oauth-2025-04-20");
});

test("fetch: an expired token is the state expired and nothing is fetched", async () => {
  let fetched = 0;
  const outcome = await fetchLimits({
    fetch: async () => {
      fetched++;
      return new Response(BODY);
    },
    readToken: async () => ({ state: "expired" }),
  });
  assert.deepEqual(outcome, { kind: "expired" });
  assert.equal(fetched, 0);
});

for (const status of [401, 429, 500]) {
  test(`fetch: HTTP ${status} is a failure named by its status, without the body or the token`, async () => {
    const outcome = await fetchLimits({
      fetch: async () => new Response('{"error":"cc_test_fake_token is bad"}', { status }),
      readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    });
    assert.deepEqual(outcome, { kind: "failed", reason: `HTTP ${status}` });
  });
}

test("fetch: a network error is 'endpoint unreachable', never the error's own text", async () => {
  const outcome = await fetchLimits({
    fetch: async () => {
      throw new Error("connect failed for Bearer cc_test_fake_token");
    },
    pause: async () => {},
    readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
  });
  assert.deepEqual(outcome, { kind: "failed", reason: "endpoint unreachable" });
});

const noAnswer = (code: string): TypeError =>
  new TypeError("fetch failed", { cause: Object.assign(new Error("socket"), { code }) });

test("fetch: a request that got no answer is sent once more after a pause, and that answer counts", async () => {
  const steps: string[] = [];
  const outcome = await fetchLimits({
    fetch: async () => {
      steps.push("fetch");
      if (steps.length === 1) throw noAnswer("ECONNRESET");
      return new Response(BODY);
    },
    readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    pause: async () => {
      steps.push("pause");
    },
  });
  assert.equal(outcome.kind, "ok");
  assert.deepEqual(steps, ["fetch", "pause", "fetch"]);
});

test("fetch: two requests without an answer are a failure that names the error code, and there is no third", async () => {
  let fetched = 0;
  const outcome = await fetchLimits({
    fetch: async () => {
      fetched++;
      throw noAnswer("UND_ERR_CONNECT_TIMEOUT");
    },
    readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    pause: async () => {},
  });
  assert.deepEqual(outcome, {
    kind: "failed",
    reason: "endpoint unreachable",
    code: "UND_ERR_CONNECT_TIMEOUT",
  });
  assert.equal(fetched, 2);
});

test("fetch: a request that waited its whole time limit is not sent again", async () => {
  let fetched = 0;
  const outcome = await fetchLimits({
    fetch: async () => {
      fetched++;
      throw new DOMException("too slow", "TimeoutError");
    },
    readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    pause: async () => {},
  });
  assert.deepEqual(outcome, { kind: "failed", reason: "endpoint unreachable" });
  assert.equal(fetched, 1);
});

test("fetch: a redirect and an answer that is not HTTP are not asked again", async () => {
  for (const failure of [
    new TypeError("fetch failed", { cause: new Error("unexpected redirect") }),
    noAnswer("HPE_INVALID_CONSTANT"),
  ]) {
    let fetched = 0;
    const outcome = await fetchLimits({
      fetch: async () => {
        fetched++;
        throw failure;
      },
      readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
      pause: async () => {},
    });
    assert.equal(outcome.kind, "failed");
    assert.equal(fetched, 1);
  }
});

test("fetch: an HTTP error is an answer and is not asked again", async () => {
  let fetched = 0;
  const outcome = await fetchLimits({
    fetch: async () => {
      fetched++;
      return new Response("", { status: 429 });
    },
    readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    pause: async () => {},
  });
  assert.deepEqual(outcome, { kind: "failed", reason: "HTTP 429" });
  assert.equal(fetched, 1);
});

test("fetch: a body that is not JSON or not the known shape is 'unexpected answer'", async () => {
  for (const body of ["<html>", '{"seven_day":null}']) {
    const outcome = await fetchLimits({
      fetch: async () => new Response(body, { status: 200 }),
      readToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    });
    assert.deepEqual(outcome, { kind: "failed", reason: "unexpected answer" }, body);
  }
});

test("fetch: a Keychain refusal is a failure with the reader's fixed phrase, and nothing is fetched", async () => {
  let fetched = 0;
  const outcome = await fetchLimits({
    fetch: async () => {
      fetched++;
      return new Response(BODY);
    },
    readToken: async () => {
      throw new ClaudeCodeTokenError("Keychain refused");
    },
  });
  assert.deepEqual(outcome, { kind: "failed", reason: "Keychain refused" });
  assert.equal(fetched, 0);
});

test("fetch: any other error of the reader is 'sign-in not read', never its text", async () => {
  const outcome = await fetchLimits({
    fetch: async () => new Response(BODY),
    readToken: async () => {
      throw new Error("cc_test_fake_token");
    },
  });
  assert.deepEqual(outcome, { kind: "failed", reason: "sign-in not read" });
});
