#!/usr/bin/env node
// Makes the moving pictures of the README again: npm run build && node scripts/clips.mjs [--out <dir>]
// Writes into docs/img (or --out), each in both themes, in the order the README shows them:
//   window    the 5-hour limit is used up, "Who ate it?", the one session; it ends on "Scroll down", waits and runs again
//   logo      the Corlecti mark above the name, not moving
//   week      the card of the limits over one week, from its reset to the warning, both limits counting down
//   day       a pointer over "Day by day"; a click turns the two cards above to that day
//   notices   four notifications of Meter, and a click on one
//   history   chats are deleted after 30 days, the figures stay
// `--trailer --out <dir>` writes trailer-dark.svg and trailer-light.svg instead: three of them in one, for a video.
// They are drawings of the page `meter dashboard` makes, not recordings: an SVG moves at the rate of the screen and weighs a tenth
// of a clip. So the cards show only what the page has, in its words, order and colours (`src/sinks/dashboard/web/`: `sentence.ts`,
// `limits.ts`, `week.ts`, `window.ts`, `style.ts`; the notifications: `src/rollup/notices.ts`); compare with
// `node scripts/media.mjs --out <dir> page day`. What is added around them (the line above, the big share, the warning mark and
// frame, "Scroll down") has the class `note` where it is a text. Every figure and project is made up, and the README says so.
// The week and the days are drawn from figures typed in here (what the week's forecast says comes from the page's own rule in
// `dist/`), with two liberties: a countdown steps by a quarter of an hour, and the tooltip has a part of its lines. The window
// has no figure of its own: its words, figures and curve are the markup of the page's renderer over
// `scripts/demo-store.mjs --rich`, so it needs `dist/`.
// GitHub starts no picture on a scroll, and the README is under the repository's list of files: every picture runs round, so that
// a reader who comes late still sees it move.
// The same input gives the same bytes. Needs nothing but Node and the build; run it again when that part of the page changes.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// one warning would come: that `node:sqlite` is experimental; dist/cli.js hides it too
process.removeAllListeners("warning");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const trailer = args[0] === "--trailer" && args.shift() !== undefined;
if (args.length === 0 ? trailer : !(args.length === 2 && args[0] === "--out")) {
  process.stderr.write("clips: only --out <dir>, or --trailer --out <dir>, is known.\n");
  process.exit(2);
}
const out = args.length === 2 ? resolve(args[1]) : join(REPO, "docs", "img");
const font = (name) =>
  readFileSync(join(REPO, "fonts", `${name}-latin-wght-normal.woff2`)).toString("base64");
const DM = font("dm-sans");
const JB = font("jetbrains-mono");

/** what the page says of a week: its thresholds and its words */
const RULE = await import(new URL("../dist/rules/forecast.js", import.meta.url).href).catch(() => {
  process.stderr.write("clips: dist/ is missing or stale: run npm run build first.\n");
  process.exit(2);
});

const THEMES = {
  dark: {
    ground: "#0d1014",
    surface: "#151a21",
    raised: "#1c222b",
    line: "#2a313b",
    control: "#6b7686",
    text: "#e8ebf0",
    muted: "#9ba4b1",
    accent: "#f0b34a",
    past: "#6fb8ad",
    hot: "#ff7b5c",
  },
  light: {
    ground: "#eceef1",
    surface: "#ffffff",
    raised: "#f6f7f9",
    line: "#dce0e6",
    control: "#7b8695",
    text: "#14181e",
    muted: "#55606e",
    accent: "#b87a10",
    past: "#1f766b",
    hot: "#b3321f",
  },
};
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
/** smooth 0..1 between a and b */
const ease = (t, a, b) => {
  const x = clamp((t - a) / (b - a));
  return x * x * x * (x * (x * 6 - 15) + 10);
};
const lerp = (a, b, x) => a + (b - a) * x;
const r = (n, d = 2) => +n.toFixed(d);

class Film {
  constructor(w, h, T, still, theme) {
    Object.assign(this, { w, h, T, still, c: THEMES[theme], theme, css: [], defs: [], out: [], n: 0 });
    this.warp = (t) => t;
    this.iter = "infinite";
  }
  add(...s) {
    this.out.push(...s);
    return this;
  }
  /** a class whose css property follows fn(t) (numbers), smooth */
  track(fn, write, tol = 0.04) {
    const N = Math.round(this.T * 20),
      pts = [];
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * this.T;
      pts.push([t, [].concat(fn(this.warp(t)))]);
    }
    const keep = new Set([0, N]),
      stack = [[0, N]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let worst = 0,
        at = -1;
      for (let i = a + 1; i < b; i++) {
        const x = (i - a) / (b - a);
        const e = Math.max(
          ...pts[i][1].map(
            (v, k) => Math.abs(v - lerp(pts[a][1][k], pts[b][1][k], x)) / (Array.isArray(tol) ? tol[k] : tol),
          ),
        );
        if (e > worst) {
          worst = e;
          at = i;
        }
      }
      if (worst > 1) {
        keep.add(at);
        stack.push([a, at], [at, b]);
      }
    }
    const id = "a" + this.n++;
    const ks = [...keep]
      .sort((a, b) => a - b)
      .map((i) => `${r((i / N) * 100, 3)}%{${write(...pts[i][1].map((v) => r(v, 3)))}}`)
      .join("");
    this.css.push(`@keyframes ${id}{${ks}}.${id}{animation:${id} ${this.T}s linear ${this.iter}}`);
    return id;
  }
  move(fn) {
    return this.track(fn, (x, y = 0) => `transform:translate(${x}px,${y}px)`);
  }
  turn(fn) {
    return this.track(fn, (x, y, a) => `transform:translate(${x}px,${y}px) rotate(${a}deg)`);
  }
  sy(fn) {
    return this.track(fn, (x) => `transform:scaleY(${x})`, 0.0005);
  }
  fade(fn) {
    return this.track(fn, (x) => `opacity:${x}`, 0.006);
  }
  clip(x, y, w, h, rx = 0) {
    const id = "c" + this.n++;
    this.defs.push(
      `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/></clipPath>`,
    );
    return `clip-path="url(#${id})"`;
  }
  /** shows `body` left of a moving edge: a clip that slides one way and its content the other way */
  wipe(x, y, w, h, edge, body) {
    const a = this.move((t) => [edge(t) - w - x + 0, 0]),
      b = this.move((t) => [-(edge(t) - w - x), 0]);
    return `<g class="${a}"><g ${this.clip(x, y, w, h)}><g class="${b}">${body}</g></g></g>`;
  }
  /** text that changes in steps: say(t) returns the words */
  words(x, y, say, cls, extra = "", size = 20) {
    const N = Math.round(this.T * 30),
      list = [],
      at = [];
    let last = null;
    for (let i = 0; i < N; i++) {
      const s = String(say(this.warp((i + 0.5) / 30)));
      if (s !== last) {
        let k = list.indexOf(s);
        if (k < 0) k = list.push(s) - 1;
        at.push([(i / N) * 100, k]);
        last = s;
      }
    }
    if (list.length === 1) return this.text(x, y, list[0], cls, extra);
    const step = Math.ceil(size * 1.7),
      id = "a" + this.n++;
    const ks = at.map(([p, k]) => `${r(p, 3)}%{transform:translateY(${-k * step}px)}`).join("");
    this.css.push(
      `@keyframes ${id}{${ks}100%{transform:translateY(${-at.at(-1)[1] * step}px)}}.${id}{animation:${id} ${this.T}s step-end ${this.iter}}`,
    );
    return `<g ${this.clip(-50, y - size * 1.15, this.w + 3000, step * 0.95)}><g class="${id}">${list.map((s, k) => this.text(x, y + k * step, s, cls, extra)).join("")}</g></g>`;
  }
  text(x, y, s, cls = "", extra = "") {
    return `<text x="${r(x)}" y="${r(y)}" class="${cls}" ${extra}>${String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`;
  }
  box(x, y, w, h, rx, fill, stroke = "none", extra = "") {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" ${extra}/>`;
  }
  pointer(cls) {
    return `<g class="${cls}"><path d="M0 0V19L4.6 14.8 7.6 21.8 10.8 20.4 7.8 13.6H14Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></g>`;
  }
  svg(title) {
    const c = this.c;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${this.w} ${this.h}" width="${this.w}" height="${this.h}" role="img"><title>${title}</title><style>` +
      `@font-face{font-family:D;font-weight:100 1000;src:url(data:font/woff2;base64,${DM})}@font-face{font-family:J;font-weight:100 800;src:url(data:font/woff2;base64,${JB})}` +
      `text{font:400 14px D,system-ui,sans-serif;fill:${c.text}}.m{fill:${c.muted}}.b{font-weight:600}.mid{font-weight:500}.s14{font-size:14px}.j{font-family:J,ui-monospace,monospace}.e{text-anchor:end}.c{text-anchor:middle}.hot{fill:${c.hot}}.fine{fill:${c.past}}` +
      `.s12{font-size:12px}.s13{font-size:13px}.s15{font-size:15px}.s16{font-size:16px}.s18{font-size:18px}.s20{font-size:20px}.s22{font-size:22px}.s26{font-size:26px;letter-spacing:-.5px}` +
      this.css.join("") +
      // a reader who asked for less motion sees the frame that says the most
      `@media(prefers-reduced-motion:reduce){*{animation-play-state:paused!important;animation-delay:-${this.still}s!important}}` +
      `</style><defs>${this.defs.join("")}</defs>${this.out.join("")}</svg>`
    );
  }
}

