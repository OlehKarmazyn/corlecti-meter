import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { SessionCache, SessionObject } from "../../src/contract/session.js";
import type { WindowObject } from "../../src/contract/window.js";
import { STYLE } from "../../src/sinks/dashboard/web/style.js";

// The page an agent makes with the skill `ask`: `fill.mjs` puts one window or one session into `page.html`. The page may leave the
// Mac, so what the file holds is tested by its bytes, and what it shows by running its script against a small stand-in document.

const FILL = "skills/ask/fill.mjs";
const PAGE = readFileSync("skills/ask/page.html", "utf8");

function fill(input: string, ...flags: string[]) {
  const file = join(mkdtempSync(join(tmpdir(), "meter-ask-")), "page.html");
  const { status, stdout, stderr } = spawnSync(process.execPath, [FILL, file, ...flags], {
    input,
    encoding: "utf8",
  });
  return { status, stdout, stderr, file, html: existsSync(file) ? readFileSync(file, "utf8") : null };
}

function inFile(text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "meter-ask-")), "object.json");
  writeFileSync(file, text);
  return file;
}

function made(object: unknown, ...flags: string[]): { html: string; stdout: string } {
  const { status, stderr, stdout, html } = fill(JSON.stringify(object), ...flags);
  assert.equal(status, 0, stderr);
  assert.ok(html !== null);
  return { html, stdout };
}

/** Runs the script of a page and gives the markup it writes. */
function drawn(html: string): string {
  const data = html.match(/<script type="application\/json" id="meter-data">([^<]*)<\/script>/)?.[1];
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(data !== undefined && script !== undefined, "the page has its two scripts");
  const elements: Record<string, { textContent: string; innerHTML: string }> = {
    "meter-data": { textContent: data, innerHTML: "" },
    page: { textContent: "", innerHTML: "" },
  };
  const document = { title: "", getElementById: (id: string) => elements[id] ?? null };
  runInNewContext(script, { document });
  return elements.page?.innerHTML ?? "";
}

/** What a reader of the markup sees. */
const textOf = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const ID = "aaaaaaaa-1111-4111-8111-111111111111";
const RUN = "bbbbbbbb-2222-4222-8222-222222222222";
const OTHER = "cccccccc-3333-4333-8333-333333333333";
const at = (time: string): string => `2026-12-01T${time}:00.000Z`;

const USE = {
  requests: 40,
  cache_write_5m: 0,
  cache_write_1h: 0,
  unpriced_tokens: 0,
  first_at: at("10:05"),
  last_at: at("11:00"),
};
const WINDOW: WindowObject = {
  schema: "corlecti-meter/window@1",
  generated_at: at("16:00"),
  timezone: "Europe/Warsaw",
  window: {
    starts_at: at("10:00"),
    resets_at: at("15:00"),
    running: false,
    used_points: 104,
    given_back_points: 4,
    unseen_points: 7,
    logs_read_at: at("15:30"),
    not_read_points: 3,
    not_read_from: at("10:50"),
    read_at: at("11:00"),
    full_at: at("10:50"),
  },
  totals: {
    cost_usd: 41.31,
    cost_without_points_usd: 2.22,
    requests: 77,
    sessions: 3,
    unpriced_tokens: 0,
  },
  steps: [
    { from: at("10:00"), to: at("10:10"), points: 11, cost_usd: 5.55, top_session_id: ID },
    { from: at("10:10"), to: at("10:50"), points: 90, cost_usd: 35.76, top_session_id: OTHER },
    { from: at("10:50"), to: at("11:00"), points: 3, cost_usd: null, top_session_id: null },
  ],
  families: [
    {
      ...USE,
      session_id: ID,
      project: "acme-billing",
      host: "studio-mac",
      started_at: at("09:15"),
      started_by: { session_id: OTHER, via: "launch" },
      title: "Fire the intern",
      points: 81.5,
      share_pct: 90.1,
      cost_usd: 33.21,
      subagent_cost_usd: 12.34,
      sessions: [
        {
          ...USE,
          session_id: ID,
          project: "acme-billing",
          host: "studio-mac",
          started_at: at("09:15"),
          started_by: null,
          points: 50,
          share_pct: 50,
          cost_usd: 20,
          subagent_cost_usd: 12.34,
        },
        {
          ...USE,
          session_id: RUN,
          project: "hidden-run-project",
          host: null,
          started_at: at("10:15"),
          started_by: { session_id: ID, via: "subprocess" },
          points: 31.5,
          share_pct: 40.1,
          cost_usd: 13.21,
          subagent_cost_usd: 0,
        },
      ],
    },
    {
      ...USE,
      session_id: OTHER,
      project: "wedding-plans",
      host: null,
      started_at: null,
      started_by: null,
      points: 12.5,
      share_pct: 9.9,
      cost_usd: 8.1,
      subagent_cost_usd: 0,
      sessions: [],
    },
  ],
};

