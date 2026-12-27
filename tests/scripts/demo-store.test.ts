import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

// `node scripts/demo-store.mjs <dir>` writes a synthetic store and config (after `npm run build`) for screenshots and
// browser checks, so nobody needs the owner's store. Every child gets a temp HOME; the script refuses the real store folder.

const script = join(process.cwd(), "scripts/demo-store.mjs");
const cli = join(process.cwd(), "dist/cli.js");

function node(args: string[], home: string, extra: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, METER_LOCK_DIR: home, ...extra },
  });
}

test("week panel: demo store: the dashboard of a fresh demo store shows 7 weeks, both plans and the sentence of the week", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  const made = node([script, dir], home);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /dist\/cli\.js dashboard --db /);
  const out = join(dir, "d.html");
  const page = node(
    [cli, "dashboard", "--db", join(dir, "meter.db"), "--config", join(dir, "config.json"), "--out", out],
    home,
    { METER_NOW: "2026-12-09T12:00:00Z" },
  );
  assert.equal(page.status, 0, page.stderr);
  // the page without its script: the inlined renderer holds the markup's templates too
  const html = readFileSync(out, "utf8").replace(/<script>[\s\S]*<\/script>/, "");
  assert.equal(html.match(/<div class="week(?: hot)?" data-week="/g)?.length, 7);
  assert.match(html, /Max 5x · from Claude Code/);
  assert.match(html, /Plan: Max 20x \(set by you\)/);
  assert.match(
    html,
    /<div class="verdict"[^>]*(?<! hidden)><h2>The weekly limit: <em>it will be close<\/em>/,
  );
});

test("demo store: today has prompts and sessions, and every request is priced on a current model", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  assert.equal(node([script, dir], home).status, 0);
  const asked = node(
    [
      cli,
      "query",
      "--json",
      "--period",
      "last30",
      "--db",
      join(dir, "meter.db"),
      "--config",
      join(dir, "config.json"),
    ],
    home,
    { METER_NOW: "2026-12-09T12:00:00Z" },
  );
  assert.equal(asked.status, 0, asked.stderr);
  const period = JSON.parse(asked.stdout);
  assert.ok(period.totals.prompts > 0, "prompts");
  assert.ok(period.totals.sessions > 0, "sessions");
  assert.equal(period.totals.unpriced_tokens, 0);
  assert.deepEqual([...new Set(period.rows.map((row: { model: string }) => row.model))].sort(), [
    "claude-haiku-5-5",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
  ]);
});

test("week panel: demo store: a second run over the same folder refuses", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  assert.equal(node([script, dir], home).status, 0);
  const again = node([script, dir], home);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already holds a store/);
});

test("week panel: demo store: the real store folder under HOME is refused and nothing is written", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const real = join(home, "Library", "Application Support", "corlecti-meter");
  const refused = node([script, real], home);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /the real store folder/);
  assert.equal(existsSync(join(real, "meter.db")), false);
});

test("week panel: demo store: a folder inside the real store folder, in any letter case, is refused", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const inside = join(home, "Library", "Application Support", "corlecti-meter", "demo", "deeper");
  const inner = node([script, inside], home);
  assert.equal(inner.status, 2);
  assert.match(inner.stderr, /the real store folder/);
  assert.equal(existsSync(join(inside, "meter.db")), false);
  const cased = join(home, "library", "APPLICATION SUPPORT", "Corlecti-Meter", "x");
  const other = node([script, cased], home);
  assert.equal(other.status, 2);
  assert.match(other.stderr, /the real store folder/);
});