// The example: a limit week from Wed 9 Dec 2026, 21:00, its hours counted from the reset. [from, to, points of the limit]
const S = (x) => {
  x = clamp(x);
  return x * x * (3 - 2 * x);
};
const WORK = [
    [0, 2.2, 1],
    [12.5, 16.7, 5],
    [18, 22.5, 6],
    [36, 40.6, 5],
    [42, 47, 7],
    [62, 66.2, 9],
    [67.5, 72.2, 13],
    [84.5, 89, 12],
    [92, 96.3, 19],
  ],
  END = 96.5,
  PER = 9.4;
const LAST = [
  [13, 17, 4],
  [19, 23, 7],
  [37, 41, 6],
  [43, 46, 5],
  [60, 65, 8],
  [69, 71, 4],
  [86, 90, 9],
  [92, 95, 6],
  [108, 113, 4],
  [117, 120, 4],
  [133, 137, 4],
  [140, 144, 3],
  [159.2, 160.1, 20],
];
const sum = (B) => (h) => B.reduce((n, [a, b, w]) => n + w * S((h - a) / (b - a)), 0),
  week = sum(WORK),
  last = sum(LAST);
const win = (h) => WORK.find(([a]) => h >= a && h < a + 5) ?? null;
/** a window is open, or the next one opens so soon that a dash between the two would only flicker */
const live = (h) => win(h) !== null || WORK.some(([a]) => a > h && a - h < 1);
const five = (h) => {
  const w = [...WORK].reverse().find(([a]) => h >= a);
  return w[2] * S((h - w[0]) / (w[1] - w[0])) * 4.9;
};
const DAY = ["Wed", "Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"],
  two = (n) => String(n).padStart(2, "0");
const at = (h) => {
  const x = 21 + h,
    d = Math.floor(x / 24 + 1e-9);
  return {
    day: DAY[d],
    n: 9 + d,
    time: `${two(Math.floor(x % 24))}:${two((Math.floor(((x % 1) * 60) / 15 + 1e-6) * 15) % 60)}`,
  };
};
// what may be said of the week is the page's own rule and words; the example is told in the zone of its clock, so UTC serves
const RESET = Date.UTC(2026, 11, 9, 21),
  forecast = (h) => {
    const pct = Math.max(week(h), 0.01);
    return RULE.forecastOf((pct / h) * 168, RESET + ((h * 100) / pct) * 3.6e6, h);
  },
  state = (h) => (h < 24 ? "none" : forecast(h).verdict),
  news = (h) => RULE.forecastWords(forecast(h), "UTC", "2026-12-13")[1];
const usd = (n) => "$" + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ","),
  int = (n) => Math.round(n).toLocaleString("en-US");
const s_ = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** as the page's clock says it, the minutes in quarters, for nobody reads single ones at this speed */
const left = (h) => {
  const m = Math.max(1, Math.round(h * 4) * 15),
    d = Math.floor(m / 1440),
    q = Math.floor((m % 1440) / 60);
  return d
    ? `${s_(d, "day")}${q ? ` ${q} h` : ""}`
    : q
      ? `${q} h${m % 60 ? ` ${m % 60} min` : ""}`
      : `${m % 60} min`;
};
/** seconds -> hour of the week: hours of work pass slowly, nights and breaks quickly */
function clockOf(seconds) {
  const busy = (h) => (WORK.some(([a, b]) => h >= a - 0.3 && h <= b + 0.3) ? 1 : 0),
    N = 950,
    dt = END / N,
    slow = (h) => {
      let n = 0;
      for (let k = -6; k <= 6; k++) n += busy(h + k * 0.25);
      return n / 13;
    };
  const T = [0];
  for (let i = 0; i < N; i++) {
    const h = (i + 0.5) * dt;
    const edge = 1 + 2.2 * Math.max(0, 1 - h / 1.2) + 1.6 * Math.max(0, 1 - (END - h) / 1.2);
    T.push(T[i] + dt * lerp(1 / 3.4, 1, slow(h)) * edge);
  }
  const all = T[N];
  return (t) => {
    const x = clamp(t / seconds) * all;
    let a = 0,
      b = N;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (T[m] <= x) a = m;
      else b = m;
    }
    return (a + (x - T[a]) / (T[b] - T[a])) * dt;
  };
}
const card = (f, x, y, w, h, head) => {
  const c = f.c;
  return (
    f.box(x, y, w, h, 14, c.surface, c.line) +
    (head
      ? `<path d="M${x + 14} ${y + 0.5}H${x + w - 14}A13.5 13.5 0 0 1 ${x + w - 0.5} ${y + 14}V${y + head}H${x + 0.5}V${y + 14}A13.5 13.5 0 0 1 ${x + 14} ${y + 0.5}Z" fill="${c.raised}"/><path d="M${x} ${y + head}H${x + w}" stroke="${c.line}"/>`
      : "")
  );
};
const tabs = (f, x, y, list) => {
  const c = f.c;
  let X = x,
    s = "";
  const W = list.map(([, w]) => w),
    all = W.reduce((a, b) => a + b, 0);
  s += f.box(x - all - 3, y, all + 6, 32, 9, c.ground, c.line);
  X = x - all;
  list.forEach(([n, w], i) => {
    if (!i)
      s += `<g ${f.clip(X, y + 3, w, 26)}>${f.box(X, y + 3, w, 26, 7, c.accent)}${f.box(X, y + 1, w, 26, 7, c.raised)}</g>`;
    s += f.text(X + w / 2, y + 21, n, i ? "m s13 c" : "b s13 c");
    X += w;
  });
  return s;
};
const caret = (f, x, y, n) =>
  `<path d="M${x} ${y - 9}l8 4.5-8 4.5Z" fill="${f.c.text}"/>` + f.text(x + 16, y, n, "s15");
const ground = (f) => {
  const c = f.c;
  return `<rect width="${f.w}" height="${f.h}" rx="14" fill="${c.ground}"/>`;
};

