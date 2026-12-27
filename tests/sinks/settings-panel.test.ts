import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commands } from "../../src/cli/index.js";
import { loadConfig } from "../../src/config/index.js";
import type { DashboardData } from "../../src/contract/dashboard.js";
import { buildLocalData } from "../../src/sinks/dashboard/local.js";
import { model, type PageInput } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { PANELS } from "../../src/sinks/dashboard/web/panels.js";
import { openReader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { ingestFixtures, tempEnv } from "../cli/rollup-helpers.js";
import { common, runWith } from "./cli-helpers.js";
import { day, period } from "./fixtures.js";

// The local page's read-only Settings panel, from the local-only `settings` field; the board, the artifact and the file
// sink never carry it.

const NOW = "2026-10-09T12:00:00Z";

function input(over: Partial<PageInput> = {}): PageInput {
  const one = (p: ReturnType<typeof period>) => ({ period: p, prompts: new Map(), modelPrompts: new Map() });
  return {
    days: [one(period({ kind: "day", period: "2026-10-09", days: [day("2026-10-09")] }))],
    last7: one(period({ kind: "last7", period: "2026-10-03" })),
    last30: one(period({ kind: "last30", period: "2026-09-10" })),
    months: [period({ kind: "month", period: "2026-10" })],
    lastIngestAt: "2026-10-09T11:00:00.000Z",
    tz: "UTC",
    host: "testhost",
    has: {
      usage: true,
      activity: true,
      prompts: true,
      hours: true,
      limits: false,
      limitsNow: false,
      limitCurve: false,
    },
    asOf: { source: "ingest", at: "2026-10-09T11:00:00.000Z" },
    skipped: {},
    refused: {},
    ...over,
  };
}

const SETTINGS = [
  {
    key: "publish.default.enabled",
    label: "Publish to this board",
    group: "Publishing · default",
    value: "true",
    change: "meter config set publish.default.enabled false",
    help: "Sends this Mac's usage to this board on every sync.",
  },
  {
    key: "limits.plan",
    label: "Plan",
    group: "Plan limits",
    value: '"<b>Max</b> & co"',
    change: "meter config set limits.plan <value>",
    help: "Your plan's name; not set means it is taken from Claude Code.",
  },
];

const BOARDS = [
  {
    name: "work",
    kind: "corlecti-map" as const,
    enabled: true,
    projects: "all" as const,
    host: "mac",
    items: [
      {
        key: null,
        label: "Cost and tokens by day",
        what: "Core of <the> board.",
        on: null,
        sent: true,
        why: null,
      },
      {
        key: "publish.work.tables.limits",
        label: "Plan limits by week",
        what: "The highest share.",
        on: true,
        sent: true,
        why: null,
      },
    ],
  },
  {
    name: "public",
    kind: "corlecti-map" as const,
    enabled: true,
    projects: ["alpha", "beta"],
    host: "public",
    items: [
      {
        key: "publish.public.tables.hours",
        label: "Hours as a table for agents",
        what: "The same hours.",
        on: true,
        sent: false,
        why: "Only a board with all projects gets it.",
      },
    ],
  },
  {
    name: "folder",
    kind: "file" as const,
    enabled: false,
    projects: "all" as const,
    host: "mac",
    items: [],
  },
];

/** The sections of a page by panel id (nested sections counted). */
function sections(page: string): Map<string, string> {
  const found = new Map<string, string>();
  const open = /<section data-panel="([^"]+)"[^>]*>/g;
  for (let m = open.exec(page); m !== null; m = open.exec(page)) {
    let depth = 1;
    const tag = /<section\b|<\/section>/g;
    tag.lastIndex = open.lastIndex;
    for (let t = tag.exec(page); t !== null; t = tag.exec(page)) {
      depth += t[0] === "</section>" ? -1 : 1;
      if (depth === 0) {
        found.set(m[1] as string, page.slice(open.lastIndex, t.index));
        break;
      }
    }
  }
  return found;
}

test("settings: the Settings panel is the last one, a view behind its button, and needs no table", () => {
  const last = PANELS[PANELS.length - 1];
  assert.equal(last?.id, "settings");
  assert.equal(last?.title, "Settings");
  assert.equal(last?.switchable, false);
  assert.equal(last?.place, "view");
  assert.deepEqual(last?.needs, []);
});

test("settings: the panel shows each key, value and change line, escaped", () => {
  const html = sections(renderPage(input({ settings: SETTINGS }))).get("settings") ?? "";
  assert.ok(html.includes("publish.default.enabled"), html);
  assert.ok(html.includes("meter config set publish.default.enabled false"));
  assert.ok(html.includes(">&lt;b&gt;Max&lt;/b&gt; &amp; co<"), html);
  assert.ok(html.includes("meter config set limits.plan &lt;value&gt;"));
  assert.ok(!html.includes("<b>Max"));
});

