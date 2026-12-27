import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { CLI, loadProgram, NODE } from "./plugin-program.js";
import { clickOf } from "./swiftbar-model.js";

// A project row of the menu carries a click, `param7="<name>"`, that SwiftBar reads itself before any shell sees it. SwiftBar
// walks the line as grapheme clusters, so a name whose first character is a combining or zero-width one fuses with the opening
// quote and the rest of the name is read as more parameters; a name whose last character is a "prepend" one fuses with the
// closing quote. The oracle here is a port of SwiftBar's own parser (swiftbar-model.ts, checked against SwiftBar 2.1.1's source
// run on every assigned code point). The rule under test: a click row is offered only for a name that cannot change the click.

const program = loadProgram();
const NOW = "2026-10-09T12:00:00Z";
const SCRIPT = '"$0" "$1" projects "$2" "$3" "$4" && "$0" "$1" status';

/** The project rows the plugin prints for `names` on target `public` (every name is off, so a click says `add`). */
function rowsFor(names: string[]): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-10-09T11:59:00.000Z",
    today: { cost_usd: 1 },
    last7: { cost_usd: 1 },
    last30: { cost_usd: 1 },
    lastIngestAt: "2026-10-09T11:00:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    targets: [
      {
        name: "public",
        mapUrl: null,
        lastPublishAt: null,
        lastRun: { at: "2026-10-09T11:00:00.000Z", outcome: "ok" },
        projects: names.map((name) => ({ name, cost30: 1, on: false })),
      },
    ],
    warnings: [],
  };
  const lines = program
    .run([
      JSON.stringify(status),
      NOW,
      "501",
      "com.corlecti.meter",
      "10800",
      "1",
      "1",
      "/opt/meter/sync.err.log",
    ])
    .split("\n");
  const start = lines.indexOf("--Projects on public");
  assert.ok(start >= 0, "the submenu is there");
  return lines.slice(start + 1, lines.indexOf("---", start));
}

/** Whether SwiftBar reads exactly the click the plugin meant: one `/bin/sh -c <fixed text>` with these five words and nothing else. */
function intact(row: string, name: string): boolean {
  const click = clickOf(row);
  return (
    click !== null &&
    click.bash === "/bin/sh" &&
    JSON.stringify(click.args) === JSON.stringify(["-c", SCRIPT, NODE, CLI, "public", "add", name]) &&
    [...click.params.keys()].sort().join() ===
      "bash,param1,param2,param3,param4,param5,param6,param7,refresh,terminal"
  );
}

/** The same question for the part of the line that holds the name, short enough to ask a million times. */
function intactShort(name: string): boolean {
  const click = clickOf(` | bash=/bin/sh param6=add param7="${name}" terminal=false refresh=true`);
  return (
    click !== null &&
    JSON.stringify(click.args) === JSON.stringify(["add", name]) &&
    [...click.params.keys()].sort().join() === "bash,param6,param7,refresh,terminal"
  );
}

const IFS = "$" + "{IFS}";

// names that once got through the click filter: the first character is a zero-width joiner, an acute accent, a combining grapheme
// joiner or a variation selector, and the rest reads as SwiftBar parameters
const injected = [
  `‍ bash=sh param1=-c param2=touch${IFS}PWNED-zwj;#`,
  `́ bash=sh param1=-c param2=touch${IFS}PWNED-acute;#`,
  `͏ param2=touch${IFS}PWNED-cgj;#`,
  `️ shell=sh param1=-c param2=touch${IFS}PWNED-vs16;#`,
];

test("names that hide SwiftBar parameters get no click row, whatever is in them", () => {
  const rows = rowsFor(injected);
  assert.equal(rows.length, injected.length);
  for (const [i, row] of rows.entries()) {
    assert.ok(clickOf(row) === null, `${JSON.stringify(injected[i])}: ${row}`);
  }
});

test("a name that starts with a zero-width, combining or format character gets no click row, with or without an =", () => {
  const names = ["‍ x", "‍x", "́a b", "͏ param2 x", "️x", "‌x", "​x", "⃝x", "ำx", "ﾞx", "\u{1f3fb}x"];
  for (const [i, row] of rowsFor(names).entries()) {
    assert.ok(clickOf(row) === null, `${JSON.stringify(names[i])}: ${row}`);
  }
});

test("a name with = anywhere gets no click row", () => {
  const names = ["a=b", "x=y", "param2=touch", "a b=c", "=a", "a="];
  for (const [i, row] of rowsFor(names).entries()) {
    assert.ok(clickOf(row) === null, `${JSON.stringify(names[i])}: ${row}`);
  }
});

test("names that start with _ or . and names in other scripts keep their click", () => {
  const names = [
    "_notes",
    ".runs",
    ".claude",
    "plain name",
    "my-app",
    "app2",
    "Привіт світ",
    "日本語のプロジェクト",
    "می‌خواهم",
    "ünïcode",
    "áb",
  ];
  for (const [i, row] of rowsFor(names).entries()) {
    assert.ok(intact(row, names[i] as string), `${JSON.stringify(names[i])}: ${row}`);
  }
});

