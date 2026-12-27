import assert from "node:assert/strict";
import { test } from "node:test";
import { STYLE } from "../../src/sinks/dashboard/web/style.js";

// WCAG 2 contrast of the page's colours, computed from the tokens of its own style sheet in both themes: text at 4.5, the
// edges of controls and the marks of the charts at 3.

type Rgba = [number, number, number, number];

/** The tokens of a `:root { … }` block; `rgb(r g b/p%)` and hex values only. */
function tokens(block: string): Map<string, Rgba> {
  const found = new Map<string, Rgba>();
  for (const m of block.matchAll(/--([a-z-]+):(#[0-9a-f]{3,6}|rgb\((\d+) (\d+) (\d+)\/(\d+)%\))/g)) {
    const hex = m[2] as string;
    if (hex.startsWith("#")) {
      const full =
        hex.length === 4
          ? [...hex.slice(1)].map((c) => c + c)
          : [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)];
      const [r = 0, g = 0, b = 0] = full.map((h) => Number.parseInt(h, 16));
      found.set(m[1] as string, [r, g, b, 1]);
    } else found.set(m[1] as string, [Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]) / 100]);
  }
  return found;
}

const roots = [...STYLE.matchAll(/:root ?\{([^}]*)\}/g)].map((m) => tokens(m[1] as string));
const dark = roots[0] as Map<string, Rgba>;
// the light block changes some tokens and inherits the rest, as the cascade does
const light = new Map([...dark, ...(roots[1] as Map<string, Rgba>)]);

function over(top: Rgba, under: Rgba): Rgba {
  const mix = (i: 0 | 1 | 2): number => top[i] * top[3] + under[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

function luminance([r, g, b]: Rgba): number {
  const part = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const THEMES = [
  ["dark", dark],
  ["light", light],
] as const;

test("contrast: the style sheet has a dark block and a light one, chosen by the system's setting", () => {
  assert.equal(roots.length, 2);
  assert.match(STYLE, /@media \(prefers-color-scheme: light\) \{\s*:root/);
  assert.deepEqual(dark.get("ground"), [13, 16, 20, 1]);
  assert.deepEqual(light.get("ground"), [236, 238, 241, 1]);
});

test("contrast: black on white is 21 and grey on white is under 4.5 (the arithmetic is right)", () => {
  assert.equal(Math.round(contrast([0, 0, 0, 1], [255, 255, 255, 1])), 21);
  assert.ok(contrast([136, 136, 136, 1], [255, 255, 255, 1]) < 4.5);
});

for (const [name, theme] of THEMES) {
  const of = (token: string): Rgba => {
    const value = theme.get(token);
    assert.ok(value, `the ${name} theme has no --${token}`);
    return value;
  };
  const grounds = (): [string, Rgba][] => [
    ["ground", of("ground")],
    ["surface", of("surface")],
    ["raised", of("raised")],
    ["surface under accent-wash", over(of("accent-wash"), of("surface"))],
    ["surface under hot-wash", over(of("hot-wash"), of("surface"))],
  ];

  test(`contrast: every text colour reads at 4.5 on every ground of the ${name} theme`, () => {
    for (const text of ["text", "muted", "accent-text", "past", "hot"]) {
      for (const [ground, colour] of grounds()) {
        const ratio = contrast(of(text), colour);
        assert.ok(ratio >= 4.5, `--${text} on ${ground}: ${ratio.toFixed(2)}`);
      }
    }
    const pressed = contrast(of("accent-ink"), of("accent"));
    assert.ok(pressed >= 4.5, `--accent-ink on --accent: ${pressed.toFixed(2)}`);
  });

  test(`contrast: control edges and chart marks stand out at 3 on every ground of the ${name} theme`, () => {
    for (const mark of ["control", "accent-mark", "past", "hot"]) {
      for (const [ground, colour] of grounds()) {
        const ratio = contrast(of(mark), colour);
        assert.ok(ratio >= 3, `--${mark} on ${ground}: ${ratio.toFixed(2)}`);
      }
    }
  });
}

test("contrast: a pale bar of the day chart has an edge in the full colour, for the wash alone is under 3", () => {
  assert.match(STYLE, /svg \.bar \{ fill: var\(--past-wash\); stroke: var\(--past\);/);
});
