import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import { buildLocalData } from "../../src/sinks/dashboard/local.js";
import { win5Blocks, win5Panel } from "../../src/sinks/dashboard/web/window.js";
import { openReader } from "../../src/store/sources.js";

// `node scripts/clips.mjs` draws the moving pictures of the README (after `npm run build`). Every child gets a temp HOME.

function script(name: string, args: string[], home: string) {
  return spawnSync(process.execPath, [join(process.cwd(), "scripts", name), ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home },
  });
}

const decoded = (text: string): string =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** The words of each `<text>` of a picture, in order; a `note` is a word the picture adds around the page's card. */
const words = (svg: string, note: boolean): string[] =>
  [...svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)]
    .filter((match) => /class="[^"]*\bnote\b/.test(match[1] ?? "") === note)
    .map((match) => decoded((match[2] ?? "").replace(/<[^>]*>/g, "")));
const texts = (svg: string): string[] => words(svg, false);
const notes = (svg: string): string[] => words(svg, true);

test("clips: the window picture says only what the page says", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-clips-home-"));
  const out = mkdtempSync(join(tmpdir(), "meter-clips-"));
  const made = script("clips.mjs", ["--out", out], home);
  assert.equal(made.status, 0, made.stderr);

  const store = mkdtempSync(join(tmpdir(), "meter-clips-store-"));
  assert.equal(script("demo-store.mjs", ["--rich", store], home).status, 0);
  const config = loadConfig({
    path: join(store, "config.json"),
    env: { HOME: home },
    flags: { db: join(store, "meter.db") },
  });
  const now = "2026-12-10T15:20:00.000Z";
  const reader = openReader(join(store, "meter.db"));
  const data = buildLocalData(reader, config, now, home);
  reader?.close();
  const start = "2026-12-09T12:10:00.000Z";
  const windows = (data.windows ?? []).filter((w) => w.startsAt === start);
  assert.equal(windows.length, 1);
  const markup =
    win5Panel(windows, data.tz, data.today, Date.parse(now)) +
    win5Blocks(windows, data.tz, data.today).get(start)?.();
  // a line for each piece of the page, so that no text of the picture is made of two of them
  const page = decoded(
    [
      markup.replace(/<\/(?:h2|p|text|option|summary|th|td|button)>/g, "\n").replace(/<[^>]*>/g, ""),
      ...[...markup.matchAll(/ (?:aria-label|data-tip)="([^"]*)"/g)].map((match) => match[1]),
    ].join("\n"),
  );

  const picture = readFileSync(join(out, "window-light.svg"), "utf8");
  const light = texts(picture);
  assert.ok(light.length > 20, String(light.length));
  assert.deepEqual(
    light.filter((text) => text.trim() === "" || !page.includes(text)),
    [],
  );
  // the title, the window, every session it names and the share of the first one are there
  for (const text of [/<h2>([^<]*)</, /<option [^>]*>([^<]*)</, /(≈[\d.]+%)/].map((part) =>
    decoded(markup.match(part)?.[1] ?? "missing"),
  )) {
    assert.ok(light.includes(text), text);
  }
  for (const project of ["trail-map", "invoice-api", "recipe-box"]) {
    assert.ok(
      light.some((text) => text.startsWith(`${project} 9 Dec, `)),
      project,
    );
  }
  // what is added around the page's card, and nothing else (the counter shows one of its numbers at a time)
  assert.deepEqual(
    notes(picture).filter((text) => !/^\d+%$/.test(text)),
    [
      "Gone in 53 minutes.",
      "Who ate it?",
      "This session.",
      "of the 5-hour limit",
      "went to one session",
      "Scroll down",
    ],
  );
  assert.deepEqual(texts(readFileSync(join(out, "window-dark.svg"), "utf8")), light);
  for (const theme of ["dark", "light"]) {
    assert.ok(statSync(join(out, `window-${theme}.svg`)).size <= 250 * 1024, theme);
    // the committed pictures are the ones the script makes
    for (const old of ["week", "day", "notices", "history"].map((name) => `${name}-${theme}.svg`)) {
      assert.ok(readFileSync(join(out, old)).equals(readFileSync(join("docs/img", old))), old);
    }
  }
});