test("a click row for any first character of the categories M, Cf, Z and C is offered only when SwiftBar reads it intact", () => {
  const first = /^[\p{M}\p{Cf}\p{Z}\p{C}]$/u;
  const names: string[] = [];
  for (let cp = 0x20; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const c = String.fromCodePoint(cp);
    if (!first.test(c)) continue;
    // every assigned one; of the unassigned and private-use ones (a million) every 211th goes through the whole menu
    if (/[\p{Cn}\p{Co}]/u.test(c) && cp % 211 !== 0) continue;
    names.push(`${c}x y`);
  }
  assert.ok(names.length > 4000, `${names.length} names`);
  const rows = rowsFor(names);
  assert.equal(rows.length, names.length);
  let offered = 0;
  for (const [i, row] of rows.entries()) {
    if (clickOf(row) === null) continue;
    offered++;
    assert.ok(
      intact(row, names[i] as string),
      `U+${(names[i] as string).codePointAt(0)?.toString(16)} is offered but SwiftBar reads it differently`,
    );
  }
  // not one of them is a letter or a digit, so none may be offered at all
  assert.equal(offered, 0, `${offered} of ${names.length} are offered a click`);
});

test("every first, last and middle character of a name: a click is offered only when SwiftBar reads the name intact", () => {
  // every assigned code point in each of the three places; the big blocks of ideographs and syllables (a hundred thousand
  // look-alikes of one kind) and private use (another hundred thousand) are sampled, every 31st
  const crowd =
    /[\p{Script=Han}\p{Script=Hangul}\p{Script=Tangut}\p{Script=Yi}\p{Script=Cuneiform}\p{Script=Egyptian_Hieroglyphs}\p{Script=Anatolian_Hieroglyphs}\p{Co}]/u;
  let checked = 0;
  let clickable = 0;
  for (let cp = 0x20; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const c = String.fromCodePoint(cp);
    if (/\p{Cn}/u.test(c) || (crowd.test(c) && cp % 31 !== 0)) continue;
    for (const name of [`${c}x y`, `x y${c}`, `x${c}y z`]) {
      checked++;
      if (!program.clickable(name)) continue;
      clickable++;
      assert.ok(
        intactShort(name),
        `U+${cp.toString(16)} in ${JSON.stringify(name)}: clickable, but SwiftBar reads the click differently`,
      );
    }
  }
  assert.ok(checked > 100000, `${checked} names were asked about`);
  assert.ok(clickable > 90000, `${clickable} of them are clickable and were read by the oracle`);
});

test("a name that SwiftBar's own segmentation would fuse with a quote gets no click, whatever the plugin's lists say", () => {
  // a platform whose grapheme rules fuse a quote with a following Z: the plugin asks the platform, it does not trust a list
  class Fusing {
    segment(text: string): { segment: string }[] {
      const real = Array.from(
        new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
        (part) => part.segment,
      );
      const joined: string[] = [];
      for (const part of real) {
        if (part === "Z" && joined.at(-1) === '"') joined[joined.length - 1] += part;
        else joined.push(part);
      }
      return joined.map((segment) => ({ segment }));
    }
  }
  const fusing = loadProgram({ Segmenter: Fusing });
  assert.equal(fusing.clickable("Zebra"), false);
  assert.equal(fusing.clickable("zebra"), true);
  assert.equal(fusing.clickable("endsZ"), true);
  assert.equal(program.clickable("Zebra"), true);
});

test("on a platform without grapheme segmentation no name gets a click", () => {
  const blind = loadProgram({ Segmenter: undefined });
  assert.equal(blind.clickable("plain"), false);
  assert.equal(blind.clickable("_notes"), false);
});

test("a name that is only a shell operator gets no click: SwiftBar leaves such a word unquoted", () => {
  const names = ["&&", "||", ";", "<", ">"];
  for (const [i, row] of rowsFor(names).entries()) {
    assert.ok(clickOf(row) === null, `${JSON.stringify(names[i])}: ${row}`);
  }
});

// The Display submenu and Open dashboard. Every click is `/bin/sh -c <fixed text>` and fixed enum words; SwiftBar's parser
// (swiftbar-model.ts) must read each row into exactly the argv below.

const TWO = '"$0" "$1" menubar "$2" "$3" && "$0" "$1" status';
const THREE = '"$0" "$1" menubar "$2" "$3" "$4" && "$0" "$1" status';

function menuLines(title: object = { metric: "cost", window: "today", second: null }): string[] {
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-10-09T11:59:00.000Z",
    today: { cost_usd: 1 },
    last7: { cost_usd: 1 },
    last30: { cost_usd: 1 },
    lastIngestAt: "2026-10-09T11:00:00.000Z",
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    warnings: [],
    display: {
      title,
      windows: ["today", "last7", "last30"],
      show: ["prompts", "requests", "tokens"],
      tokens: "output",
    },
  };
  return program
    .run([
      JSON.stringify(status),
      NOW,
      "501",
      "com.corlecti.meter",
      "10800",
      "1",
      "1",
      "/opt/meter/sync.err.log",
    ])
    .split("\n");
}

