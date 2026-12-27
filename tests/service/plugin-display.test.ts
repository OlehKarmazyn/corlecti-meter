import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CLI, loadProgram, NODE } from "./plugin-program.js";

// The menu follows the `display` object of status.json. The program of the plugin runs in-process (plugin-program.ts) on
// tests/fixtures/status/rich.json with a changed `display`; every expected line is a literal.

const program = loadProgram();
const NOW = "2026-10-09T12:00:00Z";
const T1 = " | color=#211F1B,#FAFAF7";
const T4 = " | color=#7A7570,#837E75";
const T3 = " | color=#5C574F,#A8A29A";
const DANGER = " | color=#C0473D,#E08C82";
const SPARK = `${T4} font=Menlo`;

// biome-ignore lint/suspicious/noExplicitAny: a status file under test is free-form JSON
type Json = Record<string, any>;

function menuOf(change: (status: Json) => void = () => {}, programThere = "1"): string[] {
  const status = JSON.parse(readFileSync("tests/fixtures/status/rich.json", "utf8")) as Json;
  change(status);
  return program
    .run([
      JSON.stringify(status),
      NOW,
      "501",
      "com.corlecti.meter",
      "10800",
      programThere,
      programThere,
      "/opt/meter/sync.err.log",
    ])
    .split("\n");
}

/** A display with the defaults, changed by `over`. */
function display(over: Json): Json {
  return {
    title: { metric: "cost", window: "today", second: null },
    windows: ["today", "last7", "last30"],
    show: ["prompts", "requests", "tokens"],
    tokens: "output",
    ...over,
  };
}

const withDisplay =
  (over: Json) =>
  (status: Json): void => {
    status.display = display(over);
  };

test("no display: the menu is the UI-1 menu of rich.json, with the unpriced line", () => {
  const lines = menuOf();
  assert.deepEqual(lines.slice(0, 14), [
    "≈ $12 API today",
    "---",
    `Today · ≈ $12.34 API${T1}`,
    `6 prompts · 40 requests · output ≥ 850K tokens${T4}`,
    "---",
    `Last 7 days · ≈ $80.12 API${T1}`,
    `40 prompts · 300 requests · output ≥ 1.2M tokens${T4}`,
    `≥ 1,500 tokens of unpriced models${T3}`,
    "---",
    `Last 30 days · ≈ $300.00 API${T1}`,
    `160 prompts · 1,200 requests · output ≥ 12.0M tokens${T4}`,
    `≥ 1,500 tokens of unpriced models${T3}`,
    `Value multiple (30 days): 3.5×${T3}`,
    "---",
  ]);
});

test("a display with an unknown value is ignored as a whole", () => {
  const plain = menuOf();
  assert.deepEqual(menuOf(withDisplay({ tokens: "weird", windows: ["today"] })), plain);
  assert.deepEqual(menuOf(withDisplay({ title: { metric: "bogus", window: "today", second: null } })), plain);
  assert.deepEqual(menuOf(withDisplay({ show: ["prompts", "nope"] })), plain);
  assert.deepEqual(menuOf(withDisplay({ windows: [] })), plain);
});

const titleOf = (over: Json, change: (status: Json) => void = () => {}): string =>
  menuOf((status) => {
    withDisplay(over)(status);
    change(status);
  })[0] as string;