// ---- the week ------------------------------------------------------------------------------------------------
function weekScene(f, H) {
  const c = f.c,
    x = 16,
    y = 16,
    w = f.w - 32,
    h = f.h - 32,
    L = 414,
    px = x + 26,
    bw = L - 52;
  const share = (want, cut) =>
    f.fade((t) => {
      let n = 0;
      for (let k = -4; k <= 4; k++) n += state(H(clamp(t + k * 0.035, 0, f.T - 0.01))) === want ? 1 : 0;
      return cut ? clamp(n / 4.5 - 1) : n / 9;
    });
  const three = (make, cut) =>
    ["none", "lasts", "close", "short"].map((k) => `<g class="${share(k, cut)}">${make(k)}</g>`).join("");
  const ink = (k) => (k === "short" ? c.hot : c.accent),
    both = (b) => three((k) => b.replaceAll("@", ink(k)));
  // words of one state only change while it holds
  const hold = (want, fn) => {
    let was = null;
    const pick = (t) => {
      const q = H(t);
      if (state(q) === want) was = fn(q);
      return was ?? fn({ none: 0, lasts: 30, close: 72, short: END }[want]);
    };
    return pick;
  };
  let s =
    card(f, x, y, w, h) +
    `<g class="${share("short")}">${f.box(x, y, w, h, 14, "none", c.hot, 'stroke-width="1.6"')}</g><path d="M${x + L} ${y}V${y + h}" stroke="${c.line}"/>`;
  const y1 = y + 48,
    y2 = y + 82,
    sub = (i, want, fn) => f.words(px, y + 112 + i * 22, hold(want, fn), "m s15", "", 15),
    pct = (q) => Math.round(week(q)) + "%",
    gone = (q) => Math.round(q / 1.68) + "%";
  s += three(
    (k) =>
      k === "none"
        ? f.text(px, y1, "It is too early in the", "s26 b") +
          f.text(px, y2, "week to judge", "s26 b") +
          sub(0, k, (q) => `${pct(q)} used so far. A forecast needs readings`) +
          f.text(px, y + 134, "at least a day apart. The week resets on", "m s15") +
          f.text(px, y + 156, "Wed 16 Dec, 21:00.", "m s15")
        : f.text(px, y1, k === "close" ? "The weekly limit:" : "The weekly limit", "s26 b") +
          f.words(px, y2, hold(k, news), `s26 b${{ lasts: " fine", short: " hot" }[k] ?? ""}`, "", 26) +
          sub(0, k, (q) => `${pct(q)} used, ${gone(q)} of the week gone.`) +
          (k === "lasts"
            ? sub(
                1,
                k,
                (q) =>
                  `At this pace you reach about ${Math.max(Math.round(forecast(q).end / 10), Math.ceil(week(q) / 10)) * 10}%`,
              ) + f.text(px, y + 156, "by Wed 16 Dec, 21:00.", "m s15")
            : f.text(
                px,
                y + 134,
                k === "close"
                  ? "At this pace it is about used up when the"
                  : "At this pace it is used up before the week",
                "m s15",
              ) +
              f.text(
                px,
                y + 156,
                `${k === "close" ? "week resets" : "resets"} on Wed 16 Dec, 21:00.`,
                "m s15",
              )),
    true,
  );
  const track = (Y, v, fill) =>
    f.box(px, Y, bw, 12, 6, c.ground, c.control) +
    `<g ${f.clip(px + 1.5, Y + 1.5, bw - 3, 9, 4.5)}><g class="${f.move((t) => [-(bw - 3) * (1 - v(t) / 100), 0])}">${fill(f.box(px + 1.5, Y + 1.5, bw - 3, 9, 4.5, "@"))}</g></g>`;
  const g1 = y + 202,
    g2 = y + 286;
  s +=
    f.text(px, g1, "This week", "s16 mid") +
    f.words(px + bw, g1 + 1, (t) => pct(H(t)), "b j s22 e", "", 22) +
    track(g1 + 13, (t) => week(H(t)), both) +
    `<g class="${f.move((t) => [(bw * H(t)) / 168, 0])}">${f.box(px - 1, g1 + 9, 2, 20, 1, c.text)}</g>` +
    f.words(px, g1 + 45, (t) => "Resets in " + left(168 - H(t)), "m s14", "", 14) +
    f.words(px + bw, g1 + 45, (t) => "even pace: " + gone(H(t)), "m s14 e", "", 14);
  // the 5-hour window: it opens with the first request, counts down, and is a dash once it has reset
  const seen = (want) =>
    f.fade((t) => {
      let n = 0;
      for (let k = -2; k <= 2; k++) n += live(H(clamp(t + k * 0.03, 0, f.T - 0.01))) === want ? 1 : 0;
      return clamp((n / 5) * 2 - 1);
    });
  const open = seen(true);
  const shut = seen(false);
  let l5 = "5 h";
  const five_ = (t) => {
    const q = H(t),
      v = win(q);
    if (v) l5 = left(v[0] + 5 - q);
    return "Resets in " + l5;
  };
  s +=
    f.text(px, g2, "5-hour window", "s16 mid") +
    `<g class="${open}">${f.words(px + bw, g2 + 1, (t) => Math.round(five(H(t))) + "%", "b j s22 e", "", 22)}${track(
      g2 + 13,
      (t) => five(H(t)),
      (b) => b.replaceAll("@", c.accent),
    )}${f.words(px, g2 + 45, five_, "m s14", "", 14)}</g><g class="${shut}">${f.text(px + bw, g2 + 1, "–", "b j s22 e")}${f.text(px, g2 + 24, "Reset since the last reading", "m s14")}</g>`;
  s += f.words(
    px,
    y + h - 24,
    (t) => `Plan: Max 5x (from Claude Code) · Read today ${at(H(t)).time}`,
    "m s13",
    "",
    13,
  );
  // the curve
  const gx = x + L + 24,
    X0 = gx + 40,
    PW = x + w - 26 - X0,
    Y0 = y + 66,
    PH = 196,
    X = (q) => X0 + (PW * q) / 168,
    Y = (p) => Y0 + PH * (1 - p / 100);
  s +=
    f.text(gx, y + 36, "This week", "b s16") +
    f.text(gx + 96, y + 36, "‹", "m s16") +
    f.text(gx + 118, y + 36, "9 Dec – 16 Dec", "m s14") +
    f.text(gx + 222, y + 36, "›", "m s16", 'opacity=".5"') +
    f.box(x + w - 204, y + 24, 15, 15, 3.5, c.accent) +
    `<path d="M${x + w - 200.5} ${y + 31.5}l3 3.2 5.4-6.4" fill="none" stroke="${c.surface}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
    f.text(x + w - 26, y + 36, "Compare with last week", "m s14 e");
  for (const p of [0, 50, 100])
    s +=
      `<path d="M${X0} ${Y(p)}H${X0 + PW}" stroke="${c.line}"/>` +
      f.text(X0 - 8, Y(p) + 4, p + "%", "m j s12 e");
  for (let d = 0; d < 7; d++)
    s +=
      (d ? `<path d="M${r(X(d * 24))} ${Y0}V${Y0 + PH}" stroke="${c.line}"/>` : "") +
      f.text(X(d * 24 + 12), Y0 + PH + 20, ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][d], "m j s12 c");
  const steps = (fn, to, q) => {
    let d = `M${r(X(0), 1)} ${r(Y(fn(0)), 1)}`,
      p = null;
    for (let h = 0; h < to; h += q) {
      const v = r(Y(fn(h + q / 2)), 1);
      if (v !== p) d += `H${r(X(h), 1)}V${v}`;
      p = v;
    }
    return d + `H${r(X(to), 1)}`;
  };
  s += `<path d="M${X0} ${Y(0)}L${X0 + PW} ${Y(100)}" stroke="${c.control}" stroke-width="1.2" stroke-dasharray="2 5"/><path d="${steps(last, 168, 1)}" fill="none" stroke="${c.past}" stroke-width="1.8" stroke-dasharray="7 4"/>`;
  const now = (t) => [X(H(t)), Y(week(H(t)))],
    line = steps(week, END, 0.5);
  s += `<g ${f.clip(X0, Y0, PW, PH)}><g class="${f.fade((t) => ease(H(t), 22.5, 25))}"><g class="${f.turn(
    (t) => {
      const q = Math.max(H(t), 1);
      return [...now(t), (Math.atan2((-(week(q) / q) * PH) / 100, PW / 168) * 180) / Math.PI];
    },
  )}">${both(`<path d="M9 0H900" stroke="@" stroke-width="2.8" stroke-dasharray=".1 7" stroke-linecap="round"/>`)}</g></g></g>`;
  s += f.wipe(
    X0 - 2,
    Y0 - 4,
    PW + 2,
    PH + 6,
    (t) => X(H(t)),
    both(
      `<path d="${line}V${Y(0)}H${X0}Z" fill="@" opacity=".12"/><path d="${line}" fill="none" stroke="@" stroke-width="3" stroke-linejoin="round"/>`,
    ),
  );
  s += `<g class="${f.move(now)}">${both(`<circle r="5.5" fill="@"/>`)}</g><g class="${f.move((t) => {
    const [a, b] = now(t);
    return [a + 14, Math.min(b + 24, Y0 + PH - 8)];
  })}">${three((k) => f.words(0, 0, (t) => pct(H(t)), "b j s13", `style="fill:${ink(k)};paint-order:stroke;stroke:${c.surface};stroke-width:4px"`, 13))}</g>`;
  const ly = Y0 + PH + 52,
    sw = (X, b) => `<g transform="translate(${X},${ly - 4.5})">${b}</g>`;
  s +=
    sw(gx, both(`<path d="M0 0h20" stroke="@" stroke-width="3"/>`)) +
    f.text(gx + 27, ly, "This week", "m s13") +
    sw(gx + 102, `<path d="M0 0h20" stroke="${c.past}" stroke-width="2" stroke-dasharray="8 4"/>`) +
    f.text(gx + 129, ly, "Previous week (2 Dec – 9 Dec)", "m s13") +
    sw(gx + 330, `<path d="M0 0h20" stroke="${c.control}" stroke-width="1.4" stroke-dasharray="2 4"/>`) +
    f.text(gx + 357, ly, "Even pace", "m s13") +
    `<g transform="translate(0,22)">${three((k) =>
      k === "none"
        ? ""
        : sw(
            gx,
            `<path d="M1 0h20" stroke="${ink(k)}" stroke-width="2.8" stroke-dasharray=".1 6" stroke-linecap="round"/>`,
          ) + f.text(gx + 27, ly, RULE.FORECAST_LABEL[k], "m s13"),
    )}</g>`;
  const fy = ly + 58;
  s += `<path d="M${gx} ${fy - 22}H${x + w - 26}" stroke="${c.line}"/>`;
  [
    ["Peak", 0, (q) => pct(q)],
    [
      "vs last week at this hour",
      62,
      (q) => {
        const d = Math.round(week(q) - last(q));
        return `${d > 0 ? "+" : ""}${d} pts`;
      },
    ],
    ["≈ API $ in week", 238, (q) => "≈ " + usd((Math.round(week(q) * 4) / 4) * PER)],
  ].forEach(([n, dx, v]) => {
    s += f.text(gx + dx, fy, n, "m s13") + f.words(gx + dx, fy + 22, (t) => v(H(t)), "j s15 mid", "", 15);
  });
  return s;
}