test("every Menu bar and Display row parses into exactly its argv", () => {
  const lines = menuLines();
  const rowsBetween = (from: string, to: string): string[] =>
    lines
      .slice(
        lines.indexOf(from) + 1,
        lines.findIndex((line) => line.startsWith(to)),
      )
      .filter((line) => line.includes("bash="));
  const argvOf = (row: string): string[] => {
    const click = clickOf(row);
    assert.ok(click !== null, row);
    assert.equal(click.bash, "/bin/sh");
    return click.args;
  };
  const head = (script: string): string[] => ["-c", script, NODE, CLI];
  assert.deepEqual(rowsBetween("Menu bar ›", "Display ›").map(argvOf), [
    [...head(THREE), "title", "cost", "today"],
    [...head(THREE), "title", "cost", "last7"],
    [...head(THREE), "title", "cost", "last30"],
    [...head(TWO), "title", "cost"],
    [...head(TWO), "title", "prompts"],
    [...head(TWO), "title", "requests"],
    [...head(TWO), "title", "tokens"],
    [...head(TWO), "title", "sessions"],
    [...head(TWO), "second", "none"],
    [...head(TWO), "second", "prompts"],
    [...head(TWO), "second", "requests"],
    [...head(TWO), "second", "tokens"],
    [...head(TWO), "second", "sessions"],
  ]);
  assert.deepEqual(rowsBetween("Display ›", "Settings ›").map(argvOf), [
    [...head(THREE), "show", "prompts", "off"],
    [...head(THREE), "show", "requests", "off"],
    [...head(THREE), "show", "tokens", "off"],
    [...head(THREE), "show", "sessions", "on"],
    [...head(THREE), "show", "trend", "on"],
    [...head(THREE), "show", "spark", "on"],
    [...head(THREE), "show", "topProjects", "on"],
    [...head(THREE), "show", "topModels", "on"],
    [...head(THREE), "window", "today", "off"],
    [...head(THREE), "window", "last7", "off"],
    [...head(THREE), "window", "last30", "off"],
    [...head(TWO), "tokens", "output"],
    [...head(TWO), "tokens", "split"],
    [...head(TWO), "tokens", "inOut"],
    [...head(TWO), "tokens", "total"],
  ]);
});

test("Open dashboard is one command: the ready page at once, then the new logs behind it", () => {
  const row = menuLines().find((line) => line.startsWith("Open dashboard"));
  assert.ok(row !== undefined);
  const click = clickOf(row);
  assert.ok(click !== null);
  assert.equal(click.bash, "/bin/sh");
  assert.deepEqual(click.args, ["-c", '"$0" "$1" dashboard --open --refresh', NODE, CLI]);
  assert.equal(click.params.get("terminal"), "false");
  assert.equal(click.params.get("refresh"), "true");
});

test("Title > <the second figure> clears the second figure first, so the CLI does not refuse", () => {
  const lines = menuLines({ metric: "prompts", window: "today", second: "cost" });
  const at = lines.indexOf("Menu bar ›");
  const row = lines.slice(at).find((line) => line.startsWith("--Cost"));
  assert.ok(row !== undefined);
  const click = clickOf(row);
  assert.ok(click !== null);
  assert.deepEqual(click.args, [
    "-c",
    '"$0" "$1" menubar second none && "$0" "$1" menubar title "$2" && "$0" "$1" status',
    NODE,
    CLI,
    "cost",
  ]);
});

test("that click, run for real, leaves metric cost and no second figure", () => {
  const lines = menuLines({ metric: "prompts", window: "today", second: "cost" });
  const row = lines.slice(lines.indexOf("Menu bar ›")).find((line) => line.startsWith("--Cost"));
  const click = clickOf(row as string);
  assert.ok(click !== null);
  const home = mkdtempSync(join(tmpdir(), "meter-click-"));
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(
    join(home, ".config", "corlecti-meter", "config.json"),
    JSON.stringify({
      timezone: "UTC",
      menuBar: { title: { metric: "prompts", window: "today", second: "cost" } },
    }),
  );
  const [script, , , ...rest] = click.args.slice(1);
  const ran = spawnSync(
    "/bin/sh",
    ["-c", script as string, process.execPath, resolve("dist/cli.js"), ...rest],
    {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        HOME: home,
        METER_LOCK_DIR: home,
        METER_STATUS: join(home, "status.json"),
        METER_DB: join(home, "m.db"),
      },
    },
  );
  assert.equal(ran.status, 0, ran.stderr);
  const status = JSON.parse(readFileSync(join(home, "status.json"), "utf8")) as {
    display: { title: unknown };
  };
  assert.deepEqual(status.display.title, { metric: "cost", window: "today", second: null });
});