test("settings: without settings the panel is gone and every other section is byte for byte the same", () => {
  const full = sections(renderPage(input({ settings: SETTINGS })));
  const bare = sections(renderPage(input()));
  assert.equal(bare.has("settings"), false);
  assert.equal(full.has("settings"), true);
  for (const [id, html] of bare) {
    if (id === "header") continue;
    assert.equal(html, full.get(id), id);
  }
  assert.equal(bare.size, full.size - 1);
});

test("settings: the local data carries the settings, the board's rows carry none", async () => {
  const env = tempEnv({ planPriceUsd: 100 });
  await ingestFixtures(env);
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const data = buildLocalData(reader, config, NOW, env.dir);
    assert.deepEqual(
      data.settings?.find((s) => s.key === "planPriceUsd"),
      {
        key: "planPriceUsd",
        label: "Plan price, $/month",
        group: "General",
        value: "100",
        change: "meter config set planPriceUsd <value>",
        help: "With it the menu shows how many times the API-equivalent cost exceeds what you pay.",
      },
    );
    const collected = collectTables(
      reader,
      config,
      {
        projects: "all",
        tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
        byHour: true,
      },
      { now: NOW, home: env.dir },
    );
    assert.equal("settings" in collected, false);
    assert.ok(!JSON.stringify(collected).includes("config set"));
  } finally {
    reader.close();
  }
});

test("settings: the local data without a store still carries the settings", () => {
  const env = tempEnv();
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const data = buildLocalData(null, config, NOW, env.dir);
  assert.ok((data.settings?.length ?? 0) > 0);
});

test("settings: the model passes settings through, and the decoded (artifact) data has none", () => {
  const data: DashboardData = {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-09",
    asOf: { source: "board", at: "2026-10-09T11:00:00.000Z" },
    usage: [],
    skipped: {},
    refused: {},
  };
  assert.equal("settings" in model(data), false);
  assert.deepEqual(
    model({ ...data, asOf: { source: "ingest", at: null }, settings: SETTINGS }).settings,
    SETTINGS,
  );
});

test("settings: the file sink writes no setting", async () => {
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: [{ name: "file", kind: "file", dir: "~/export" }],
  });
  await ingestFixtures(env);
  const result = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const dir = join(env.dir, "export");
  const files = readdirSync(dir);
  assert.ok(files.length > 0);
  for (const name of files) {
    const text = readFileSync(join(dir, name), "utf8");
    assert.ok(!text.includes("config set") && !text.includes('"settings"'), name);
  }
});

/** The inner HTML of the getting-started note of a page. */
const startNote = (page: string): string =>
  /<section data-panel="limits-start"[^>]*>([\s\S]*?)<\/section>/.exec(page)?.[1] ?? "";

test("settings: with limits.enabled false the getting-started note says limits are off and names the switch", () => {
  const note = startNote(
    renderPage(
      input({
        settings: [
          {
            key: "limits.enabled",
            label: "Read plan limits",
            group: "Plan limits",
            value: "false",
            change: "meter config set limits.enabled true",
            help: "A plain sentence.",
          },
        ],
      }),
    ),
  );
  assert.match(note, /Plan limits are off\./);
  assert.match(note, /<code>meter config set limits\.enabled true<\/code>/);
  assert.doesNotMatch(note, /No plan-limit readings yet/);
  assert.doesNotMatch(note, /if your config turned them off/);
});

test("settings: with limits.enabled true the getting-started note does not name the switch", () => {
  const note = startNote(
    renderPage(
      input({
        settings: [
          {
            key: "limits.enabled",
            label: "Read plan limits",
            group: "Plan limits",
            value: "true",
            change: "meter config set limits.enabled false",
            help: "A plain sentence.",
          },
        ],
      }),
    ),
  );
  assert.match(note, /No plan-limit readings yet\./);
  assert.doesNotMatch(note, /limits\.enabled/);
  assert.match(note, /<code>meter statusline install<\/code>/);
});

test("settings: without settings the getting-started note keeps its conditional wording", () => {
  const note = startNote(renderPage(input()));
  assert.match(note, /No plan-limit readings yet\./);
  assert.match(note, /if your config turned them off, turn them on first:/);
  assert.match(note, /<code>meter config set limits\.enabled true<\/code>/);
});