const NO_CACHE: SessionCache = {
  write_5m: 0,
  write_1h: 0,
  rewrites: 0,
  rewritten_5m: 0,
  rewritten_1h: 0,
  rewritten_usd: 0,
  rewarm_extra_usd: 0,
};
const SESSION: SessionObject = {
  schema: "corlecti-meter/session@1",
  generated_at: at("16:00"),
  timezone: "Europe/Warsaw",
  logs_read_at: at("15:30"),
  session: {
    session_id: ID,
    project: "acme-billing",
    host: null,
    started_at: at("10:00"),
    started_by: { session_id: OTHER, via: "launch" },
    title: "Fire the intern",
    first_at: at("10:01"),
    last_at: at("11:05"),
  },
  transcripts: { read: 2, missing: 0 },
  use: {
    cost_usd: 61.17,
    points: 28.3,
    requests: 88,
    sessions: 2,
    sub_agents: 1,
    unpriced_tokens: 0,
    compactions: 1,
  },
  windows: [
    { starts_at: at("10:00"), resets_at: at("15:00"), points: 28.3, share_pct: 100, cost_usd: 61.17 },
  ],
  cost_outside_windows_usd: 0,
  parts: {
    main: {
      cost_usd: 30.11,
      points: 14,
      requests: 50,
      cache: {
        write_5m: 0,
        write_1h: 1_234_000,
        rewrites: 2,
        rewritten_5m: 0,
        rewritten_1h: 456_000,
        rewritten_usd: 3.65,
        rewarm_extra_usd: 3.56,
      },
    },
    subagents: {
      cost_usd: 21.05,
      points: 9.7,
      requests: 30,
      cache: { ...NO_CACHE, write_5m: 777_000 },
    },
    runs: { cost_usd: 10.01, points: 4.6, requests: 8, cache: NO_CACHE },
  },
  models: [
    { model: "claude-opus-5-5", cost_usd: 51.16, requests: 80 },
    { model: "acme-secret-model", cost_usd: 10.01, requests: 8 },
  ],
  step_minutes: 30,
  steps: [
    { from: at("10:00"), cost_usd: 11.12, points: 5, main_usd: 11.12, subagents_usd: 0, runs_usd: 0 },
    {
      from: at("10:30"),
      cost_usd: 44.94,
      points: 21,
      main_usd: 13.88,
      subagents_usd: 21.05,
      runs_usd: 10.01,
    },
    { from: at("11:00"), cost_usd: 5.11, points: 2.3, main_usd: 5.11, subagents_usd: 0, runs_usd: 0 },
  ],
  heaviest: {
    from: at("10:30"),
    to: at("11:00"),
    cost_usd: 44.94,
    points: 21,
    main_usd: 13.88,
    subagents_usd: 21.05,
    runs_usd: 10.01,
    requests: 61,
    agents_at_once: 3,
    model: "claude-opus-5-5",
    cache: NO_CACHE,
  },
  time: {
    span_ms: 3_840_000,
    main_ms: 1_500_000,
    subagents_ms: 960_000,
    runs_ms: 0,
    asked_ms: 420_000,
    asleep_ms: 600_000,
    between_ms: 360_000,
    only_calls_ms: 60_000,
    asked_untold: { calls: 1, ms: 5000 },
  },
  turns: {
    count: 3,
    worked_ms: 1_500_000,
    without_figure: 0,
    without_figure_ms: 0,
    answers: 1,
    answered_ms: 420_000,
  },
  calls: {
    count: 123,
    failed: 13,
    refused: 0,
    stopped: 0,
    no_result: 0,
    repeated: 9,
    repeated_after_failure: 6,
    over_minute: 2,
    by_tool: [],
  },
  waits: [
    {
      session_id: ID,
      agent_id: null,
      tool: "Bash",
      started_at: at("10:20"),
      ms: 780_000,
      queued_ms: 0,
      asked: null,
      outcome: "failed",
      over_own_limit: true,
    },
    {
      session_id: ID,
      agent_id: "deadbeef99",
      tool: "mcp__acme_crm__find_customer",
      started_at: at("10:40"),
      ms: 125_000,
      queued_ms: 0,
      asked: null,
      outcome: "ok",
      over_own_limit: false,
    },
  ],
  sleeps: [{ from: at("10:45"), to: at("10:55"), ms: 600_000, on: ["command", "wakeup"] }],
  background_without_end: 0,
  errors: {
    count: 4,
    limit_hits: 1,
    by: [
      { error: "server_error", status: 529, count: 3 },
      { error: "acme_proxy_says_no", status: null, count: 1 },
    ],
    retry_ms: 95_000,
    only_errors: { turns: 1, ms: 30_000 },
  },
  agents: [
    {
      agent_id: "deadbeef99",
      session_id: ID,
      type: "acme-payroll-checker",
      started_at: at("10:30"),
      last_at: at("10:50"),
      active_ms: 960_000,
      model: "claude-opus-5-5",
      calls: 17,
      failed: 2,
      cost_usd: 21.05,
      points: 9.7,
      requests: 30,
      cache: NO_CACHE,
    },
  ],
  runs: [
    {
      session_id: RUN,
      project: "hidden-run-project",
      host: null,
      started_at: at("10:30"),
      started_by: { session_id: ID, via: "subprocess" },
      title: "Second secret title",
      first_at: at("10:31"),
      last_at: at("10:41"),
      active_ms: 600_000,
      cost_usd: 10.01,
      points: 4.6,
      requests: 8,
      sub_agents: 0,
    },
  ],
};