test("title: cost", () => {
  assert.equal(titleOf({ title: { metric: "cost", window: "last7", second: null } }), "≈ $80 API 7d");
});
test("title: prompts", () => {
  assert.equal(titleOf({ title: { metric: "prompts", window: "last7", second: null } }), "40 prompts 7d");
});
test("title: requests", () => {
  assert.equal(titleOf({ title: { metric: "requests", window: "last30", second: null } }), "1,200 req 30d");
});
test("title: sessions", () => {
  assert.equal(titleOf({ title: { metric: "sessions", window: "today", second: null } }), "3 sessions today");
});
test("title: tokens output", () => {
  assert.equal(titleOf({ title: { metric: "tokens", window: "last7", second: null } }), "≥ 1.2M out 7d");
});
test("title: tokens inOut", () => {
  const title = titleOf({ title: { metric: "tokens", window: "today", second: null }, tokens: "inOut" });
  assert.equal(title, "≥ 851K tok today");
});
test("title: tokens total", () => {
  const title = titleOf({ title: { metric: "tokens", window: "last30", second: null }, tokens: "total" });
  assert.equal(title, "≥ 134.5M tok 30d");
});
test("title: tokens split reads like total", () => {
  const title = titleOf({ title: { metric: "tokens", window: "today", second: null }, tokens: "split" });
  assert.equal(title, "≥ 4.9M tok today");
});
test("title: a second figure", () => {
  assert.equal(
    titleOf({ title: { metric: "prompts", window: "last7", second: "cost" } }),
    "40 prompts · ≈ $80 API 7d",
  );
});
test("title: a missing cost is n/a, never 0", () => {
  const title = titleOf({ title: { metric: "cost", window: "today", second: null } }, (status) => {
    status.today.cost_usd = null;
  });
  assert.equal(title, "≈ n/a API today");
});
test("title: a missing count is n/a", () => {
  const title = titleOf({ title: { metric: "prompts", window: "today", second: null } }, (status) => {
    delete status.today.prompts;
  });
  assert.equal(title, "n/a prompts today");
});
test("title: a red menu keeps the danger colour whatever the metric", () => {
  const title = titleOf({ title: { metric: "prompts", window: "today", second: null } }, (status) => {
    status.generatedAt = "2026-10-01T12:00:00.000Z";
  });
  assert.equal(title, `6 prompts today${DANGER}`);
});

test("windows: only the chosen ones, in the fixed order, with the separator between them", () => {
  const lines = menuOf(withDisplay({ windows: ["last30", "today"] }));
  assert.deepEqual(lines.slice(0, 8), [
    "≈ $12 API today",
    "---",
    `Today · ≈ $12.34 API${T1}`,
    `6 prompts · 40 requests · output ≥ 850K tokens${T4}`,
    "---",
    `Last 30 days · ≈ $300.00 API${T1}`,
    `160 prompts · 1,200 requests · output ≥ 12.0M tokens${T4}`,
    `≥ 1,500 tokens of unpriced models${T3}`,
  ]);
  assert.equal(lines.includes(`Last 7 days · ≈ $80.12 API${T1}`), false);
});

const todayLines = (over: Json): string[] => menuOf(withDisplay(over)).slice(2, 12);

test("show: prompts only", () => {
  assert.deepEqual(todayLines({ show: ["prompts"] }).slice(0, 3), [
    `Today · ≈ $12.34 API${T1}`,
    `6 prompts${T4}`,
    "---",
  ]);
});
test("show: requests only", () => {
  assert.deepEqual(todayLines({ show: ["requests"] }).slice(0, 3), [
    `Today · ≈ $12.34 API${T1}`,
    `40 requests${T4}`,
    "---",
  ]);
});
test("show: sessions only", () => {
  assert.deepEqual(todayLines({ show: ["sessions"] }).slice(0, 3), [
    `Today · ≈ $12.34 API${T1}`,
    `3 sessions${T4}`,
    "---",
  ]);
});
test("show: nothing but the headline", () => {
  assert.deepEqual(todayLines({ show: [] }).slice(0, 2), [`Today · ≈ $12.34 API${T1}`, "---"]);
});
test("show: tokens alone, mode output", () => {
  assert.deepEqual(todayLines({ show: ["tokens"] }).slice(1, 2), [`output ≥ 850K tokens${T4}`]);
});
test("show: tokens, mode split", () => {
  assert.deepEqual(todayLines({ show: ["tokens"], tokens: "split" }).slice(1, 2), [
    `in 1K · out ≥ 850K · cache 4.0M read · 90K write${T4}`,
  ]);
});
test("show: tokens, mode inOut", () => {
  assert.deepEqual(todayLines({ show: ["tokens"], tokens: "inOut" }).slice(1, 2), [
    `≥ 851K tokens in+out${T4}`,
  ]);
});
test("show: tokens, mode total", () => {
  assert.deepEqual(todayLines({ show: ["tokens"], tokens: "total" }).slice(1, 2), [
    `≥ 4.9M tokens incl. cache${T4}`,
  ]);
});
test("show: all four counts on one line", () => {
  assert.deepEqual(todayLines({ show: ["prompts", "requests", "tokens", "sessions"] }).slice(1, 2), [
    `6 prompts · 40 requests · output ≥ 850K tokens · 3 sessions${T4}`,
  ]);
});