/** The rows of the Settings panel: [group, label, key, value, change], read from the markup. */
function settingRows(html: string): string[][] {
  const rows: string[][] = [];
  let group = "";
  for (const row of html.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
    const head = /<tr class="st-group"><th[^>]*>([^<]*)<\/th><\/tr>/.exec(row);
    if (head) {
      group = head[1] as string;
      continue;
    }
    const cells =
      /<th scope="row"><span class="st-label">([^<]*)<\/span><span class="st-key mono">([^<]*)<\/span><\/th><td class="st-value">([^<]*)<\/td><td class="st-change mono">(?:<span class="copy-line"><code class="mono">)?([^<]*)/.exec(
        row,
      );
    if (cells) rows.push([group, ...cells.slice(1)] as string[]);
  }
  return rows;
}

test("settings: the panel groups rows under their headings, a label over the key, booleans as On / Off", () => {
  const html =
    sections(
      renderPage(
        input({
          settings: [
            ...SETTINGS,
            {
              key: "publish.default.byHour",
              label: "Hours of the day",
              group: "Publishing · default",
              value: "false",
              change: "meter config set publish.default.byHour true",
              help: "A plain sentence.",
            },
            {
              key: "publish.default.boardId",
              label: "Board",
              group: "Publishing · default",
              value: "null",
              change: "meter map init --board-name <name> --write",
              help: "A plain sentence.",
            },
            {
              key: "timezone",
              label: "Time zone",
              group: "General",
              value: '"Europe/Warsaw"',
              change: "meter config set timezone <value>",
              help: "A plain sentence.",
            },
          ],
        }),
      ),
    ).get("settings") ?? "";
  assert.deepEqual(settingRows(html), [
    [
      "Publishing · default",
      "Publish to this board",
      "publish.default.enabled",
      "On",
      "meter config set publish.default.enabled false",
    ],
    [
      "Publishing · default",
      "Hours of the day",
      "publish.default.byHour",
      "Off",
      "meter config set publish.default.byHour true",
    ],
    [
      "Publishing · default",
      "Board",
      "publish.default.boardId",
      "not set",
      "meter map init --board-name &lt;name&gt; --write",
    ],
    [
      "Plan limits",
      "Plan",
      "limits.plan",
      "&lt;b&gt;Max&lt;/b&gt; &amp; co",
      "meter config set limits.plan &lt;value&gt;",
    ],
    ["General", "Time zone", "timezone", "Europe/Warsaw", "meter config set timezone &lt;value&gt;"],
  ]);
  assert.match(html, /This page only shows the settings/);
});

test("settings: the settings list names a label and a group for every key", async () => {
  const env = tempEnv({
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "out", kind: "file", dir: "~/x" },
    ],
  });
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const data = buildLocalData(null, config, NOW, env.dir);
  const by = new Map((data.settings ?? []).map((s) => [s.key, s]));
  const pick = (key: string): [string, string] | undefined => {
    const s = by.get(key) as { label?: string; group?: string } | undefined;
    return s === undefined ? undefined : [s.label ?? "", s.group ?? ""];
  };
  assert.deepEqual(pick("publish.work.enabled"), ["Publish to this board", "Publishing · work"]);
  assert.deepEqual(pick("publish.out.enabled"), ["Write to this folder", "Publishing · out"]);
  assert.deepEqual(pick("publish.work.tables.hours"), ["Requests by hour", "Publishing · work"]);
  assert.deepEqual(pick("publish.work.tables.limitCurve"), [
    "Plan limit by hour of week",
    "Publishing · work",
  ]);
  assert.deepEqual(pick("limits.enabled"), ["Read plan limits", "Plan limits"]);
  assert.deepEqual(pick("limits.publish"), ["Send plan limits to boards", "Plan limits"]);
  assert.deepEqual(pick("limits.plan"), ["Plan name", "Plan limits"]);
  assert.deepEqual(pick("planPriceUsd"), ["Plan price, $/month", "General"]);
  assert.deepEqual(pick("timezone"), ["Time zone", "General"]);
  assert.deepEqual(pick("hostLabel"), ["Computer name on boards", "General"]);
  for (const s of data.settings ?? []) {
    const named = s as { label?: string; group?: string };
    assert.ok((named.label ?? "") !== "" && (named.group ?? "") !== "", s.key);
  }
});

test("settings: a card per board names its kind, projects, host and state", () => {
  const html = sections(renderPage(input({ settings: SETTINGS, boards: BOARDS }))).get("settings") ?? "";
  assert.ok(
    html.includes(
      "This page only shows the settings. Change one in the menu bar under Settings, or run its command in a terminal.",
    ),
    html,
  );
  assert.ok(html.includes("What each board receives"));
  assert.ok(html.includes("Corlecti Map board"));
  assert.ok(html.includes("All projects"));
  assert.ok(html.includes("2 chosen projects: alpha, beta"));
  assert.ok(html.includes("Computer name on its rows: &quot;public&quot;"), html);
  assert.ok(html.includes("Folder"));
  assert.ok(html.includes("Publishing"));
  assert.ok(html.includes("Off"));
});