test("demo store --rich: a year of eight projects, 12 weeks of readings, and a week that is behind its pace", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  const made = node([script, "--rich", dir], home);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /METER_NOW=2026-12-10T15:20:00\.000Z node dist\/cli\.js dashboard --db /);
  const db = new DatabaseSync(join(dir, "meter.db"), { readOnly: true });
  const one = (sql: string) => db.prepare(sql).get() as Record<string, unknown>;
  assert.deepEqual(
    {
      ...one(
        "SELECT count(DISTINCT project_root) AS projects, substr(min(ts_utc), 1, 7) AS first FROM requests",
      ),
    },
    { projects: 8, first: "2025-12" },
  );
  assert.equal(
    one("SELECT count(DISTINCT resets_at) AS weeks FROM limit_snapshots WHERE window = 'seven_day'").weeks,
    12,
  );
  // three quarters of the week are gone at the store's moment
  const used = one(
    "SELECT max(utilization) AS used FROM limit_snapshots WHERE window = 'seven_day' AND resets_at = '2026-12-12T09:00:00.000Z'",
  ).used as number;
  assert.ok(used > 35 && used < 65, String(used));
  db.close();
});

test("demo store --rich: one window of 9 December is used up, most of it by one session with its runs", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  assert.equal(node([script, "--rich", dir], home).status, 0);
  const files = ["--db", join(dir, "meter.db"), "--config", join(dir, "config.json")];
  const asked = node([cli, "window", "--at", "2026-12-09 12:30", "--json", ...files], home, {
    METER_NOW: "2026-12-10T15:20:00Z",
  });
  assert.equal(asked.status, 0, asked.stderr);
  const { window, totals, families } = JSON.parse(asked.stdout);
  assert.equal(window.starts_at, "2026-12-09T12:10:00.000Z");
  assert.equal(window.resets_at, "2026-12-09T17:10:00.000Z");
  assert.match(window.full_at, /^2026-12-09T13:0\d:/);
  assert.equal(window.used_points, 100);
  assert.equal(window.unseen_points, 0);
  assert.equal(totals.cost_without_points_usd, 0);
  assert.ok(totals.cost_usd <= 50, String(totals.cost_usd));
  assert.deepEqual(families.map((family: { project: string }) => family.project).sort(), [
    "invoice-api",
    "photo-sorter",
    "recipe-box",
    "trail-map",
  ]);
  const [first] = families;
  assert.equal(first.project, "trail-map");
  assert.ok(first.sessions.length >= 41 && first.sessions.length <= 61, String(first.sessions.length));
  assert.ok(first.share_pct >= 70 && first.share_pct <= 85, String(first.share_pct));
  assert.ok(families.some((family: { subagent_cost_usd: number }) => family.subagent_cost_usd > 0));
  const db = new DatabaseSync(join(dir, "meter.db"), { readOnly: true });
  const ids = db
    .prepare("SELECT session_id FROM requests UNION SELECT session_id FROM sessions")
    .all()
    .map((row) => String(row.session_id));
  db.close();
  assert.deepEqual(
    ids.filter((id) => !/^[0-9a-f]{8}-/.test(id)),
    [],
  );
});

const BROKEN = /\bNaN\b|\bundefined\b|\bInvalid Date\b|default_claude_max_5x/;

/** Makes a poor store and returns how to run a read command of the CLI on it. */
function poorStore(...variant: string[]) {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  const made = node([script, ...variant, dir], home);
  assert.equal(made.status, 0, made.stderr);
  const files = ["--db", join(dir, "meter.db"), "--config", join(dir, "config.json")];
  const env = { METER_NOW: "2026-12-09T12:00:00Z", METER_STATUS: join(home, "status.json") };
  const read = (command: string, ...more: string[]) =>
    node([cli, ...command.split(" "), ...more, ...files], home, env);
  return { dir, read };
}