// ---- where it went -------------------------------------------------------------------------------------------
const BARS = [
  62, 8, 0, 96, 118, 131, 104, 88, 22, 0, 109, 126, 142, 120, 95, 14, 6, 117, 133, 158, 149, 101, 0, 38, 112,
  108, 103, 132, 160, 291,
].map((v, i) => (i === 29 ? (week(END) - week(75)) * PER : v ? v + ((i * 37) % 100) / 100 : 0));
const WEEKD = ["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"],
  name = (i) => `${WEEKD[i % 7]} ${i < 17 ? 14 + i : i - 16} ${i < 17 ? "Nov" : "Dec"}`;
const NAMES = ["trail-map", "invoice-api", "recipe-box", "photo-sorter", "blog"];
const WK = {
  usd: week(END) * PER,
  share: [0.41, 0.24, 0.17, 0.11, 0.07],
  prompts: [96, 61, 44, 25, 18],
  req: [2104, 1236, 871, 562, 358],
  sess: 31,
  hours: [0, 0, 0, 0, 0, 0, 0, 0, 2, 31, 52, 49, 30, 14, 22, 47, 66, 71, 58, 34, 12, 8, 3, 0],
};
const DY = {
  usd: BARS[29],
  share: [0.52, 0.22, 0.14, 0.08, 0.04],
  prompts: [42, 17, 12, 7, 3],
  req: [1010, 402, 265, 149, 78],
  sess: 9,
  hours: [0, 0, 0, 0, 0, 0, 0, 0, 0, 24, 48, 55, 51, 33, 6, 0, 0, 58, 71, 66, 52, 39, 0, 0],
};
const plus = (a) => a.reduce((x, y) => x + y, 0);
function dayScene(f) {
  const c = f.c,
    x = 16,
    w = f.w - 32,
    W1 = 634,
    gap = 16,
    x2 = x + W1 + gap,
    W2 = w - W1 - gap,
    H1 = 372,
    y2 = 16 + H1 + gap,
    H2 = 344,
    CLICK = 6.7,
    BACK = 12.6;
  const m = (t) => ease(t, CLICK + 0.05, CLICK + 1.05) * (1 - ease(t, BACK, BACK + 1)),
    q = (t) => Math.round(m(t) * 14) / 14,
    mix = (a, b) => (t) => lerp(a, b, m(t)),
    num = (a, b, fmt) => (t) => fmt(lerp(a, b, q(t)));
  const wk = f.fade((t) => clamp(1 - m(t) * 2.2)),
    dy = f.fade((t) => clamp(m(t) * 2.2 - 1.2));
  const swap = (a, b) => `<g class="${wk}">${a}</g><g class="${dy}">${b}</g>`,
    title = (X, n) =>
      swap(
        f.text(X, 16 + 34, `${n}, since the reset on Wed 9 Dec, 21:00`, "b s16"),
        f.text(X, 16 + 34, `${n}, Sun 13 Dec`, "b s16"),
      );
  let s =
    card(f, x, 16, W1, H1, 54) +
    title(x + 20, "Where it went") +
    tabs(f, x + W1 - 18, 27, [
      ["Projects", 74],
      ["Models", 66],
    ]);
  const col = [x + 288, x + 398, x + 490, x + W1 - 32],
    rowY = (i) => 16 + 126 + i * 42;
  s +=
    f.text(x + 32, 16 + 88, "Project", "m s14") +
    ["Share", "Cost", "Prompts", "Requests"].map((n, i) => f.text(col[i], 16 + 88, n, "m s14 e")).join("") +
    `<path d="M${x + 20} ${16 + 102}H${x + W1 - 20}" stroke="${c.line}"/>`;
  NAMES.forEach((n, i) => {
    const Y = rowY(i) + 2,
      bx = x + 168,
      bw = 76;
    s +=
      `<text x="${x + 32}" y="${Y}" class="s15" style="text-decoration:underline;text-underline-offset:4px;text-decoration-color:${c.control}">${n}</text>` +
      f.box(bx, Y - 10, bw, 8, 4, c.ground, c.control) +
      `<g ${f.clip(bx + 1, Y - 9, bw - 2, 6, 3)}><g class="${f.move((t) => [-(bw - 2) * (1 - mix(WK.share[i], DY.share[i])(t)), 0])}">${f.box(bx + 1, Y - 9, bw - 2, 6, 3, c.past)}</g></g>`;
    s +=
      f.words(
        col[0],
        Y,
        num(WK.share[i] * 100, DY.share[i] * 100, (v) => Math.round(v) + "%"),
        "j s14 e",
        "",
        14,
      ) +
      f.words(col[1], Y, num(WK.usd * WK.share[i], DY.usd * DY.share[i], usd), "j s14 e", "", 14) +
      f.words(col[2], Y, num(WK.prompts[i], DY.prompts[i], int), "j s14 e", "", 14) +
      f.words(col[3], Y, num(WK.req[i], DY.req[i], int), "j s14 e", "", 14) +
      `<path d="M${x + 20} ${Y + 16}H${x + W1 - 20}" stroke="${c.line}"/>`;
  });
  const TY = rowY(5) + 2;
  s +=
    f.text(x + 32, TY, "Total", "b s15") +
    f.words(col[1], TY, num(WK.usd, DY.usd, usd), "b j s14 e", "", 14) +
    f.words(col[2], TY, num(plus(WK.prompts), plus(DY.prompts), int), "b j s14 e", "", 14) +
    f.words(col[3], TY, num(plus(WK.req), plus(DY.req), int), "b j s14 e", "", 14);
  // Details
  s +=
    card(f, x2, 16, W2, H1, 54) +
    swap(
      f.text(x2 + 18, 43, "Details, since the reset on", "b s14") +
        f.text(x2 + 18, 61, "Wed 9 Dec, 21:00", "b s14"),
      f.text(x2 + 18, 50, "Details, Sun 13 Dec", "b s16"),
    ) +
    f.text(x2 + 18, 16 + 82, "Requests by hour", "m s14");
  const hx = x2 + 18,
    hw = (W2 - 36) / 24,
    hy = 16 + 170;
  WK.hours.forEach((v, i) => {
    s += `<g transform="translate(${r(hx + i * hw)},${hy})"><g class="${f.sy(mix(Math.max(v, 1.5) / 72, Math.max(DY.hours[i], 1.5) / 72))}">${f.box(0, -72, r(hw - 2), 72, 1.5, c.past)}</g></g>`;
  });
  s += `<path d="M${hx} ${hy}H${hx + hw * 24}" stroke="${c.control}"/>`;
  for (const i of [0, 6, 12, 18, 23]) s += f.text(hx + (i + 0.5) * hw, hy + 17, i, "m j s12 c");
  [
    ["Cost", WK.usd, DY.usd, usd],
    ["Prompts", plus(WK.prompts), plus(DY.prompts), int],
    ["Requests", plus(WK.req), plus(DY.req), int],
    ["Sessions", WK.sess, DY.sess, int],
  ].forEach(([n, a, b, g], i) => {
    const Y = 16 + 218 + i * 27;
    s += f.text(hx, Y, n, "m s14") + f.words(x2 + W2 - 18, Y, num(a, b, g), "j s14 e", "", 14);
  });
  s += caret(f, hx, 16 + 328, "Tokens") + caret(f, hx, 16 + 354, "Comparisons");
  // Day by day
  const total = plus(BARS),
    peak = 29;
  s +=
    card(f, x, y2, w, H2, 54) +
    f.text(x + 20, y2 + 34, "Day by day, last 30 days", "b s16") +
    // the chart's pager, on its newest page: there is nothing later to turn to
    ["‹", "›"]
      .map(
        (a, i) =>
          `<g opacity="${i ? 0.45 : 1}">${f.box(x + 228 + i * 36, y2 + 12, 32, 32, 7, "none", c.control)}` +
          `${f.text(x + 244 + i * 36, y2 + 34, a, "c s18")}</g>`,
      )
      .join("") +
    tabs(f, x + w - 18, y2 + 11, [
      ["Cost", 56],
      ["Prompts", 74],
      ["Requests", 78],
      ["Sessions", 76],
      ["Input", 56],
      ["Output", 64],
      ["Cache read", 92],
      ["Cache write", 92],
    ]);
  s += f.text(
    x + 20,
    y2 + 84,
    `Total ${usd(total)} · ${usd(total / 30)} a day on average · peak ${usd(BARS[peak])} on ${name(peak)}`,
    "m s14",
  );
  const gx = x + 76,
    gw = w - 76 - 24,
    st = gw / 30,
    by = y2 + 262,
    k = 140 / 300;
  for (const v of [0, 100, 200, 300])
    s +=
      `<path d="M${gx} ${r(by - v * k)}H${gx + gw}" stroke="${v ? c.line : c.control}"/>` +
      f.text(gx - 10, by - v * k + 4, "$" + v, "m j s13 e");
  const wash = (i, n, extra = "") =>
    `<rect x="${r(gx + i * st)}" y="${by - 152}" width="${r(st * n)}" height="152" fill="${c.accent}" fill-opacity=".1" ${extra}/>`;
  s += `<g class="${wk}">${wash(25, 5)}</g><g class="${dy}">${wash(29, 1, `stroke="${c.accent}" stroke-width="1.6"`)}</g>`;
  const even = (v) => {
      v = clamp(v);
      return v < 0.15 ? (v * v) / 0.255 : v > 0.85 ? 1 - ((1 - v) * (1 - v)) / 0.255 : (v - 0.075) / 0.85;
    },
    PX = (t) => lerp(3.5, 29.5, even((t - 1.5) / 4.7)),
    idx = (t) => clamp(Math.floor(PX(t)), 0, 29),
    on = (t) => ease(t, 1.2, 1.6) * (1 - ease(t, CLICK + 0.1, CLICK + 0.4));
  BARS.forEach((v, i) => {
    const X = r(gx + i * st + 3.5),
      B = r(Math.max(2, v * k)),
      bw = r(st - 7),
      teal = f.box(X, r(by - B), bw, B, 2.5, c.past, c.past, 'fill-opacity=".5" stroke-width="1.4"'),
      amber = f.box(X, r(by - B), bw, B, 2.5, c.accent);
    s +=
      i < 25
        ? teal
        : i === 29
          ? amber
          : `<g class="${f.fade(m)}">${teal}</g><g class="${f.fade((t) => 1 - m(t))}">${amber}</g>`;
    if (i >= 3)
      s += `<g class="${f.fade((t) => on(t) * clamp(1.6 - Math.abs(PX(t) - i - 0.5) * 2.2))}">${f.box(X, r(by - B), bw, B, 2.5, "none", c.text, 'stroke-width="1.8"')}</g>`;
    s += f.text(gx + (i + 0.5) * st, by + 18, i < 17 ? 14 + i : i - 16, "m j s12 c");
    if (i === 0 || i === 17) s += f.text(gx + (i + 0.5) * st, by + 33, i ? "Dec" : "Nov", "m j s12 c");
  });
  s += f.text(
    x + 20,
    y2 + H2 - 20,
    "Point at a bar for its figures, or select a day to see its projects and hours.",
    "m s14",
  );
  // the figures of the day under the pointer
  const TW = 176,
    ty = y2 + 66,
    cell = (Y, n, fn, cls = "m s13") =>
      f.text(12, Y, n, cls) + f.words(TW - 12, Y, (t) => fn(idx(t)), "j s13 e", "", 13),
    part = (i) => (i === 29 ? DY.share : [0.44, 0.27, 0.18]);
  s += `<g class="${f.fade(on)}"><g class="${f.move((t) => [clamp(gx + PX(t) * st - TW - 16, x + 84, x + w), 0])}">${f.box(0, ty, TW, 182, 8, c.raised, c.control)}${f.words(12, ty + 23, (t) => name(idx(t)), "b s14", "", 14)}${cell(ty + 45, "Cost", (i) => usd(BARS[i]))}${cell(ty + 64, "Prompts", (i) => int(i === 29 ? plus(DY.prompts) : BARS[i] * 0.24))}${cell(ty + 83, "Requests", (i) => int(i === 29 ? plus(DY.req) : BARS[i] * 7.1))}${cell(ty + 102, "Sessions", (i) => int(i === 29 ? DY.sess : BARS[i] ? 1 + BARS[i] / 26 : 0))}<path d="M12 ${ty + 113}H${TW - 12}" stroke="${c.line}"/>${[0, 1, 2].map((j) => cell(ty + 131 + j * 19, NAMES[j], (i) => usd(BARS[i] * part(i)[j]), "s13")).join("")}</g></g>`;
  const cur = (t) => [gx + PX(t) * st, by - 34 + Math.sin(PX(t) * 0.45) * 5];
  s += `<g class="${f.fade((t) => ease(t, 1, 1.4) * (1 - ease(t, CLICK + 1.4, CLICK + 1.9)))}"><g class="${f.move(cur)}"><g class="${f.fade((t) => ease(t, CLICK - 0.14, CLICK) * (1 - ease(t, CLICK + 0.05, CLICK + 0.5)))}"><circle r="15" fill="none" stroke="${c.text}" stroke-width="2"/></g></g>${f.pointer(f.move(cur))}</g>`;
  return s;
}