test("show: trend is appended to the headline of 7 and 30 days, never of today", () => {
  const lines = menuOf(withDisplay({ show: ["trend"] }));
  assert.ok(lines.includes(`Today · ≈ $12.34 API${T1}`));
  assert.ok(lines.includes(`Last 7 days · ≈ $80.12 API · ↓ 19.9% vs prev 7 days${T1}`));
  assert.ok(lines.includes(`Last 30 days · ≈ $300.00 API${T1}`), "a null trend prints nothing");
});
test("show: trend up", () => {
  const lines = menuOf((status) => {
    withDisplay({ show: ["trend"] })(status);
    status.last30.trend = { previous_cost_usd: 267, cost_change_pct: 12.4 };
  });
  assert.ok(lines.includes(`Last 30 days · ≈ $300.00 API · ↑ 12.4% vs prev 30 days${T1}`));
});

test("show: spark of today, 24 hours scaled to the busiest", () => {
  assert.deepEqual(todayLines({ show: ["spark"] }).slice(0, 3), [
    `Today · ≈ $12.34 API${T1}`,
    `▁▁▁▁▁▁▁▁▁▄█▆▁▁▅▇▁▁▁▁▁▁▁▁${SPARK}`,
    "---",
  ]);
});
test("show: spark of 7 days, a day without usage is the lowest bar", () => {
  const lines = menuOf(withDisplay({ show: ["spark"] }));
  assert.ok(lines.includes(`▄▁█▆▄▆▅${SPARK}`), lines.join("\n"));
});
test("show: spark of 7 days, a day with a null cost is a dot", () => {
  const lines = menuOf((status) => {
    withDisplay({ show: ["spark"] })(status);
    status.last7.daily[3].cost_usd = null;
  });
  assert.ok(lines.includes(`▄▁█▆·▆▅${SPARK}`), lines.join("\n"));
});
test("show: spark of 30 days has thirty slots ending at the date of generatedAt", () => {
  const lines = menuOf(withDisplay({ show: ["spark"] }));
  assert.ok(lines.includes(`▁▁▁▁▁▁▁▁▁▁▁█▁▁▁▆▁▁▁▁▅▁▁▁▁▂▂▁▂▁${SPARK}`), lines.join("\n"));
});
test("show: an all-zero spark prints nothing", () => {
  const lines = menuOf((status) => {
    withDisplay({ show: ["spark"] })(status);
    status.today.by_hour = new Array(24).fill(0);
    status.last7.daily = [];
    status.last30.daily = [];
  });
  assert.equal(lines.filter((line) => line.endsWith(SPARK)).length, 0);
});

test("show: topProjects is a submenu of plain rows", () => {
  assert.deepEqual(todayLines({ show: ["topProjects"] }).slice(0, 5), [
    `Today · ≈ $12.34 API${T1}`,
    `Top projects ›${T4}`,
    `--alpha · $9.10 · 30 req${T4}`,
    `--beta · $3.24 · 10 req${T4}`,
    "---",
  ]);
});
test("show: topModels is a submenu of plain rows, an unpriced model is n/a", () => {
  const lines = menuOf(withDisplay({ show: ["topModels"] }));
  const at = lines.indexOf(`Top models ›${T4}`, lines.indexOf(`Last 7 days · ≈ $80.12 API${T1}`));
  assert.deepEqual(lines.slice(at - 1, at + 5), [
    `≥ 1,500 tokens of unpriced models${T3}`,
    `Top models ›${T4}`,
    `--claude-opus-4-1 · $70.12 · 200 req${T4}`,
    `--claude-sonnet-4-5 · $10.00 · 95 req${T4}`,
    `--claude-haiku-9 · n/a · 5 req${T4}`,
    "---",
  ]);
});
test("show: a top name cannot become a level, a separator or a parameter", () => {
  const lines = menuOf((status) => {
    withDisplay({ show: ["topProjects"] })(status);
    status.today.top_projects = [{ name: "--a|bash=/bin/rm", cost_usd: 1, requests: 2 }];
  });
  assert.ok(lines.includes(`--−−a¦bash=/bin/rm · $1.00 · 2 req${T4}`), lines.join("\n"));
});

test("the unpriced line shows whatever show says", () => {
  const lines = menuOf(withDisplay({ show: [] }));
  assert.deepEqual(lines.slice(3, 7), [
    "---",
    `Last 7 days · ≈ $80.12 API${T1}`,
    `≥ 1,500 tokens of unpriced models${T3}`,
    "---",
  ]);
});