/** The same session when Claude Code has deleted its transcript. */
const GONE: SessionObject = {
  ...SESSION,
  transcripts: { read: 0, missing: 2 },
  heaviest: SESSION.heaviest && { ...SESSION.heaviest, agents_at_once: null },
  time: null,
  calls: null,
  waits: null,
  sleeps: null,
  background_without_end: null,
  errors: { count: 0, limit_hits: 0, by: [], retry_ms: null, only_errors: { turns: 0, ms: 0 } },
  agents: SESSION.agents.map((agent) => ({ ...agent, active_ms: null, calls: null, failed: null })),
  runs: SESSION.runs.map((run) => ({ ...run, active_ms: null })),
};

test("ask page: a window shows its sentence, each step, who took it and what no session has", () => {
  const text = textOf(drawn(made(WINDOW).html));
  for (const said of [
    // Warsaw is an hour ahead of UTC
    "2026-12-01 11:00 to 16:00",
    "100% used by 11:50",
    "$41.31",
    "77 requests",
    "3 sessions",
    "11:00–11:10",
    "+11%",
    "$5.55",
    "11:10–11:50",
    "+90%",
    "$35.76",
    "11:50–12:00",
    "not read yet",
    "≈81.5%",
    "$33.21",
    "$12.34",
    "≈12.5%",
    "$8.10",
    "Used while Meter saw no work 7%",
    "Used since the logs were last read 3%",
    "4 points were given back",
    "$2.22",
    "aaaaaaaa",
  ]) {
    assert.ok(text.includes(said), `${said}\n${text}`);
  }
});