// ---- where the 5-hour limit went -----------------------------------------------------------------------------
/** The block of the page for the used-up window of the rich demo store, as the renderer writes it. */
async function windowMarkup() {
  const temp = mkdtempSync(join(tmpdir(), "meter-clips-"));
  try {
    const from = (path) => import(new URL(`../dist/${path}`, import.meta.url).href);
    let page;
    let web;
    let configs;
    let sources;
    try {
      page = await from("sinks/dashboard/local.js");
      web = await from("sinks/dashboard/web/window.js");
      configs = await from("config/index.js");
      sources = await from("store/sources.js");
    } catch {
      process.stderr.write("clips: dist/ is missing or stale: run npm run build first.\n");
      process.exit(2);
    }
    const store = join(temp, "store");
    mkdirSync(store);
    const made = spawnSync(process.execPath, [join(REPO, "scripts", "demo-store.mjs"), "--rich", store], {
      encoding: "utf8",
    });
    const now = made.stdout.match(/METER_NOW=(\S+)/)?.[1];
    if (made.status !== 0 || now === undefined) throw new Error(`clips: no demo store: ${made.stderr}`);
    const db = join(store, "meter.db");
    const config = configs.loadConfig({
      path: join(store, "config.json"),
      env: { HOME: temp },
      flags: { db },
    });
    const reader = sources.openReader(db);
    const data = page.buildLocalData(reader, config, now, temp);
    reader.close();
    const windows = data.windows.filter((w) => w.startsAt === "2026-12-09T12:10:00.000Z");
    if (windows.length !== 1) throw new Error("clips: the demo store has no window of 9 December, 12:10");
    return (
      web.win5Panel(windows, data.tz, data.today, Date.parse(now)) +
      web.win5Blocks(windows, data.tz, data.today).get(windows[0].startsAt)()
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
/** The words of a piece of markup. */
const plain = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
/** What `pattern` finds in the markup; a renderer that says it in another way stops the script instead of leaving a hole. */
const need = (html, pattern) => {
  const found = html.match(pattern);
  if (found === null)
    throw new Error(`clips: the page has no ${pattern}: this scene has to follow window.ts`);
  return found[1];
};
/** The parts of the block that the scene draws. */
function windowParts(html) {
  const table = need(html, /<table class="w5-table">([\s\S]*?)<\/table>/);
  const cells = (row) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => cell[1]);
  const parts = {
    title: plain(need(html, /<h2>([\s\S]*?)<\/h2>/)),
    pick: plain(need(html, /<option[^>]*>([\s\S]*?)<\/option>/)),
    curve: need(
      html,
      /<svg viewBox="0 0 792 184"[^>]*><g transform="translate\(40,8\)">([\s\S]*?)<\/g><\/svg>/,
    ),
    heads: [...table.matchAll(/<th scope="col">([\s\S]*?)<\/th>/g)].map((head) => plain(head[1])),
    rows: [...table.matchAll(/<tbody><tr>([\s\S]*?)<\/tr><\/tbody>/g)].map((row) => cells(row[1])),
    estimate: plain(need(html, /<p class="note">(The percents of sessions[^<.]*\.)/)),
  };
  parts.steps = [
    ...parts.curve.matchAll(
      /<g class="w5-step"[^>]* data-tip="([^"]*)"><rect class="hit" x="([\d.]+)" y="0" width="([\d.]+)" height="([\d.]+)"\/><circle class="w5-dot" cx="([\d.]+)" cy="([\d.]+)" r="(\d+)"\/><\/g>/g,
    ),
  ].map(([mark, , ...n]) => {
    const [x, w, h, cx, cy, radius] = n.map(Number);
    return { mark, x, w, h, cx, cy, radius };
  });
  if (parts.heads.length !== 6 || parts.steps.length === 0 || parts.rows.length === 0) {
    throw new Error("clips: the block has other columns or no steps: this scene has to follow window.ts");
  }
  return parts;
}
// ---- the stage: captions above, the scene below, "Scroll down" when a picture has ended ---------------------------
const CAP = 96;
const identity = (t) => t;
/** straight lines between [clip second, scene second] pairs */
const timeline = (pairs) => (t) => {
  let i = 1;
  while (i < pairs.length - 1 && t > pairs[i][0]) i++;
  const [a, b] = [pairs[i - 1], pairs[i]];
  return lerp(a[1], b[1], clamp((t - a[0]) / (b[0] - a[0])));
};
const appear = (f, a, b = 1e9, d = 0.2) => f.fade((t) => ease(t, a, a + d) * (1 - ease(t, b - d, b)));
const rise = (f, a, dy = 16, d = 0.3) => f.move((t) => [0, dy * (1 - ease(t, a, a + d))]);
/** `body` comes in at `a` from a little below */
const pop = (f, a, body, b) => `<g class="${appear(f, a, b)}"><g class="${rise(f, a)}">${body}</g></g>`;