const MB2 = `bash=/bin/sh param1=-c param2='"$0" "$1" menubar "$2" "$3" && "$0" "$1" status' param3="${NODE}" param4="${CLI}"`;

test("the Menu bar submenu sits above Display: period, figure, second figure, the active values checked", () => {
  const lines = menuOf(withDisplay({}));
  const at = lines.indexOf("Menu bar ›");
  assert.ok(at > 0);
  assert.equal(lines[at - 1], "---");
  assert.deepEqual(lines.slice(at, at + 10), [
    "Menu bar ›",
    `--Period${T4}`,
    `--Today | checked=true ${MB2.replace('"$2" "$3"', '"$2" "$3" "$4"')} param5=title param6=cost param7=today terminal=false refresh=true`,
    `--7 days | ${MB2.replace('"$2" "$3"', '"$2" "$3" "$4"')} param5=title param6=cost param7=last7 terminal=false refresh=true`,
    `--30 days | ${MB2.replace('"$2" "$3"', '"$2" "$3" "$4"')} param5=title param6=cost param7=last30 terminal=false refresh=true`,
    `--Figure${T4}`,
    `--Cost | checked=true ${MB2} param5=title param6=cost terminal=false refresh=true`,
    `--Prompts | ${MB2} param5=title param6=prompts terminal=false refresh=true`,
    `--Requests | ${MB2} param5=title param6=requests terminal=false refresh=true`,
    `--Tokens | ${MB2} param5=title param6=tokens terminal=false refresh=true`,
  ]);
  const display = lines.indexOf("Display ›");
  assert.ok(display > at);
  assert.equal(lines.at(-1)?.startsWith("Sync now | bash=/bin/sh"), true);
  assert.equal(lines.at(-2)?.startsWith("Open dashboard | bash=/bin/sh"), true);
});

test("without the program the Menu bar rows are grey and have no click", () => {
  const lines = menuOf(withDisplay({}), "0");
  const at = lines.indexOf("Menu bar ›");
  assert.ok(at > 0);
  assert.equal(lines[at + 2], `--Today${T4} checked=true`);
  assert.equal(lines[at + 6], `--Cost${T4} checked=true`);
  assert.equal(lines[at + 7], `--Prompts${T4}`);
  assert.equal(
    lines.some((line) => line.startsWith("Open dashboard") && line.includes("bash=")),
    false,
  );
});

test("a display with an unknown key, at the top or in title, is ignored as a whole", () => {
  const plain = menuOf();
  assert.deepEqual(menuOf(withDisplay({ colour: "red", windows: ["today"] })), plain);
  assert.deepEqual(
    menuOf(
      withDisplay({ title: { metric: "cost", window: "today", second: null, size: 3 }, windows: ["today"] }),
    ),
    plain,
  );
});

test("a display whose second figure equals the first is ignored as a whole", () => {
  const plain = menuOf();
  assert.deepEqual(
    menuOf(withDisplay({ title: { metric: "cost", window: "last7", second: "cost" }, windows: ["today"] })),
    plain,
  );
});

test("unpriced tokens of the title window are named under the first shown window when that window is hidden", () => {
  const lines = menuOf(
    withDisplay({
      title: { metric: "cost", window: "last7", second: null },
      windows: ["today"],
      show: ["prompts"],
    }),
  );
  assert.deepEqual(lines.slice(0, 6), [
    "≈ $80 API 7d",
    "---",
    `Today · ≈ $12.34 API${T1}`,
    `6 prompts${T4}`,
    `≥ 1,500 tokens of unpriced models (7 days)${T3}`,
    `Value multiple (30 days): 3.5×${T3}`,
  ]);
});

test("unpriced tokens of a shown title window are not repeated", () => {
  const lines = menuOf(
    withDisplay({
      title: { metric: "cost", window: "last7", second: null },
      windows: ["today", "last7"],
      show: [],
    }),
  );
  assert.equal(lines.filter((line) => line.includes("(7 days)")).length, 0);
});

test("Display: the last window still shown has a grey row without a click, checked", () => {
  const lines = menuOf(withDisplay({ windows: ["last7"] }));
  assert.ok(lines.includes(`----Window: 7 days${T4} checked=true`), lines.join("\n"));
  const today = lines.find((line) => line.startsWith("----Window: Today"));
  assert.ok(today?.includes("param6=today param7=on"), today);
});