test("settings: a sent item carries a Sent mark and a not sent item a Not sent mark with its why", () => {
  const html = sections(renderPage(input({ settings: SETTINGS, boards: BOARDS }))).get("settings") ?? "";
  assert.ok(html.includes('aria-label="Sent"'), html);
  assert.ok(html.includes('aria-label="Not sent"'), html);
  assert.ok(html.includes("Only a board with all projects gets it."));
  assert.ok(html.includes("Hours as a table for agents"));
});

test("settings: the text of a board is escaped", () => {
  const html = sections(renderPage(input({ settings: SETTINGS, boards: BOARDS }))).get("settings") ?? "";
  assert.ok(html.includes("Core of &lt;the&gt; board."), html);
  assert.ok(!html.includes("<the>"));
});

test("settings: the old table sits in a closed details with the terminal line", () => {
  const html = sections(renderPage(input({ settings: SETTINGS, boards: BOARDS }))).get("settings") ?? "";
  const details = /<details[^>]*>([\s\S]*?)<\/details>/.exec(html);
  assert.ok(details, html);
  assert.ok(!/<details[^>]*open/.test(html));
  assert.ok(details[1]?.includes("For the terminal and agents"));
  assert.ok(details[1]?.includes("meter config set publish.default.enabled false"));
  assert.ok(details[1]?.includes("meter config boards --json"));
});

test("settings: the Mac section lists the plan limits and general settings with their help", () => {
  const settings = [
    ...SETTINGS,
    {
      key: "timezone",
      label: "Time zone",
      group: "General",
      value: '"UTC"',
      change: "meter config set timezone <value>",
      help: "Decides where each day starts and ends.",
    },
  ];
  const html = sections(renderPage(input({ settings, boards: BOARDS }))).get("settings") ?? "";
  assert.ok(html.includes("On this Mac"));
  assert.ok(html.includes("Decides where each day starts and ends."));
});

test("settings: the panel has no form, input or script, and each button only copies the command beside it", () => {
  const html = sections(renderPage(input({ settings: SETTINGS, boards: BOARDS }))).get("settings") ?? "";
  for (const tag of ["<form", "<input", "<script"]) assert.ok(!html.includes(tag), tag);
  const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
  assert.ok(buttons.length > 0);
  for (const button of buttons) assert.match(button, / data-copy="meter [^"]*"[^>]*>Copy command</);
});

test("settings: a rhythm is said in words, not in seconds", () => {
  const settings = [
    {
      key: "service.intervalSeconds",
      label: "Read new logs",
      group: "General",
      value: "900",
      change: "meter config set service.intervalSeconds <value>",
      help: "A plain sentence.",
    },
  ];
  const html = sections(renderPage(input({ settings }))).get("settings") ?? "";
  assert.ok(html.includes('<span class="mac-value">every 15 minutes</span>'), html);
});

test("settings: the local data carries one board view per target, and the model passes them on", async () => {
  const env = tempEnv({
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", projects: ["a"], hostLabel: "public" },
    ],
  });
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const data = buildLocalData(null, config, NOW, env.dir);
  assert.deepEqual(
    data.boards?.map((b) => [b.name, b.host]),
    [
      ["work", config.hostLabel],
      ["public", "public"],
    ],
  );
  assert.equal(model(data).boards?.length, 2);
  const decoded: DashboardData = { ...data, boards: undefined, settings: undefined };
  assert.equal("boards" in model(decoded), false);
});

test("settings: with no board configured the panel says so instead of a card that publishes", () => {
  const boards = [{ ...(BOARDS[0] as (typeof BOARDS)[number]), name: "default", board: false as const }];
  const html = sections(renderPage(input({ settings: SETTINGS, boards }))).get("settings") ?? "";
  assert.ok(
    html.includes("No board is configured: nothing is published and the figures stay on this Mac."),
    html,
  );
  assert.ok(!html.includes('class="bd-card"'));
  assert.ok(!html.includes("Publishing</span>"));
});

test("settings: with no board configured no row speaks of one", () => {
  const boards = [{ ...(BOARDS[0] as (typeof BOARDS)[number]), name: "default", board: false as const }];
  const rows = [
    "publish.default.enabled",
    "limits.publish",
    "service.publishSeconds",
    "hostLabel",
    "timezone",
  ];
  const settings = rows.map((key) => ({
    key,
    label: key,
    group: "General",
    value: "true",
    change: `meter config set ${key} false`,
    help: "A plain sentence.",
  }));
  const html = sections(renderPage(input({ settings, boards }))).get("settings") ?? "";
  assert.deepEqual(
    settingRows(html).map((row) => row[2]),
    ["timezone"],
  );
  assert.ok(!html.includes("What each board receives"), html);
});