/** the mark of an alarm: a red triangle with an exclamation mark */
const warning = (f) =>
  `<path d="M46 34L68 72H24Z" fill="${f.c.hot}" stroke="${f.c.hot}" stroke-width="5" stroke-linejoin="round"/>` +
  `<path d="M46 47V59" stroke="${f.c.ground}" stroke-width="5" stroke-linecap="round"/><circle cx="46" cy="68" r="3" fill="${f.c.ground}"/>`;
/** `list`: [from which second, the words, whether the warning mark stands before them] */
function captions(f, list, end = f.T) {
  const c = f.c,
    wide = (952 - (list.length - 1) * 8) / list.length;
  let s = "";
  list.forEach(([at, words, warns], i) => {
    const next = list[i + 1]?.[0] ?? end,
      X = 24 + i * (wide + 8);
    s +=
      f.box(r(X), 14, r(wide), 5, 2.5, c.line) +
      `<g ${f.clip(r(X), 14, r(wide), 5, 2.5)}><g class="${f.move((t) => [-wide * (1 - clamp((t - at) / (next - at))), 0])}">${f.box(r(X), 14, r(wide), 5, 0, c.accent)}</g></g>` +
      pop(
        f,
        at,
        (warns ? warning(f) : "") + f.text(warns ? 80 : 24, 70, words, "b s40 note"),
        list[i + 1] ? next + 0.05 : undefined,
      );
  });
  return s;
}
function cue(f, at, h) {
  const c = f.c,
    ink = f.theme === "dark" ? "#14181e" : "#fff";
  f.css.push(
    "@keyframes bob{0%,100%{transform:translateY(-2px)}50%{transform:translateY(4px)}}.bob{animation:bob .9s ease-in-out infinite}",
  );
  return pop(
    f,
    at,
    f.box(806, h - 52, 178, 40, 20, c.accent) +
      f.text(832, h - 26, "Scroll down", "b s18 note", `style="fill:${ink}"`) +
      `<g transform="translate(954,${h - 40})"><g class="bob"><path d="M0 0v13M-6 8l6 6 6-6" fill="none" stroke="${ink}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></g></g>`,
  );
}
/** h: height of the scene's room; draw(f) returns the scene */
function stage({ theme, T, still, h, once = false, head = [], cueAt, draw }) {
  const top = head.length ? CAP : 0,
    H = top + h + (cueAt === undefined ? 0 : 58),
    f = new Film(1000, H, T, still, theme);
  if (once) f.iter = "1 forwards";
  f.css.push(
    `.s17{font-size:17px}.s40{font-size:40px;letter-spacing:-1px}.s56{font-size:56px;letter-spacing:-2px}.s30{font-size:30px;letter-spacing:-.5px}.axis{font:11px J,ui-monospace,monospace;fill:${f.c.muted}}.grid{stroke:${f.c.line}}.w5-line,.w5-gap{fill:none;stroke:${f.c.accent};stroke-width:2.6}.w5-gap{stroke-dasharray:3 5}.w5-dot{fill:${f.c.accent}}.hit{opacity:0}`,
  );
  f.add(`<rect width="1000" height="${H}" rx="14" fill="${f.c.ground}"/>`);
  if (head.length) f.add(captions(f, head, cueAt));
  f.add(`<g transform="translate(0,${top})">${draw(f)}</g>`);
  if (cueAt !== undefined) f.add(cue(f, cueAt, H));
  return f;
}
/** draws a scene made for another size or clock */
function within(f, { w = f.w, h = f.h, warp = identity }, draw) {
  const old = [f.w, f.h, f.warp];
  Object.assign(f, { w, h, warp });
  const s = draw(f);
  [f.w, f.h, f.warp] = old;
  return s;
}

