// The name a plan is SHOWN by on this Mac (the page, status.json, `meter limits`). The store and the board tables keep what
// was read: plan names there are compared from week to week.

/** Claude Code's raw tiers whose plain name is known; any other string is shown as it is. */
const TIER_NAMES: ReadonlyMap<string, string> = new Map([
  ["default_claude_max_5x", "Max 5x"],
  ["default_claude_max_20x", "Max 20x"],
]);

export const planShownName = (plan: string): string => TIER_NAMES.get(plan) ?? plan;
