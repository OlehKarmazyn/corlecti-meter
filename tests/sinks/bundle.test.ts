import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { DashboardData } from "../../src/contract/dashboard.js";
import { ARTIFACT_SKIP, bundleSource } from "../../src/sinks/dashboard/bundle.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";

const DATA: DashboardData = {
  schema: "corlecti-meter/dashboard@1",
  tz: "UTC",
  today: "2026-10-09",
  asOf: { source: "board", at: "2026-10-09T11:00:00.000Z" },
  usage: [
    {
      date: "2026-10-08",
      host: "testhost",
      tool: "claude_code",
      project: "app",
      model: "claude-opus-5-5",
      requests: 4,
      input: 100,
      output: 460,
      cache_read: 5000,
      cache_write: 2000,
      unpriced_tokens: 0,
      cost_usd: 425,
      cost_logged_usd: 425,
      cost_basis: "logged",
    },
  ],
  skipped: {},
  refused: {},
};

function webDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-bundle-"));
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

test("the bundle of the real build, run in a bare vm context, renders the page the Node renderer renders", () => {
  const context: { MeterDashboard?: Record<string, (...args: never[]) => unknown> } = {};
  runInNewContext(bundleSource(), context);
  const browser = context.MeterDashboard;
  assert.ok(browser !== undefined);
  const render = browser.renderPage as (m: unknown) => string;
  const build = browser.model as (d: DashboardData) => unknown;
  assert.equal(render(build(DATA)), renderPage(model(DATA)));
  assert.equal(typeof browser.interact, "function");
  assert.equal(typeof browser.storedViews, "function");
});

test("each page's script has what that page needs: the rows it carries for the local one, the board's for the artifact", () => {
  const namesOf = (skip?: readonly string[]): string[] => {
    const context: { MeterDashboard?: Record<string, unknown> } = {};
    runInNewContext(bundleSource(undefined, skip), context);
    return Object.keys(context.MeterDashboard ?? {});
  };
  const shared = ["renderPage", "model", "interact", "pageViews"];
  assert.deepEqual(namesOf(), [...shared, "storedViews", "bindCopy", "awaitRefresh"]);
  assert.deepEqual(namesOf(ARTIFACT_SKIP), [...shared, "decodeTable", "bootLive"]);
});

test("an import of a node: module throws and names the file and the line", () => {
  const dir = webDir({ "a.js": 'const x = 1;\nimport fs from "node:fs";\n' });
  assert.throws(() => bundleSource(dir), /a\.js:2/);
});

test("an import that is not ./name.js, a namespace import and require( are refused", () => {
  assert.throws(() => bundleSource(webDir({ "a.js": 'import { x } from "../up.js";\n' })), /a\.js:1/);
  assert.throws(() => bundleSource(webDir({ "a.js": 'import * as b from "./b.js";\n' })), /a\.js:1/);
  assert.throws(() => bundleSource(webDir({ "a.js": 'import { x as y } from "./b.js";\n' })), /a\.js:1/);
  assert.throws(() => bundleSource(webDir({ "a.js": 'const x = require("fs");\n' })), /a\.js:1/);
});

test("a top-level name declared in two files throws and names both", () => {
  const dir = webDir({ "a.js": "export const SAME = 1;\n", "b.js": "export function SAME() {}\n" });
  assert.throws(() => bundleSource(dir), /SAME.*a\.js.*b\.js/);
});

test("an import cycle throws", () => {
  const dir = webDir({
    "a.js": 'import { b } from "./b.js";\nexport const a = 1;\n',
    "b.js": 'import { a } from "./a.js";\nexport const b = 2;\n',
  });
  assert.throws(() => bundleSource(dir), /cycle/);
});

test("a file comes after the files it imports, whatever their names sort to", () => {
  const dir = webDir({
    "a.js": 'import { z } from "./z.js";\nexport const a = z + 1;\n',
    "z.js": "export const z = 1;\n",
  });
  const source = bundleSource(dir);
  assert.ok(source.indexOf("const z = 1") < source.indexOf("const a = z + 1"));
  assert.ok(!source.includes("import "));
  assert.ok(!source.includes("export "));
});

test("a top-level declaration of several names or a destructuring is refused with file:line", () => {
  assert.throws(
    () => bundleSource(webDir({ "a.js": "const X = 1;\nconst Y = 1, Z = 2;\n" })),
    /a\.js:2: .*one name per top-level declaration/,
  );
  assert.throws(
    () => bundleSource(webDir({ "a.js": "const { P, Q } = obj;\n" })),
    /a\.js:1: .*one name per top-level declaration/,
  );
  assert.throws(
    () => bundleSource(webDir({ "a.js": "let [P, Q] = obj;\n" })),
    /a\.js:1: .*one name per top-level declaration/,
  );
  // commas inside a call, a literal or a string are fine
  assert.doesNotThrow(() =>
    bundleSource(
      webDir({ "a.js": 'const A = f(1, 2);\nconst B = [1, 2];\nconst C = "a, b";\nconst D = { x, y };\n' }),
    ),
  );
});

/** A `web/` folder with its `rules/` where the compiled build has it, three levels up. */
function webWithRules(web: Record<string, string>, rules: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "meter-bundle-"));
  const dir = join(root, "sinks", "dashboard", "web");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "rules"));
  for (const [name, text] of Object.entries(web)) writeFileSync(join(dir, name), text);
  for (const [name, text] of Object.entries(rules)) writeFileSync(join(root, "rules", name), text);
  return dir;
}

test("a shared rule goes in once, before what imports it, and one that nothing imports stays out", () => {
  const source = bundleSource(
    webWithRules(
      {
        "a.js": 'import { one } from "../../../rules/one.js";\nexport const a = one;\n',
        "b.js": 'import { one } from "../../../rules/one.js";\nexport const b = one;\n',
      },
      { "one.js": "export const one = 1;\n", "other.js": "export const other = 2;\n" },
    ),
  );
  assert.equal(source.split("const one = 1").length, 2);
  assert.ok(source.indexOf("const one = 1") < source.indexOf("const a = one"));
  assert.ok(!source.includes("other"));
});

test("a rule that reaches out of its folder, and a name a rule and a script both declare, are refused", () => {
  const up = webWithRules(
    { "a.js": 'import { one } from "../../../rules/one.js";\n' },
    { "one.js": 'import { x } from "../pricing/x.js";\nexport const one = x;\n' },
  );
  assert.throws(() => bundleSource(up), /rules\/one\.js:1: import not allowed in rules\//);
  const twice = webWithRules(
    { "a.js": 'import { one } from "../../../rules/one.js";\nexport const two = one;\n' },
    { "one.js": "export const one = 1;\nexport const two = 2;\n" },
  );
  assert.throws(() => bundleSource(twice), /two is declared in both a\.js and rules\/one\.js/);
});