// ---- where the 5-hour limit went ------------------------------------------------------------------------------
function goneScene(f, p, q = (t) => t) {
  const c = f.c,
    L = 36,
    W = 928,
    k = W / 792,
    top = 62,
    px = (v) => L + (40 + v) * k,
    last = p.steps.at(-1),
    edge = (t) => lerp(px(0) - 4, px(last.cx) + 14, ease(q(t), 0.15, 1.7));
  // the percent the curve has reached where its drawn part ends
  const dots = [[px(0), 0], ...p.steps.map((step) => [px(step.cx), (100 * (step.h - step.cy)) / step.h])],
    reached = (x) => {
      const i = dots.findIndex(([at]) => at >= x);
      if (i < 0) return dots.at(-1)[1];
      if (i === 0) return 0;
      const [a, b] = [dots[i - 1], dots[i]];
      return lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0]));
    };
  let s = card(f, 16, 0, 968, 484, 50) + f.text(L, 31, p.title, "b s16") + f.text(964, 31, p.pick, "m s14 e");
  const place = (body) =>
      `<g transform="translate(${L},${top}) scale(${r(k, 4)}) translate(40,8)">${body}</g>`,
    // the steps carry attributes of the page's script, which an SVG of its own does not read: a step is its dot
    drawn = p.steps.reduce(
      (all, step) =>
        all.replace(step.mark, `<circle class="w5-dot" cx="${step.cx}" cy="${step.cy}" r="${step.radius}"/>`),
      p.curve,
    ),
    bare = drawn.replace(/<(path|polyline|circle)[^>]*class="w5-(line|gap|dot)"[^>]*?\/?>(<\/\1>)?/g, "");
  s += place(bare) + f.wipe(L, top - 6, W, 184 * k + 12, edge, place(drawn));
  // the share of the limit, then the share of the one session
  s += `<g class="${f.fade((t) => 1 - ease(q(t), 3.25, 3.45))}">${f.words(940, 122, (t) => Math.round(reached(edge(t))) + "%", "b j s56 e hot note", "", 56)}${f.text(940, 150, "of the 5-hour limit", "m s16 e note")}</g>`;
  const at = (x) => f.fade((t) => ease(q(t), x, x + 0.25));
  s += `<g class="${at(3.45)}">${f.text(940, 122, plain(p.rows[0][1]), "b j s56 e hot")}${f.text(940, 150, "went to one session", "m s16 e note")}</g>`;
  const Y0 = 300;
  [0, 1, 2, 4]
    .map((n) => p.heads[n])
    .forEach((n, i) => {
      s += f.text([L + 12, 660, 800, 940][i], Y0, n, i ? "m s13 e" : "m s13");
    });
  s += `<path d="M${L} ${Y0 + 12}H${L + W}" stroke="${c.line}"/>`;
  p.rows.slice(0, 3).forEach((row, i) => {
    const Y = Y0 + 18 + i * 44,
      runs = row[4].match(/<button[^>]*>([^<]*)<\/button>/)?.[1],
      from = 2.0 + i * 0.14,
      body =
        `<text x="${L + 12}" y="${Y + 28}" class="s18"><tspan class="b">${plain(need(row[0], /<b[^>]*>([\s\S]*?)<\/b>/))}</tspan> <tspan class="m s14" dx="8">${plain(need(row[0], /<span[^>]*>([\s\S]*?)<\/span>/))}</tspan></text>` +
        f.text(660, Y + 28, plain(row[1]), "b j s18 e") +
        f.text(800, Y + 28, plain(row[2]), "j s16 e") +
        (runs === undefined
          ? ""
          : `<path d="M${928 - runs.length * 10} ${Y + 16}l9 6-9 6Z" fill="${c.text}"/>` +
            f.text(940, Y + 28, runs, "j s16 e")) +
        `<path d="M${L} ${Y + 44}H${L + W}" stroke="${c.line}"/>`;
    const come = f.fade((t) => ease(q(t), from, from + 0.2)),
      slide = f.move((t) => [40 * (1 - ease(q(t), from, from + 0.3)), 0]),
      dim = i ? f.fade((t) => 1 - 0.65 * ease(q(t), 3.4, 3.7)) : "";
    if (i === 0)
      s += `<g class="${at(3.4)}">${f.box(L, Y + 2, W, 40, 9, c.hot, c.hot, 'fill-opacity=".14" stroke-width="2.4"')}</g>`;
    s += `<g class="${come}"><g class="${slide}"><g class="${dim}">${body}</g></g></g>`;
  });
  s += f.text(L, 470, p.estimate, "m s13");
  // used up: the card turns red, as the card of the week does when it may not last
  s += `<g class="${at(1.7)}">${f.box(16, 0, 968, 484, 14, "none", c.hot, 'stroke-width="2.4"')}</g>`;
  return s;
}

// ---- notices ---------------------------------------------------------------------------------------------------
const MARK =
  "M114 0H398A114 114 0 0 1 512 114V398A114 114 0 0 1 398 512H114A114 114 0 0 1 0 398V114A114 114 0 0 1 114 0Z" +
  "M416 96H264A160 160 0 0 0 264 416H336L352 352H264A88 96 0 0 1 264 160H400Z";
const POLES = "M356 96H416L400 160H340ZM276 352H352L336 416H260Z";
const NOTICES = [
  ["trail-map is done", "It took 12 min. In Cursor.", 0.15],
  ["invoice-api waits for you", "For your permission or an answer. In one of your Terminal windows.", 0.9],
  [
    "5-hour limit: +24% in 12 min",
    "33% used. At this pace it ends at 08:58, 4 h 2 min before the reset.",
    2.1,
  ],
  [
    "The weekly limit may not last",
    "78% used. At this pace it is used up before the reset, Wed 21:00.",
    2.85,
  ],
];
function noticeScene(f) {
  const c = f.c;
  let s = "";
  NOTICES.forEach(([title, body, at], i) => {
    const Y = 6 + i * 104,
      slide = f.move((t) => [260 * (1 - ease(t, at, at + 0.4)), 0]),
      mark = `<g transform="translate(166,${Y + 22}) scale(0.0938)"><path fill-rule="evenodd" d="${MARK}" fill="${c.text}"/><path d="${POLES}" fill="${c.accent}"/></g>`;
    s += `<g class="${appear(f, at)}"><g class="${slide}">${f.box(140, Y, 720, 92, 20, c.surface, c.control)}${mark}${f.text(234, Y + 39, title, "b s20")}${f.text(234, Y + 66, body, "m s16")}</g></g>`;
  });
  s += `<g class="${appear(f, 4.5, 6.2)}">${f.box(137, 3, 726, 98, 22, "none", c.accent, 'stroke-width="3"')}</g>`;
  s += `<g class="${appear(f, 3.9, 6.2)}">${f.pointer(f.move((t) => [lerp(900, 640, ease(t, 3.9, 4.45)), lerp(380, 56, ease(t, 3.9, 4.45))]))}</g>`;
  return s;
}