test("ask page: the 8 heaviest families have a row, the others one line", () => {
  const [family] = WINDOW.families;
  assert.ok(family);
  const families = Array.from({ length: 11 }, (_, i) => ({
    ...family,
    session_id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`,
    points: 3.1,
    cost_usd: 1.07,
  }));
  const text = textOf(drawn(made({ ...WINDOW, families }).html));
  assert.ok(text.includes("00000007"));
  assert.ok(!text.includes("00000008"));
  assert.ok(text.includes("and 3 more ≈9.3% $3.21"), text);
});

test("ask page: a session shows its times, its steps, who took it, its cache and what to look at", () => {
  const text = textOf(drawn(made(SESSION).html));
  for (const said of [
    "2026-12-01 11:01 to 12:05",
    "$61.17",
    "≈28.3%",
    "88 requests",
    "1 h 4 min",
    "25 min",
    "16 min",
    "7 min",
    "10 min",
    "6 min",
    "11:00",
    "$11.12",
    "11:30",
    "$44.94",
    "$13.88",
    "$21.05",
    "$10.01",
    "12:00",
    "$5.11",
    "at most 3 at work at once",
    "$30.11",
    "1.2M",
    "2x, 456k",
    "$3.65",
    "$3.56",
    "777k",
    "$51.16",
    "123 calls",
    "13 failed",
    "9 repeated",
    "6 after a failure",
    "4 API errors",
    "server_error 529",
    "1 min 35 s",
    "13 min",
    "Bash",
    "2 min 5 s",
    "the Mac may have been asleep",
    "deadbeef",
    "17",
  ]) {
    assert.ok(text.includes(said), `${said}\n${text}`);
  }
  // a count of nothing is left out
  assert.doesNotMatch(text, /\b0 (refused|stopped)|only runs at work/);
  assert.doesNotMatch(text, /not known/);
});

test("ask page: without its transcript a session says that this is not known, and shows no 0 for it", () => {
  const text = textOf(drawn(made(GONE).html));
  assert.match(text, /not known: the transcript is gone/);
  assert.doesNotMatch(text, /(?<![\d.:-])0(?![\d.:])/);
  assert.ok(text.includes("$61.17"));
  const away = { ...GONE, session: { ...GONE.session, host: "studio-mac" } };
  assert.match(textOf(drawn(made(away).html)), /not known: the transcript is on another computer/);
  // only a run lacks its transcript: the calls of the others are known, the time is not
  const partly = { ...SESSION, transcripts: { read: 1, missing: 1 }, time: null, sleeps: null };
  const some = textOf(drawn(made(partly).html));
  assert.match(some, /not known: the transcript of 1 of 2 sessions is gone/);
  assert.ok(some.includes("13 failed"));
});

test("ask page: a cost that nobody knows reads n/a, never $0.00", () => {
  const unpriced: WindowObject = {
    ...WINDOW,
    totals: { ...WINDOW.totals, cost_usd: null, unpriced_tokens: 98_765 },
    families: WINDOW.families.map((family) => ({
      ...family,
      points: null,
      cost_usd: null,
      subagent_cost_usd: null,
    })),
  };
  const text = textOf(drawn(made(unpriced).html));
  assert.ok(text.includes("98765 tokens are of a model without a price"));
  assert.match(text, /n\/a/);
  assert.doesNotMatch(text, /\$0\.00/);
});

const HOSTILE = "</script><img onerror=1>$&";

test("ask page: a project with markup for a name comes out as text", () => {
  const session = { ...SESSION, session: { ...SESSION.session, project: HOSTILE } };
  const window = {
    ...WINDOW,
    families: WINDOW.families.map((family) => ({ ...family, project: HOSTILE })),
  };
  for (const object of [session, window]) {
    const { html } = made(object, "--keep-names");
    assert.equal(html.split("</script>").length, PAGE.split("</script>").length);
    const markup = drawn(html);
    assert.ok(!markup.includes("<img"));
    assert.ok(textOf(markup).includes(HOSTILE));
  }
});

/** Everything in the two fixtures that a person or a company chose. */
const NAMES = [
  "acme",
  "wedding",
  "hidden-run",
  "studio-mac",
  "intern",
  "Second secret",
  "crm",
  "payroll",
  "find_customer",
];
const PLANTED = { surprise: "PLANTED", cwd: "/work/PLANTED", email: "PLANTED" };
/** The object with a field that no version of the program has, at every level. */
const planted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(planted);
  if (typeof value !== "object" || value === null) return value;
  return {
    ...Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, planted(inner)])),
    ...PLANTED,
  };
};

test("ask page: as it comes no name of a person's work is in the file, nor a field it does not know, nor the time zone", () => {
  for (const object of [WINDOW, SESSION, GONE]) {
    const { html, stdout } = made(planted(object));
    for (const name of [...NAMES, "PLANTED", "Warsaw", "Europe"]) {
      assert.ok(!html.includes(name), `${name} is in the file`);
      // the person is told what a label stands for, and nothing else is named
      assert.ok(
        !stdout.replace(/^ {2}[A-Z].* stands for .*$/gm, "").includes(name),
        `${name} is in the output`,
      );
    }
    // ids are cut, so the whole id is nowhere
    for (const id of [ID, RUN, OTHER, "deadbeef99"]) assert.ok(!html.includes(id), id);
  }
});

test("ask page: a sub-agent that somebody named has a label in the place of its name", () => {
  const [agent] = SESSION.agents;
  assert.ok(agent);
  const { html, stdout } = made({ ...SESSION, agents: [{ ...agent, agent_id: "acmebilling-7f3a" }] });
  assert.doesNotMatch(html, /acmebill/);
  assert.match(textOf(drawn(html)), /Sub-agent 1/);
  assert.match(stdout, /Sub-agent 1 stands for "acmebilling-7f3a"/);
});

test("ask page: one name has one label everywhere, and what is no name stays", () => {
  const [run] = SESSION.runs;
  assert.ok(run);
  const twice = { ...SESSION, runs: [run, { ...run, project: "acme-billing", cost_usd: 1 }] };
  const text = textOf(drawn(made(twice).html));
  assert.equal(text.match(/Project 1\b/g)?.length, 2);
  for (const said of [
    "Project 2",
    "Agent type 1",
    "Connector tool 1",
    "another model",
    "another error",
    "Bash",
    "claude-opus-5-5",
  ]) {
    assert.ok(text.includes(said), said);
  }
  assert.ok(textOf(drawn(made(WINDOW).html)).includes("Computer 1"));
});

/** The names of the lines `kind: "name", "name"`. */
const printed = (stdout: string): string[] =>
  [...stdout.matchAll(/^ {2}[a-z -]+: (.*)$/gm)].flatMap(([, list]) => JSON.parse(`[${list}]`) as string[]);

test("ask page: what is printed is every name that is in the file, with names and without", () => {
  const bare = made(SESSION);
  assert.match(bare.stdout, /^ {2}Project 1 stands for "[^"]+"$/m);
  assert.deepEqual(printed(bare.stdout).sort(), ["Bash", "claude-opus-5-5", "server_error"]);
  const kept = made(SESSION, "--keep-names");
  assert.deepEqual(printed(kept.stdout).sort(), [
    "Bash",
    "Fire the intern",
    "Second secret title",
    "acme-billing",
    "acme-payroll-checker",
    "acme-secret-model",
    "acme_proxy_says_no",
    "claude-opus-5-5",
    "hidden-run-project",
    "mcp__acme_crm__find_customer",
    "server_error",
  ]);
  for (const name of printed(kept.stdout)) assert.ok(kept.html.includes(name), name);
  // a field nobody knows and the time zone stay out with either choice
  assert.doesNotMatch(made(planted(SESSION), "--keep-names").html, /PLANTED|Warsaw/);
  const window = made(WINDOW, "--keep-names");
  assert.deepEqual(printed(window.stdout).sort(), [
    "Fire the intern",
    "acme-billing",
    "studio-mac",
    "wedding-plans",
  ]);
  // the project of a run is not drawn, so it is not in the file
  assert.ok(!window.html.includes("hidden-run-project"));
});

test("ask page: anything but one window or one session makes no file", () => {
  for (const [input, says] of [
    ["", /nothing came in/],
    ["not json", /not JSON/],
    ['{"schema":"corlecti-meter/windows@1","windows":[]}', /corlecti-meter\/windows@1/],
    ['{"schema":"corlecti-meter/session@2"}', /corlecti-meter\/session@2/],
    ["null", /no schema/],
    ['{"schema":"corlecti-meter/window@1"}', /not complete/],
  ] as const) {
    const { status, stdout, stderr, html } = fill(input);
    assert.deepEqual([status, stdout, html], [2, "", null], input);
    assert.match(stderr, says);
    assert.equal(stderr.trimEnd().split("\n").length, 1);
  }
});

test("ask page: the command before it may take its time", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "meter-ask-")), "page.html");
  // through a shell pipe, as the skill says it: the filler starts at once, the object comes later and in parts
  const child = spawn("/bin/sh", [
    "-c",
    '(sleep 0.3; head -c 100 "$1"; sleep 0.2; tail -c +101 "$1") | "$2" "$3" "$4"',
    "sh",
    inFile(JSON.stringify(WINDOW)),
    process.execPath,
    FILL,
    file,
  ]);
  const status = await new Promise((done) => child.on("close", done));
  assert.equal(status, 0);
  assert.match(readFileSync(file, "utf8"), /window@1/);
});

test("ask page: another file is never overwritten, and neither is the template; an earlier page is", () => {
  const { file } = fill(JSON.stringify(WINDOW));
  const run = (path: string) =>
    spawnSync(process.execPath, [FILL, path], { input: JSON.stringify(SESSION), encoding: "utf8" });
  assert.equal(run(file).status, 0);
  assert.match(readFileSync(file, "utf8"), /session@1/);
  writeFileSync(file, "my notes");
  assert.equal(run(file).status, 2);
  assert.equal(readFileSync(file, "utf8"), "my notes");
  assert.equal(run("skills/ask/page.html").status, 2);
  assert.equal(readFileSync("skills/ask/page.html", "utf8"), PAGE);
  const flag = spawnSync(process.execPath, [FILL, file, "--titles"], { input: "{}", encoding: "utf8" });
  assert.equal(flag.status, 2);
});

test("ask page: the template is empty and says so, and an object it does not know is not drawn", () => {
  assert.match(textOf(drawn(PAGE)), /Nothing is filled in/);
  const strange = PAGE.replace('id="meter-data">', () => 'id="meter-data">{"schema":"other@7"}');
  assert.match(textOf(drawn(strange)), /cannot draw other@7/);
});

test("ask page: the file loads nothing and names no address", () => {
  for (const text of [PAGE, made(SESSION).html]) {
    assert.doesNotMatch(text, /http|url\(|@import|fetch|XMLHttpRequest|WebSocket|import\(| src=|<link/i);
    assert.equal(text.match(/<script/g)?.length, 2);
  }
});

test("ask page: its colours are the ones of Meter's page, in the dark and in the light", () => {
  const [dark, light] = [...STYLE.matchAll(/:root \{([^}]*)\}/g)].map(
    (block) => new Map([...(block[1] ?? "").matchAll(/(--[a-z-]+):([^;]+);/g)].map((m) => [m[1], m[2]])),
  );
  assert.ok(dark && light);
  const tokens = [...PAGE.matchAll(/(--[a-z-]+):light-dark\((#[0-9a-f]+),(#[0-9a-f]+)\);/g)];
  assert.ok(tokens.length >= 8);
  for (const [, name, inLight, inDark] of tokens) {
    assert.equal(inLight, light.get(name), `${name} in the light`);
    assert.equal(inDark, dark.get(name), `${name} in the dark`);
  }
  for (const name of ["--ui", "--mono"]) assert.ok(PAGE.includes(`${name}:${dark.get(name)};`), name);
  // no colour outside the tokens
  const rest = PAGE.replace(/--[a-z-]+:light-dark\([^)]*\);/g, "");
  assert.doesNotMatch(rest, /#[0-9a-f]{3,8}[;\s)"]|rgb\(/i);
});