test("demo store --poor: six days, the raw tier and no name, a 5-hour window without a reset, a fork, a model without a price", () => {
  const { dir } = poorStore("--poor");
  const db = new DatabaseSync(join(dir, "meter.db"), { readOnly: true });
  const all = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((row) => Object.values(row));
  assert.deepEqual(all("SELECT count(DISTINCT substr(ts_utc, 1, 10)) FROM requests"), [[6]]);
  assert.deepEqual(all("SELECT DISTINCT project_root FROM requests ORDER BY 1"), [
    ["/work/Anna's wedding photo site, guest list and seating plan"],
    ["/work/demo-app"],
  ]);
  assert.deepEqual(all("SELECT DISTINCT plan, plan_name FROM limit_snapshots"), [
    ["default_claude_max_5x", null],
  ]);
  assert.deepEqual(all("SELECT window FROM limit_snapshots WHERE resets_at IS NULL"), [["five_hour"]]);
  assert.deepEqual(all("SELECT type, session_id FROM events ORDER BY type"), [
    ["forked_from", "poor-fork"],
    ["shared_requests", "poor-fork"],
  ]);
  assert.deepEqual(all("SELECT count(*) FROM requests WHERE model = 'claude-nova-9'"), [[1]]);
  db.close();
  assert.doesNotMatch(readFileSync(join(dir, "config.json"), "utf8"), /publish|boardId/);
});

test("demo store --poor: every read command succeeds and prints no broken value and no raw tier", () => {
  const { read } = poorStore("--poor");
  // the text a person reads: nothing in it may be `null`
  for (const command of [
    "query --period last7",
    "report",
    "projects",
    "limits --dry-run",
    "config boards",
    "doctor --dry-run",
  ]) {
    const ran = read(command);
    assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
    assert.doesNotMatch(ran.stdout + ran.stderr, BROKEN, command);
    assert.doesNotMatch(ran.stdout + ran.stderr, /\bnull\b/, command);
  }
  // `null` is a value of JSON and of an unset setting
  for (const command of ["status --dry-run", "query --period last30 --json", "config get"]) {
    const ran = read(command);
    assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
    assert.doesNotMatch(ran.stdout + ran.stderr, BROKEN, command);
  }
});

test("demo store --poor: the page holds the total of the query and no broken value", () => {
  const { dir, read } = poorStore("--poor");
  const out = join(dir, "d.html");
  const made = read("dashboard", "--out", out);
  assert.equal(made.status, 0, made.stderr);
  // the text of the page: no script, no style, no tags
  const text = readFileSync(out, "utf8")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]*>/g, " ");
  const total: number = JSON.parse(read("query --period last30 --json").stdout).totals.cost_usd;
  assert.ok(total > 0, String(total));
  assert.ok(text.includes(`Total $${total.toFixed(2)} ·`), `no total of ${total} on the page`);
  assert.doesNotMatch(text, BROKEN);
  assert.doesNotMatch(text, /\bnull\b/);
});

test("demo store --poor --unpriced: what needs a price refuses and names `meter ingest`, the rest reads", () => {
  const { dir, read } = poorStore("--poor", "--unpriced");
  for (const command of [
    "status --dry-run",
    "query --period last7",
    "query --period last30 --json",
    "report",
    "projects",
    `dashboard --out ${join(dir, "d.html")}`,
  ]) {
    const ran = read(command);
    assert.equal(ran.status, 1, `${command}: ${ran.stdout}`);
    assert.match(ran.stderr, /run `meter ingest` to stamp the store/, command);
    assert.doesNotMatch(ran.stdout + ran.stderr, BROKEN, command);
  }
  for (const command of ["limits --dry-run", "config get", "config boards", "doctor --dry-run"]) {
    const ran = read(command);
    assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
    assert.doesNotMatch(ran.stdout + ran.stderr, BROKEN, command);
  }
});

test("demo store: --unpriced without --poor, and --poor with --rich, are refused", () => {
  const home = mkdtempSync(join(tmpdir(), "meter-demo-home-"));
  const dir = mkdtempSync(join(tmpdir(), "meter-demo-"));
  const alone = node([script, "--unpriced", dir], home);
  assert.equal(alone.status, 2);
  assert.match(alone.stderr, /--unpriced goes with --poor/);
  const both = node([script, "--poor", "--rich", dir], home);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /not both/);
  assert.equal(existsSync(join(dir, "meter.db")), false);
});