// ---- history ---------------------------------------------------------------------------------------------------
function historyScene(f) {
  const c = f.c,
    X = 236,
    N = 26,
    st = 28,
    now = (t) => 4 + 22 * ease(t, 0.3, 3.4);
  let s = card(f, 16, 0, 968, 236);
  const h = (i) => 18 + ((i * 37 + 11) % 34);
  [
    ["Claude Code chats", "30 days, by default", 92, false],
    ["Meter figures", "kept", 192, true],
  ].forEach(([name, sub, Y, keeps]) => {
    s += f.text(40, Y - 28, name, "b s18") + f.text(40, Y - 4, sub, keeps ? "s14 fine" : "m s14");
    for (let i = 0; i < N; i++) {
      const cls = f.fade((t) => (now(t) <= i ? 0.08 : keeps || now(t) - i <= 6 ? 1 : 0.08));
      s += `<g class="${cls}">${f.box(X + i * st, Y - h(i), st - 7, h(i), 3, keeps ? c.past : c.accent)}</g>`;
    }
    s += `<path d="M${X} ${Y + 1}H${X + N * st - 7}" stroke="${c.control}"/>`;
  });
  s += f.text(X, 222, "September", "m s13") + f.text(X + N * st - 7, 222, "December", "m s13 e");
  return s;
}

// ---- five words -------------------------------------------------------------------------------------------------
const GLYPH = {
  curve: "M2 40C14 38 18 30 24 20S34 4 44 4",
  gauge: "M4 40A20 20 0 1 1 44 40M24 32L34 16",
  bars: "M6 42V26M18 42V12M30 42V20M42 42V4",
  bell: "M10 34C14 28 12 14 24 8C36 14 34 28 38 34ZM20 40a4 4 0 0 0 8 0",
  lock: "M10 22h28v20H10ZM16 22v-7a8 8 0 0 1 16 0v7",
};
function tilesScene(f) {
  const c = f.c;
  return [
    ["curve", "Which", "session"],
    ["gauge", "Will it", "last?"],
    ["bars", "Every", "project"],
    ["bell", "Tells", "you"],
    ["lock", "Stays on", "your Mac"],
  ]
    .map(([g, a, b], i) => {
      const X = 16 + i * 196;
      return pop(
        f,
        0.15 + i * 0.3,
        f.box(X, 16, 184, 168, 16, c.surface, c.line) +
          `<path transform="translate(${X + 68},36)" d="${GLYPH[g]}" fill="none" stroke="${c.accent}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>` +
          f.text(X + 92, 128, a, "b s22 c") +
          f.text(X + 92, 158, b, "b s22 c"),
      );
    })
    .join("");
}

// ---- the pictures ------------------------------------------------------------------------------------------------
const block = windowParts(await windowMarkup());
const weekAt = (from, secs) => {
  const go = clockOf(secs);
  return (t) => (t < from ? 0 : Math.min(END, go(t - from)));
};
const weekIn = (f, H) => within(f, { w: 1000, h: 452 }, () => weekScene(f, H));
const sweep = timeline([
  [0, 0.6],
  [0.2, 1.5],
  [2.6, 6.2],
  [2.9, 6.7],
  [4.1, 8],
  [6, 9],
  [6.6, 12.6],
  [7.2, 14],
]);

const WINDOW = [
  [0, "Gone in 53 minutes.", true],
  [1.95, "Who ate it?", true],
  [3.4, "This session.", true],
];
const PICTURES = {
  window: (theme) =>
    stage({
      theme,
      T: 12,
      still: 5.5,
      h: 484,

      cueAt: 4.6,
      head: WINDOW,
      draw: (f) => goneScene(f, block),
    }),
  week: (theme) =>
    stage({
      theme,
      T: 9,
      still: 8,
      h: 452,
      head: [
        [0, "Will it last?"],
        [2.8, "Your pace."],
        [5.2, "Early warning."],
      ],
      draw: (f) => weekIn(f, weekAt(0.4, 5.4)),
    }),
  day: (theme) =>
    stage({
      theme,
      T: 7.2,
      still: 5,
      h: 764,
      head: [
        [0, "30 days."],
        [2.9, "Click any day."],
      ],
      draw: (f) => within(f, { w: 1000, h: 764, warp: sweep }, () => dayScene(f)),
    }),
  notices: (theme) =>
    stage({
      theme,
      T: 6.4,
      still: 5,
      h: 424,
      head: [
        [0, "Done? Waiting?"],
        [2.1, "Before the limit."],
        [4, "Click. You're back."],
      ],
      draw: noticeScene,
    }),
  history: (theme) =>
    stage({
      theme,
      T: 5.6,
      still: 4,
      h: 252,
      head: [
        [0, "Chats get deleted."],
        [2, "Figures stay."],
      ],
      draw: historyScene,
    }),
};
/** which session, will it last, where did it go, and five words */
const TRAILER = {
  trailer: (theme) =>
    stage({
      theme,
      T: 11.2,
      still: 10.8,
      h: 500,
      once: true,
      head: [
        [0, "Who ate it?", true],
        [3.3, "Will it last?"],
        [6.5, "Where did it go?"],
        [9.4, "All on your Mac."],
      ],
      draw: (f) => {
        const beat = (a, b, body) => `<g class="${appear(f, a, b, 0.25)}">${body}</g>`;
        const gone = goneScene(f, block, (t) => t * 1.5);
        const week = weekIn(f, weekAt(3.45, 2.4));
        const warp = timeline([
          [0, 0.6],
          [6.6, 1],
          [8.3, 6.2],
          [8.55, 6.7],
          [9.4, 8],
          [11.2, 8.5],
        ]);
        const day = within(f, { w: 1000, h: 764, warp }, () => dayScene(f));
        return (
          beat(-1, 3.35, gone) +
          beat(3.3, 6.55, `<g transform="translate(0,16)">${week}</g>`) +
          beat(6.5, 9.45, `<g transform="translate(173,0) scale(.654)">${day}</g>`) +
          `<g class="${appear(f, 9.4)}"><g transform="translate(0,130)">${tilesScene(f)}</g></g>`
        );
      },
    }),
};
const TITLES = {
  window: `${block.title}. It is used up, and ${plain(block.rows[0][1])} of it went to one session.`,
  week: "The limits card of Meter over one week, from the reset on Wednesday 21:00: work and breaks, and a forecast that turns with the pace and says at last that the weekly limit may run out on Tuesday 15 December",
  day: "A pointer moves along thirty days; a click on Sunday 13 December turns both cards above, projects and details, to that day",
  notices:
    "Four notifications of Meter: a session is done, a session waits, the 5-hour limit burns fast, the week may not last",
  history: "Claude Code deletes chats after 30 days by default; the figures of Meter stay",
  trailer: "Which session, will it last, where did it go: Meter in eleven seconds",
};

mkdirSync(out, { recursive: true });
/** the mark of `src/sinks/dashboard/web/logo.ts` in the colours of its tab icon, for a light page and a dark one */
if (!trailer)
  for (const [theme, square, poles] of [
    ["light", "#12110e", "#f0b34a"],
    ["dark", "#fafaf7", "#b87a10"],
  ]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="72" height="72" role="img"><title>Corlecti</title><path fill-rule="evenodd" d="${MARK}" fill="${square}"/><path d="${POLES}" fill="${poles}"/></svg>`;
    writeFileSync(join(out, `logo-${theme}.svg`), svg);
  }
for (const theme of ["dark", "light"])
  for (const [name, make] of Object.entries(trailer ? TRAILER : PICTURES)) {
    const svg = make(theme).svg(TITLES[name]);
    writeFileSync(join(out, `${name}-${theme}.svg`), svg);
    process.stdout.write(`${name}-${theme}.svg  ${Math.round(svg.length / 1024)} KB\n`);
  }
