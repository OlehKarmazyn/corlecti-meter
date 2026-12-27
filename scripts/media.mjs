#!/usr/bin/env node
// Makes the setup clip of the README again, and pictures of the page to compare `scripts/clips.mjs` with:
//   npm run build && node scripts/media.mjs [--out <dir>] [--store <dir> --now <time> --day <day>] [page] [day] [tour] [setup]
// Without --store the page is drawn from made-up data. --store names a folder with a meter.db and a config.json that are already
// fit to be shown (a copy, its private names replaced in the data); --now is the moment the page stands at, --day the day the
// pictures point at.
// Writes into docs/img (or --out) for each name given, `setup` alone by default: the README shows no other of these, and a test
// refuses a file in docs/img that it does not show, so give --out with the rest.
//   page-dark.png, page-light.png   the top of the page
//   day-dark.png, day-light.png     day by day, with the figures of one day beside the pointer
//   view-dark.png, view-light.png   the View menu, made together with "day"
//   tour-dark.webp, tour-light.webp the running limit week as it went (the page made at one moment after another), then the
//                                   bars and one day
//   setup.webp                      the first run in a terminal: what `meter setup` prints, answers included
// The page is `meter dashboard` over the store, never a drawing of it. The terminal clip is the real program with
// a home folder in a temp folder and a stand-in for every other program it starts, so nothing of this Mac is read or changed;
// only the window around the text is drawn here. Run it again when the page or the questions of setup change, and look at the
// result before you commit it.
// Needs Google Chrome (or CHROME=<binary>) and python3 with Pillow. Exit 2: something is missing. No dependency of the package.
import { spawn, spawnSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

// one warning would come: that `node:sqlite` is experimental; dist/cli.js hides it too
process.removeAllListeners("warning");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NAMES = ["page", "day", "tour", "setup"];
const THEMES = ["dark", "light"];
/** GitHub draws a README at most this wide; the page is drawn a little wider, so that its text stays readable there. */
const WIDTH = 1180;
/** The costly day of the rich store that the pictures point at. */
const DAY = "2026-12-04";
const FONT = join(REPO, "fonts", "jetbrains-mono-latin-wght-normal.woff2");
const MAX_BYTES = 5 * 1024 * 1024;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function refuse(sentence) {
  process.stderr.write(`media: ${sentence}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
let out = join(REPO, "docs", "img");
const wanted = [];
/** `--store`, `--now`, `--day`: all three or none. */
const own = {};
while (args.length > 0) {
  const word = args.shift();
  if (word === "--out" && args.length > 0) out = resolve(args.shift());
  else if (["--store", "--now", "--day"].includes(word) && args.length > 0) own[word.slice(2)] = args.shift();
  else if (NAMES.includes(word)) wanted.push(word);
  else refuse(`${word} is unknown; give --out <dir>, --store <dir> or some of: ${NAMES.join(", ")}`);
}
if (![0, 3].includes(Object.keys(own).length)) refuse("--store, --now and --day go together.");
const makes = (name) => (wanted.length === 0 ? name === "setup" : wanted.includes(name));

if (!existsSync(join(REPO, "dist", "cli.js"))) refuse("dist/ is missing: run npm run build first.");
if (!existsSync(CHROME)) refuse(`no Google Chrome at ${CHROME}; set CHROME to its binary.`);
if (spawnSync("python3", ["-c", "from PIL import Image"]).status !== 0) {
  refuse("python3 with Pillow is needed to write the clips.");
}

const temp = mkdtempSync(join(tmpdir(), "meter-media-"));
mkdirSync(out, { recursive: true });

// --- Chrome over its DevTools protocol ---------------------------------------------------------------------------------

async function startChrome() {
  const profile = join(temp, "chrome");
  const child = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--hide-scrollbars",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; !(existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n")); i++) {
    if (i > 600 || child.exitCode !== null) throw new Error("Chrome did not start");
    await wait(100);
  }
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  return { child, port };
}

/** One tab: `send` a command, wait for `once` of an event. */
async function openTab(port) {
  const made = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  const socket = new WebSocket((await made.json()).webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done);
    socket.addEventListener("error", () => fail(new Error("Chrome closed the connection")));
  });
  let next = 0;
  const answers = new Map();
  const events = new Map();
  socket.addEventListener("message", ({ data }) => {
    const said = JSON.parse(data);
    if (said.id === undefined) {
      events.get(said.method)?.();
      events.delete(said.method);
      return;
    }
    const { done, fail } = answers.get(said.id);
    answers.delete(said.id);
    if (said.error) fail(new Error(said.error.message));
    else done(said.result);
  });
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      next += 1;
      answers.set(next, { done, fail });
      socket.send(JSON.stringify({ id: next, method, params }));
    });
  const once = (event) => new Promise((done) => events.set(event, done));
  await send("Page.enable");
  await send("Runtime.enable");
  return { send, once, close: () => socket.close() };
}

/** Opens a file at a window size and theme; with `now`, the page's clock stands at that moment. */
async function open(tab, file, { theme, width, height, scale, now }) {
  await tab.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  });
  await tab.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: theme }],
  });
  if (now !== undefined) {
    await tab.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `Date.now = () => ${Date.parse(now)};`,
    });
  }
  const loaded = tab.once("Page.loadEventFired");
  await tab.send("Page.navigate", { url: `file://${file}` });
  await loaded;
  await run(tab, "document.fonts.ready.then(() => localStorage.clear())");
  await wait(300);
}

async function run(tab, expression) {
  const said = await tab.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (said.exceptionDetails) throw new Error(said.exceptionDetails.exception?.description ?? expression);
  return said.result.value;
}

/** A picture of the window, or of the part of it that `box` names. */
async function shot(tab, file, box) {
  const clip = box === undefined ? {} : { clip: { ...box, scale: 1 } };
  const { data } = await tab.send("Page.captureScreenshot", { format: "png", ...clip });
  writeFileSync(file, Buffer.from(data, "base64"));
}

/** The middle of the first shown element of `selector`, in the window. */
async function middle(tab, selector) {
  const at = await run(
    tab,
    `(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length > 0);
      if (el === undefined) return null;
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`,
  );
  if (at === null) throw new Error(`nothing on the page is ${selector}`);
  return at;
}

/** The box around the first element of each selector, with a margin. */
const boxOf = (tab, selectors, margin) =>
  run(
    tab,
    `(() => {
      const boxes = ${JSON.stringify(selectors)}.map((s) => document.querySelector(s).getBoundingClientRect());
      const x = Math.max(0, Math.min(...boxes.map((b) => b.left)) - ${margin});
      const y = Math.max(0, Math.min(...boxes.map((b) => b.top)) - ${margin});
      const right = Math.min(innerWidth, Math.max(...boxes.map((b) => b.right)) + ${margin});
      const bottom = Math.max(...boxes.map((b) => b.bottom)) + ${margin};
      return { x, y, width: right - x, height: bottom - y };
    })()`,
  );

const mouse = (tab, type, at, more = {}) => tab.send("Input.dispatchMouseEvent", { type, ...at, ...more });

async function click(tab, at) {
  await mouse(tab, "mousePressed", at, { button: "left", clickCount: 1 });
  await mouse(tab, "mouseReleased", at, { button: "left", clickCount: 1 });
}

// --- clips -------------------------------------------------------------------------------------------------------------

const WEBP = `
import json, sys
from PIL import Image
frames = json.load(open(sys.argv[1]))
images = [Image.open(f["file"]).convert("RGB") for f in frames]
images[0].save(sys.argv[2], save_all=True, append_images=images[1:], duration=[f["ms"] for f in frames],
               loop=0, quality=int(sys.argv[3]), method=4, allow_mixed=True, kmin=0, kmax=0)
`;

/** Joins frames `{file, ms}` into one animated WebP that starts over. */
function writeClip(frames, file, quality) {
  const list = join(temp, "frames.json");
  writeFileSync(list, JSON.stringify(frames));
  const made = spawnSync("python3", ["-c", WEBP, list, file, String(quality)], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(made.stderr);
}

function report(name) {
  const file = join(out, name);
  const bytes = statSync(file).size;
  if (bytes > MAX_BYTES) throw new Error(`${name} is ${bytes} bytes, more than 5 MB`);
  process.stdout.write(`${file}  ${Math.round(bytes / 1024)} KB\n`);
}

// --- the page ------------------------------------------------------------------------------------------------------------

/** How many moments of the running limit week the clip shows, and how far apart they are. */
const MOMENTS = 13;

const node = (words, env = {}) => {
  const made = spawnSync(process.execPath, words, {
    encoding: "utf8",
    cwd: REPO,
    env: { PATH: process.env.PATH, HOME: join(temp, "home"), METER_LOCK_DIR: temp, ...env },
  });
  if (made.status !== 0) throw new Error(made.stderr);
  return made.stdout;
};

/** The page at its moment; for the clip also the same page at earlier moments of the running limit week, oldest first. */
function thePage() {
  mkdirSync(join(temp, "home"), { recursive: true });
  const dir = join(temp, "store");
  mkdirSync(dir);
  let now = own.now;
  if (own.store === undefined) {
    now = /METER_NOW=(\S+)/.exec(node(["scripts/demo-store.mjs", "--rich", dir]))[1];
  } else {
    for (const name of ["meter.db", "config.json"]) {
      copyFileSync(join(resolve(own.store), name), join(dir, name), constants.COPYFILE_FICLONE);
    }
  }
  const store = ["--db", join(dir, "meter.db"), "--config", join(dir, "config.json")];
  const make = (file, at) => node(["dist/cli.js", "dashboard", ...store, "--out", file], { METER_NOW: at });
  const file = join(dir, "dashboard.html");
  make(file, now);
  const week = [];
  if (makes("tour")) {
    const db = new DatabaseSync(join(dir, "meter.db"));
    const reset = db
      .prepare(
        "SELECT max(resets_at) AS at FROM limit_snapshots WHERE window = 'seven_day' AND fetched_at <= ?",
      )
      .get(now).at;
    const start = Date.parse(reset) - 7 * 24 * 3_600_000;
    // from the newest moment back: what came after it is deleted from the copy, so the page is the one of that moment
    for (let i = MOMENTS - 1; i >= 1; i--) {
      const at = new Date(start + ((Date.parse(now) - start) * i) / MOMENTS).toISOString();
      for (const [table, column] of [
        ["requests", "ts_utc"],
        ["prompts", "ts_utc"],
        ["sessions", "first_ts"],
        ["limit_snapshots", "fetched_at"],
        ["limit_breakdown", "fetched_at"],
      ]) {
        db.prepare(`DELETE FROM ${table} WHERE ${column} > ?`).run(at);
      }
      const page = join(dir, `week-${i}.html`);
      make(page, at);
      week.unshift({ file: page, now: at });
    }
    db.close();
  }
  return { file, now, day: own.day ?? DAY, week };
}

/** The pointer of the clip: headless Chrome draws none. */
const POINTER = `(() => {
  const el = document.createElement("div");
  el.id = "media-pointer";
  el.innerHTML = '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v20l5.4-5 3.4 8 3.8-1.6-3.4-7.8H19z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  el.style.cssText = "position:fixed;left:0;top:0;z-index:99999;pointer-events:none;line-height:0";
  document.documentElement.append(el);
})()`;

/** The bar of one day in the drawing on show. */
const barOf = (day) => `.chart[data-metric="cost"]:not([hidden]) a[data-day="${day}"]`;

async function tour(tab, theme, page) {
  const height = 760;
  const frames = [];
  let at = { x: 640, y: 560 };
  const frame = async (ms) => {
    const file = join(temp, `tour-${theme}-${frames.length}.png`);
    await shot(tab, file);
    frames.push({ file, ms });
  };
  const place = async (to) => {
    at = to;
    await mouse(tab, "mouseMoved", at);
    await run(
      tab,
      `document.getElementById("media-pointer").style.transform = "translate(${at.x - 2}px,${at.y - 2}px)"`,
    );
  };
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
  const move = async (selector, steps = 7) => {
    const from = at;
    const to = await middle(tab, selector);
    for (let i = 1; i <= steps; i++) {
      const t = ease(i / steps);
      await place({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
      if (i < steps) await frame(45);
    }
    await wait(80);
  };
  const press = async (hold) => {
    await frame(260);
    await click(tab, at);
    await wait(120);
    await frame(hold);
  };
  // the week as it went: one page per moment
  for (const [i, moment] of page.week.entries()) {
    await open(tab, moment.file, { theme, width: WIDTH, height, scale: 1.5, now: moment.now });
    await frame(i === 0 ? 700 : 260);
  }
  // and where it stands
  await open(tab, page.file, { theme, width: WIDTH, height, scale: 1.5, now: page.now });
  await frame(2600);
  // down to the bars
  await run(tab, POINTER);
  await place(at);
  const bottom = await run(
    tab,
    `document.querySelector("#daily-cost").getBoundingClientRect().bottom + 16 - ${height}`,
  );
  const top = await run(tab, `document.querySelector("#tables").getBoundingClientRect().top - 16`);
  const glide = async (from, to, steps) => {
    for (let i = 1; i <= steps; i++) {
      await run(tab, `scrollTo(0, ${from + (to - from) * ease(i / steps)})`);
      await frame(45);
    }
  };
  await glide(0, top, 9);
  await frame(1700);
  await glide(top, bottom, 8);
  const days = [3, 2, 1, 0].map((back) =>
    new Date(Date.parse(page.day) - back * 24 * 3_600_000).toISOString().slice(0, 10),
  );
  for (const day of days) {
    await move(barOf(day), day === days[0] ? 7 : 3);
    await frame(day === page.day ? 1700 : 450);
  }
  // one day, and what was done on it
  await press(500);
  await glide(bottom, top, 9);
  await frame(2300);
  writeClip(frames, join(out, `tour-${theme}.webp`), 76);
  report(`tour-${theme}.webp`);
}

async function pagePictures(tab, theme, page) {
  if (makes("page")) {
    await open(tab, page.file, { theme, width: WIDTH, height: 1008, scale: 2, now: page.now });
    await shot(tab, join(out, `page-${theme}.png`));
    report(`page-${theme}.png`);
  }
  if (makes("day")) {
    // tall enough to have the chart in the window with nothing scrolled
    await open(tab, page.file, { theme, width: WIDTH, height: 1900, scale: 2, now: page.now });
    await mouse(tab, "mouseMoved", await middle(tab, barOf(page.day)));
    await wait(300);
    await shot(tab, join(out, `day-${theme}.png`), await boxOf(tab, ["#daily-cost"], 14));
    report(`day-${theme}.png`);
    await click(tab, await middle(tab, ".btn.view"));
    await wait(300);
    await shot(tab, join(out, `view-${theme}.png`), await boxOf(tab, [".btn.view", "#view-menu"], 14));
    report(`view-${theme}.png`);
  }
}

// --- the first run ---------------------------------------------------------------------------------------------------

/** Runs `meter setup` in a made-up home and returns what it printed, cut at each answer: `[{text, typed}]`. */
async function firstRun() {
  const home = join(temp, "first-run");
  const applications = join(home, "Applications");
  const plugins = join(home, "Library", "Application Support", "SwiftBar", "Plugins");
  mkdirSync(join(applications, "SwiftBar.app"), { recursive: true });
  mkdirSync(plugins, { recursive: true });
  const now = "2026-12-10T15:20:00.000Z";
  for (const [project, chats] of [
    ["trail-map", 31],
    ["invoice-api", 24],
    ["blog", 9],
  ]) {
    const folder = join(home, ".claude", "projects", `-work-${project}`);
    mkdirSync(folder, { recursive: true });
    for (let i = 0; i < chats; i++) {
      const used = new Date(Date.parse(now) - (4 + i * 25) * 60_000);
      writeFileSync(join(folder, `${i}.jsonl`), "");
      utimesSync(join(folder, `${i}.jsonl`), used, used);
    }
  }
  writeFileSync(join(home, ".claude", "settings.json"), '{\n  "model": "opus"\n}\n');

  // the stand-in for launchctl, defaults, pgrep, open, git, xcode-select and what makes the app of the notifications: none of them is started
  let loaded = false;
  const exec = async (file, words) => {
    const said = (stdout) => ({ stdout });
    if (file === "git") return said("git version 2.50.1\n");
    if (file.endsWith("/xcode-select")) return said("/Library/Developer/CommandLineTools\n");
    if (file.endsWith("/defaults")) return said(`${plugins}\n`);
    if (file.endsWith("/pgrep")) return said("501\n");
    if (file.endsWith("/open")) return said("");
    if (file.endsWith("/plutil") || file.endsWith("/codesign") || file.endsWith("/osacompile"))
      return said("");
    if (file.endsWith("/cp")) {
      const resources = join(words.at(-1), "Contents", "Resources");
      mkdirSync(join(resources, "Scripts"), { recursive: true });
      writeFileSync(join(resources, "CocoaAppletAppDelegate.scpt"), "");
      return said("");
    }
    if (file.endsWith("/launchctl") && words[0] === "bootstrap") loaded = true;
    if (file.endsWith("/launchctl") && loaded) return said("\tstate = running\n");
    throw new Error(`${file} ${words[0]}: not there`);
  };
  const never = async () => {
    throw new Error("the first run asked for the network or a key");
  };

  const parts = [{ text: "", typed: null }];
  const say = (text) => {
    parts.at(-1).text += text;
  };
  const answers = ["", "", "", "y"];
  const { main } = await import(new URL("../dist/cli/index.js", import.meta.url).href);
  const { setupCommand } = await import(new URL("../dist/cli/setup.js", import.meta.url).href);
  const command = setupCommand({
    exec,
    ask: async (prompt) => {
      say(`${prompt} `);
      parts.at(-1).typed = answers.shift();
      parts.push({ text: "", typed: null });
      return parts.at(-2).typed;
    },
    fetch: never,
    readKey: never,
    applications: [applications],
    managedSettings: join(home, "managed.json"),
    uid: 501,
    wait: async () => {},
  });
  const env = { HOME: home, USER: "you", METER_NOW: now };
  const code = await main(["setup"], { out: say, err: say, env }, [command]);
  const all = parts.map((part) => part.text).join("");
  if (code !== 0 || answers.length > 0) throw new Error(`the first run ended with ${code}:\n${all}`);
  if (all.includes(temp)) throw new Error("the first run printed the path of the temp folder");
  return parts;
}

const TERMINAL = (font) => `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: "Mono"; src: url("data:font/woff2;base64,${font}"); font-weight: 100 800; }
html, body { margin: 0; background: #0b0d11; }
#bar { height: 34px; display: flex; align-items: center; gap: 8px; padding: 0 14px; background: #1b2028; }
#bar i { width: 12px; height: 12px; border-radius: 50%; background: #475063; }
#screen { height: 620px; overflow: hidden; margin: 12px 18px; }
#text { font: 14px/20px Mono, monospace; color: #dfe4ec; white-space: pre-wrap; margin: 0; font-variant-ligatures: none; }
#text::after { content: ""; display: inline-block; width: 8px; height: 16px; vertical-align: -3px; margin-top: -3px; background: #efb040; }
</style><div id="bar"><i></i><i></i><i></i></div><div id="screen"><pre id="text"></pre></div>`;

async function setupClip(tab) {
  const parts = await firstRun();
  const file = join(temp, "terminal.html");
  writeFileSync(file, TERMINAL(readFileSync(FONT).toString("base64")));
  await open(tab, file, { theme: "dark", width: 1000, height: 678, scale: 1.5 });
  const frames = [];
  let shown = "";
  const show = async (ms) => {
    await run(
      tab,
      `document.getElementById("text").textContent = ${JSON.stringify(shown)};
       document.getElementById("screen").scrollTop = 1e6`,
    );
    const picture = join(temp, `setup-${frames.length}.png`);
    await shot(tab, picture);
    frames.push({ file: picture, ms });
  };
  const type = async (text, ms) => {
    for (const letter of text) {
      shown += letter;
      await show(ms);
    }
  };
  // the first frame is all that a reader sees who has moving pictures switched off
  shown = "$ corlecti-meter setup\n";
  // the time to read each part: the look with the first question, the questions, the list, how it stands
  const holds = [4200, 2800, 3600, 5500, 7000];
  for (const [i, { text, typed }] of parts.entries()) {
    shown += text;
    await show(holds[i]);
    if (typed === null) continue;
    await type(typed, 600);
    shown += "\n";
  }
  writeClip(frames, join(out, "setup.webp"), 80);
  report("setup.webp");
}

// --- the run --------------------------------------------------------------------------------------------------------------

let chrome = null;
try {
  chrome = await startChrome();
  const tab = await openTab(chrome.port);
  if (makes("page") || makes("day") || makes("tour")) {
    const page = thePage();
    for (const theme of THEMES) {
      await pagePictures(tab, theme, page);
      if (makes("tour")) await tour(tab, theme, page);
    }
  }
  if (makes("setup")) await setupClip(tab);
  tab.close();
} finally {
  chrome?.child.kill();
  if (chrome !== null)
    await Promise.race([new Promise((done) => chrome.child.once("exit", done)), wait(5000)]);
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
