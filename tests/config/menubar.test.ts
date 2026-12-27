import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";
import { MENU_WINDOWS, METRICS, SHOW_ITEMS, TOKEN_MODES } from "../../src/config/menubar.js";

const HOME = "/home/test";

function configOf(menuBar: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "meter-menubar-config-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ menuBar }));
  return loadConfig({ path, env: { HOME } });
}

function refused(menuBar: unknown, message: string): void {
  assert.throws(
    () => configOf(menuBar),
    (error: unknown) => error instanceof ConfigError && error.message === message,
  );
}

test("menuBar: no key resolves to the defaults, the plan limits among them", () => {
  const config = loadConfig({ env: { HOME } });
  assert.deepEqual(config.menuBar, {
    title: { metric: "cost", window: "today", second: null },
    windows: ["today", "last7", "last30"],
    show: ["prompts", "requests", "tokens", "limits"],
    tokens: "output",
  });
});

test("menuBar: an empty object resolves to the defaults", () => {
  assert.deepEqual(configOf({}).menuBar, {
    title: { metric: "cost", window: "today", second: null },
    windows: ["today", "last7", "last30"],
    show: ["prompts", "requests", "tokens", "limits"],
    tokens: "output",
  });
});

test("menuBar: a partial title keeps the other defaults", () => {
  assert.deepEqual(configOf({ title: { metric: "tokens" }, tokens: "split" }).menuBar, {
    title: { metric: "tokens", window: "today", second: null },
    windows: ["today", "last7", "last30"],
    show: ["prompts", "requests", "tokens", "limits"],
    tokens: "split",
  });
});

test("menuBar: a full object is read as written, show items in the fixed order", () => {
  const menuBar = configOf({
    title: { metric: "requests", window: "last30", second: "sessions" },
    windows: ["last7"],
    show: ["trend", "spark", "topProjects", "topModels", "sessions"],
    tokens: "total",
  }).menuBar;
  assert.deepEqual(menuBar, {
    title: { metric: "requests", window: "last30", second: "sessions" },
    windows: ["last7"],
    show: ["sessions", "trend", "spark", "topProjects", "topModels"],
    tokens: "total",
  });
});

test("menuBar: windows are shown in the fixed order whatever the array order", () => {
  assert.deepEqual(configOf({ windows: ["last30", "today"] }).menuBar.windows, ["today", "last30"]);
});

test("menuBar: an unknown sub-key names its path", () => {
  refused({ colour: "red" }, "menuBar.colour: unknown key");
});

test("menuBar: an unknown key of title names its path", () => {
  refused({ title: { size: 2 } }, "menuBar.title.size: unknown key");
});

test("menuBar: a value that is not an object is refused", () => {
  refused([], "menuBar: expected an object");
});

test("menuBar: an unknown metric is refused with the legal values", () => {
  refused(
    { title: { metric: "dollars" } },
    'menuBar.title.metric: expected one of cost, prompts, requests, tokens, sessions, limit7d, limit5h, got "dollars"',
  );
});

test("menuBar: an unknown title window is refused with the legal values", () => {
  refused(
    { title: { window: "month" } },
    'menuBar.title.window: expected one of today, last7, last30, got "month"',
  );
});

test("menuBar: a second metric equal to the first is refused", () => {
  refused(
    { title: { metric: "tokens", second: "tokens" } },
    "menuBar.title.second: must differ from menuBar.title.metric",
  );
});

test("menuBar: an unknown second metric is refused", () => {
  refused(
    { title: { second: "money" } },
    'menuBar.title.second: expected null or one of cost, prompts, requests, tokens, sessions, limit7d, limit5h, got "money"',
  );
});

test("menuBar: an empty windows list is refused", () => {
  refused({ windows: [] }, "menuBar.windows: expected at least one window");
});

test("menuBar: a duplicate window is refused", () => {
  refused({ windows: ["today", "today"] }, 'menuBar.windows[1]: "today" is listed twice');
});

test("menuBar: an unknown window is refused", () => {
  refused(
    { windows: ["yesterday"] },
    'menuBar.windows[0]: expected one of today, last7, last30, got "yesterday"',
  );
});

test("menuBar: windows that is not an array is refused", () => {
  refused({ windows: "today" }, "menuBar.windows: expected an array");
});

test("menuBar: an unknown show item is refused", () => {
  refused(
    { show: ["prompts", "cats"] },
    'menuBar.show[1]: expected one of prompts, requests, tokens, sessions, trend, spark, topProjects, topModels, limits, got "cats"',
  );
});

test("menuBar: a duplicate show item is refused", () => {
  refused({ show: ["spark", "spark"] }, 'menuBar.show[1]: "spark" is listed twice');
});

test("menuBar: an empty show list is legal", () => {
  assert.deepEqual(configOf({ show: [] }).menuBar.show, []);
});

test("menuBar: the enum lists of src/config/menubar.ts equal those of the status schema", () => {
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8")) as {
    properties: {
      display: {
        properties: {
          title: {
            properties: {
              metric: { enum: unknown[] };
              window: { enum: unknown[] };
              second: { enum: unknown[] };
            };
          };
          windows: { items: { enum: unknown[] } };
          show: { items: { enum: unknown[] } };
          tokens: { enum: unknown[] };
        };
      };
    };
  };
  const display = schema.properties.display.properties;
  assert.deepEqual(display.title.properties.metric.enum, [...METRICS]);
  assert.deepEqual(display.title.properties.second.enum, [...METRICS, null]);
  assert.deepEqual(display.title.properties.window.enum, [...MENU_WINDOWS]);
  assert.deepEqual(display.windows.items.enum, [...MENU_WINDOWS]);
  assert.deepEqual(display.show.items.enum, [...SHOW_ITEMS]);
  assert.deepEqual(display.tokens.enum, [...TOKEN_MODES]);
});

test("menuBar: an unknown tokens mode is refused", () => {
  refused({ tokens: "most" }, 'menuBar.tokens: expected one of output, split, inOut, total, got "most"');
});
