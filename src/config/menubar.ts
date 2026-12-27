// The `menuBar` key: what the menu bar plugin shows. The enums live here (not in schema.ts) because the docs test
// reads every array of string literals of schema.ts as a config KEY; these are values. Order of each list is the fixed
// order the plugin shows things in.

// `limit7d` and `limit5h` are the percent of the plan's 7-day and 5-hour limit used; they have no period of their own
export const METRICS = ["cost", "prompts", "requests", "tokens", "sessions", "limit7d", "limit5h"] as const;
export const MENU_WINDOWS = ["today", "last7", "last30"] as const;
export const SHOW_ITEMS = [
  "prompts",
  "requests",
  "tokens",
  "sessions",
  "trend",
  "spark",
  "topProjects",
  "topModels",
  "limits",
] as const;
export const TOKEN_MODES = ["output", "split", "inOut", "total"] as const;

export type Metric = (typeof METRICS)[number];
export type MenuWindow = (typeof MENU_WINDOWS)[number];
export type ShowItem = (typeof SHOW_ITEMS)[number];
export type TokenMode = (typeof TOKEN_MODES)[number];

/** The resolved `menuBar` key: every sub-key present, lists in the fixed order. */
export interface MenuBar {
  title: { metric: Metric; window: MenuWindow; second: Metric | null };
  windows: MenuWindow[];
  show: ShowItem[];
  tokens: TokenMode;
}

/** The defaults: cost in the title; counts, tokens and the plan limits in the menu. */
export function defaultMenuBar(): MenuBar {
  return {
    title: { metric: "cost", window: "today", second: null },
    windows: ["today", "last7", "last30"],
    show: ["prompts", "requests", "tokens", "limits"],
    tokens: "output",
  };
}
