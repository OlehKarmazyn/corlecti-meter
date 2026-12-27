import { readFileSync } from "node:fs";
import type { PlanProfile } from "../../store/limits.js";

// The subscription plan of the account (config `limits`): Claude Code keeps the account profile in `~/.claude.json`, and
// `oauthAccount.organizationRateLimitTier` is the raw tier (`default_claude_max_20x`) while `oauthAccount.planDisplayName`
// is Anthropic's own name of the plan. That file also holds the email, the names and ids of the account, so this is the ONE
// place that reads it and it returns those two strings and nothing else.
// Read-only; any problem (no file, not JSON, no field, not a string) is "no plan", never an error.

const NONE: PlanProfile = { tier: null, name: null };

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The plan fields of the profile at `path`; both null when it cannot be read. */
export function readPlanTier(path: string): PlanProfile {
  try {
    const profile: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof profile !== "object" || profile === null) return NONE;
    const account = (profile as Record<string, unknown>).oauthAccount;
    if (typeof account !== "object" || account === null) return NONE;
    const fields = account as Record<string, unknown>;
    return { tier: text(fields.organizationRateLimitTier), name: text(fields.planDisplayName) };
  } catch {
    return NONE;
  }
}
