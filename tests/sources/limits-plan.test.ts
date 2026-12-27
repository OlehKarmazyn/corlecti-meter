import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readPlanTier } from "../../src/sources/limits/plan.js";

// Two fields are read from Claude Code's profile file: `oauthAccount.organizationRateLimitTier` (the raw tier) and
// `oauthAccount.planDisplayName` (Anthropic's own name of the plan). The files
// here are synthetic temp files; nothing reads the real `~/.claude.json`.

function profile(content: string | null): string {
  const path = join(mkdtempSync(join(tmpdir(), "meter-plan-tier-")), ".claude.json");
  if (content !== null) writeFileSync(path, content);
  return path;
}

test("plan tier: the raw tier and Anthropic's display name of the plan", () => {
  const path = profile(
    JSON.stringify({
      oauthAccount: {
        organizationRateLimitTier: "default_claude_max_20x",
        planDisplayName: "Ultra",
        emailAddress: "fake.person@example.test",
      },
    }),
  );
  assert.deepEqual(readPlanTier(path), { tier: "default_claude_max_20x", name: "Ultra" });
});

test("plan tier: each field alone; a missing or non-string or empty one is null", () => {
  assert.deepEqual(
    readPlanTier(profile(JSON.stringify({ oauthAccount: { organizationRateLimitTier: "t" } }))),
    { tier: "t", name: null },
  );
  assert.deepEqual(readPlanTier(profile(JSON.stringify({ oauthAccount: { planDisplayName: "Ultra" } }))), {
    tier: null,
    name: "Ultra",
  });
  assert.deepEqual(
    readPlanTier(
      profile(JSON.stringify({ oauthAccount: { organizationRateLimitTier: 5, planDisplayName: "" } })),
    ),
    { tier: null, name: null },
  );
});

test("plan tier: a missing file, bad JSON or a missing oauthAccount give both null", () => {
  const none = { tier: null, name: null };
  assert.deepEqual(readPlanTier(profile(null)), none);
  assert.deepEqual(readPlanTier(profile("{not json")), none);
  assert.deepEqual(readPlanTier(profile("[]")), none);
  assert.deepEqual(readPlanTier(profile("{}")), none);
  assert.deepEqual(readPlanTier(profile(JSON.stringify({ oauthAccount: null }))), none);
  assert.deepEqual(readPlanTier(profile(JSON.stringify({ oauthAccount: {} }))), none);
});
