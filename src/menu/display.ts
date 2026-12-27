import { type Display, isLimitMetric, METRICS, SHOW_ITEMS, TOKEN_MODES, WINDOWS } from "./figures.js";
import { MENUBAR_CLEAR_SECOND, menuRow } from "./rows.js";
import { GREY } from "./text.js";

// The submenus of what the menu shows: "Menu bar" (the title, one click away) and "Display" (the dropdown).

const METRIC_LABELS: Record<string, string> = {
  cost: "Cost",
  prompts: "Prompts",
  requests: "Requests",
  tokens: "Tokens",
  sessions: "Sessions",
  limit7d: "Plan limit used · 7 days",
  limit5h: "Plan limit used · 5 hours",
};
const WINDOW_NAMES: Record<string, string> = { today: "Today", last7: "7 days", last30: "30 days" };

// Period first (it changes the figures that read a window), then the figure, then the second figure. The limit figures are offered
// while the limits module is on, or while one is chosen.
export function menuBarMenu(
  shown: Display,
  programThere: boolean,
  hasLimits: boolean,
  titleWindowed: boolean,
): string[] {
  const out = ["Menu bar ›"];
  const row = (label: string, on: boolean, words: string[], plain?: boolean, script?: string): void => {
    menuRow(out, programThere, "--", label, on, words, plain, script);
  };
  const offered = (metric: string): boolean =>
    !isLimitMetric(metric) || hasLimits || shown.title.metric === metric || shown.title.second === metric;
  out.push(`--Period${GREY}`);
  // a title of limit figures only reads no window: the period rows say so by having no click
  WINDOWS.forEach((key) => {
    row(
      WINDOW_NAMES[key] as string,
      shown.title.window === key,
      ["title", shown.title.metric, key],
      !titleWindowed,
    );
  });
  out.push(`--Figure${GREY}`);
  // choosing the metric now used as the second figure would make them equal, which the CLI refuses: clear the second one first
  METRICS.forEach((metric) => {
    if (!offered(metric)) return;
    const clears = shown.title.second === metric;
    row(
      METRIC_LABELS[metric] as string,
      shown.title.metric === metric,
      clears ? [metric] : ["title", metric],
      false,
      clears ? MENUBAR_CLEAR_SECOND : undefined,
    );
  });
  out.push("--Second figure ›");
  menuRow(out, programThere, "----", "None", shown.title.second === null, ["second", "none"]);
  METRICS.forEach((metric) => {
    if (metric !== shown.title.metric && offered(metric)) {
      menuRow(out, programThere, "----", METRIC_LABELS[metric] as string, shown.title.second === metric, [
        "second",
        metric,
      ]);
    }
  });
  return out;
}

export function displayMenu(shown: Display, programThere: boolean, hasLimits: boolean): string[] {
  const out = ["Display ›"];
  const row = (label: string, on: boolean, words: string[], plain?: boolean): void => {
    menuRow(out, programThere, "----", label, on, words, plain);
  };
  const ITEM_LABELS: Record<string, string> = {
    prompts: "Prompts",
    requests: "Requests",
    tokens: "Tokens",
    sessions: "Sessions",
    trend: "Trend",
    spark: "Spark line",
    topProjects: "Top projects",
    topModels: "Top models",
    limits: "Plan limits",
  };
  const TOKEN_LABELS: Record<string, string> = {
    output: "Output",
    split: "Split",
    inOut: "In + out",
    total: "Total",
  };
  out.push("--Show ›");
  SHOW_ITEMS.forEach((item) => {
    // the plan limits row exists only while the limits module is on (status.json has `limits`)
    if (item === "limits" && !hasLimits) return;
    const on = shown.show.indexOf(item) >= 0;
    row(ITEM_LABELS[item] as string, on, ["show", item, on ? "off" : "on"]);
  });
  WINDOWS.forEach((key) => {
    const on = shown.windows.indexOf(key) >= 0;
    row(
      `Window: ${WINDOW_NAMES[key]}`,
      on,
      ["window", key, on ? "off" : "on"],
      on && shown.windows.length === 1,
    );
  });
  out.push("--Tokens ›");
  TOKEN_MODES.forEach((mode) => {
    row(TOKEN_LABELS[mode] as string, shown.tokens === mode, ["tokens", mode]);
  });
  return out;
}
