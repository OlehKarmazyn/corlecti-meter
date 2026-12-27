import { createHash } from "node:crypto";
import type { Config } from "../../config/index.js";
import { boardViews, settingsOf } from "../../config/settings.js";
import type {
  DashboardData,
  DashboardLimitWeek,
  DashboardProject,
  DashboardSetting,
  DashboardWindow,
  DashboardWindowFamily,
  DashboardWindowRest,
  DashboardWindowUse,
  Row,
  Slot,
} from "../../contract/dashboard.js";
import { isPlainSessionId } from "../../contract/session-id.js";
import type { WindowFamily, WindowObject, WindowSession } from "../../contract/window.js";
import { limitWeekUsage } from "../../rollup/limit-week.js";
import { readLimitIdle } from "../../rollup/limits.js";
import { planShownName } from "../../rollup/plan-name.js";
import { rangeFolders, readSnapshot, type Snapshot } from "../../rollup/read.js";
import { explainWindows, fiveHourWindows } from "../../rollup/window.js";
import { localDay } from "../../rules/day.js";
import { readLastIngestAt } from "../../store/rollup.js";
import type { Reader } from "../../store/sources.js";
import { collectTables } from "../../tables/table-collect.js";
import { promptsRows, type TableRows, usageRows } from "../../tables/tables.js";
import { bundleSource } from "./bundle.js";
import { FONT_FACES } from "./fonts.js";
import { faviconHref, markInline } from "./web/logo.js";
import { model, type PageInput } from "./web/model.js";
import { PACKED_ID, packData } from "./web/pack.js";
import { renderPage } from "./web/page.js";
import { STYLE } from "./web/style.js";

// The local shell's input: the Map table rows the publisher itself would send to an all-projects target with every table
// on, straight from `collectTables` (SSOT: one path from the store to the rows). Node-side; the browser never imports it.

/**
 * `reader` null: no store, so nothing was read: no row, `asOf.at` null, and the page shows every cost as n/a. Otherwise the
 * slots `collectTables` built (the limits ones with `limits.enabled` and a reading, whatever `limits.publish` says: this page
 * never leaves the Mac), the refused-row counts per slot, and
 * the last ingest run as `asOf.at`. Always the settings of `config` (the Settings panel; this page never leaves the Mac).
 */
export function buildLocalData(
  reader: Reader | null,
  config: Config,
  now: string,
  home: string,
): DashboardData {
  const today = localDay(now, config.timezone);
  const base = {
    schema: "corlecti-meter/dashboard@1" as const,
    tz: config.timezone,
    today,
  };
  // the Settings panel's rows: local only, so never a field of the board or the artifact
  const settings: DashboardSetting[] = settingsOf(config).map((s) => ({
    key: s.key,
    label: s.label,
    group: s.group,
    value: JSON.stringify(s.value),
    change: s.change,
    help: s.help,
  }));
  const boards = boardViews(config);
  if (reader === null) {
    return {
      ...base,
      asOf: { source: "ingest", at: null },
      usage: [],
      skipped: {},
      refused: {},
      settings,
      boards,
    };
  }
  // one snapshot for the tables and for the folder split: a second read doubles the build
  const snapshot = readSnapshot(reader, config.timezone);
  const collected = collectTables(
    reader,
    config,
    {
      projects: "all",
      tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
      byHour: true,
    },
    { now, home, local: true, snapshot },
  );
  const skipped: Partial<Record<Slot, number>> = {};
  const rowsOf = (slot: Slot, built: TableRows): Row[] => {
    if (built.refused.length > 0) skipped[slot] = built.refused.length;
    return built.rows.map((r) => r.values);
  };
  const usage = rowsOf("usage", collected.usage);
  const activity = rowsOf("activity", collected.activity);
  const prompts = collected.prompts === undefined ? undefined : rowsOf("prompts", collected.prompts);
  const hours = collected.hours === undefined ? undefined : rowsOf("hours", collected.hours);
  // the page shows a plan in words; the board's own rows keep what was read
  const worded = (rows: Row[]): Row[] =>
    rows.map((r) => (typeof r.plan === "string" ? { ...r, plan: planShownName(r.plan) } : r));
  const limits = collected.limits === undefined ? undefined : worded(rowsOf("limits", collected.limits));
  const limitsNow =
    collected.limitsNow === undefined ? undefined : worded(rowsOf("limitsNow", collected.limitsNow));
  const limitCurve =
    collected.limitCurve === undefined ? undefined : rowsOf("limitCurve", collected.limitCurve);
  // only with limits on the page: they are on and were read
  const limitWeek = limits === undefined ? undefined : limitWeekOf(reader, config, { now, home, snapshot });
  const limitIdle =
    limits === undefined
      ? undefined
      : readLimitIdle(reader, config.timezone, { now, oauthUsage: config.limits.oauthUsage });
  const windows = config.limits.enabled ? windowsOf(reader, config, { now, home, snapshot }) : undefined;
  const folders = foldersOf(reader, config, usage, { now, home, snapshot });
  return {
    ...base,
    asOf: { source: "ingest", at: readLastIngestAt(reader) },
    usage,
    activity,
    ...(prompts === undefined ? {} : { prompts }),
    ...(hours === undefined ? {} : { hours }),
    ...(limits === undefined ? {} : { limits }),
    ...(limitsNow === undefined ? {} : { limitsNow }),
    ...(limitCurve === undefined ? {} : { limitCurve }),
    skipped,
    refused: {},
    settings,
    boards,
    ...(folders === undefined ? {} : { folders }),
    ...(limitWeek === undefined ? {} : { limitWeek }),
    ...(limitIdle === undefined ? {} : { limitIdle }),
    ...(windows === undefined ? {} : { windows }),
  };
}

/** What the page carries of the 5-hour windows; the rest is counted in one line that adds up. */
const PAGE_WINDOWS = 20;
const PAGE_FAMILIES = 8;
const PAGE_SESSIONS = 10;

/** The newest 5-hour windows, each as `meter window` explains it, cut down; undefined when there is no reading of one. */
function windowsOf(
  reader: Reader,
  config: Config,
  context: { now: string; home: string; snapshot: Snapshot },
): DashboardWindow[] | undefined {
  const found = fiveHourWindows(reader).slice(0, PAGE_WINDOWS);
  if (found.length === 0) return undefined;
  return explainWindows(reader, config, found, context).map(pageWindow);
}

const wholeCents = (usd: number | null): number | null => (usd === null ? null : Math.round(usd * 100));

function pageWindow({ window, totals, steps, families }: WindowObject): DashboardWindow {
  const names = new Map(families.map((f) => [f.session_id, `${f.project} ${f.session_id.slice(0, 8)}`]));
  return {
    startsAt: window.starts_at,
    resetsAt: window.resets_at,
    readAt: window.read_at,
    fullAt: window.full_at,
    used: window.used_points,
    givenBack: window.given_back_points,
    unseen: window.unseen_points,
    notRead: window.not_read_points,
    notReadFrom: window.not_read_from,
    logsReadAt: window.not_read_from === null ? null : window.logs_read_at,
    cents: wholeCents(totals.cost_usd),
    centsWithoutPoints: Math.round(totals.cost_without_points_usd * 100),
    unpricedTokens: totals.unpriced_tokens,
    steps: steps.map((step) => ({
      to: step.to,
      points: step.points,
      cents: wholeCents(step.cost_usd),
      most: names.get(step.top_session_id ?? "") ?? null,
    })),
    families: families.slice(0, PAGE_FAMILIES).map(pageFamily),
    rest: restOf(families.slice(PAGE_FAMILIES)),
  };
}

function pageFamily(family: WindowFamily): DashboardWindowFamily {
  const root = family.sessions.filter((s) => s.session_id === family.session_id);
  const runs = family.sessions.filter((s) => s.session_id !== family.session_id);
  // the root is listed however little it used, so that what is cut off is runs alone
  const sessions = runs.length === 0 ? [] : [...root, ...runs];
  return {
    ...pageUse(family),
    runs: runs.length,
    sessions: sessions.slice(0, PAGE_SESSIONS).map(pageUse),
    rest: restOf(sessions.slice(PAGE_SESSIONS)),
  };
}

function pageUse(session: WindowSession): DashboardWindowUse {
  return {
    id: session.session_id,
    project: session.project,
    host: session.host,
    ...(isPlainSessionId(session.session_id) ? {} : { oddId: true as const }),
    began: session.started_at ?? session.first_at,
    points: session.points,
    cents: wholeCents(session.cost_usd),
    subagentCents: wholeCents(session.subagent_cost_usd),
  };
}

function restOf(cut: readonly WindowSession[]): DashboardWindowRest | null {
  if (cut.length === 0) return null;
  const sum = (of: (s: WindowSession) => number): number => cut.reduce((total, s) => total + of(s), 0);
  return {
    count: cut.length,
    points: cut.every((s) => s.points === null) ? null : sum((s) => Math.round((s.points ?? 0) * 10)) / 10,
    cents: cut.every((s) => s.cost_usd === null) ? null : sum((s) => wholeCents(s.cost_usd) ?? 0),
  };
}

/** The running limit week's usage as rows of the usage and prompts tables; undefined when no running week was read. */
function limitWeekOf(
  reader: Reader,
  config: Config,
  context: { now: string; home: string; snapshot: Snapshot },
): DashboardLimitWeek | undefined {
  const week = limitWeekUsage(reader, context.snapshot, config, context);
  if (week === null) return undefined;
  const prompts = { date: week.period.period, byProject: week.byProject, byModel: week.byModel };
  return {
    startsAt: week.startsAt,
    resetsAt: week.resetsAt,
    usage: usageRows([week.period], { projects: "all" }).rows.map((r) => r.values),
    prompts: promptsRows([prompts], config.hostLabel, "all").rows.map((r) => r.values),
    hours: week.hours,
    promptCount: week.prompts,
    sessions: week.sessions,
    previousCents: week.previousUsd === null ? null : Math.round(week.previousUsd * 100),
  };
}

/**
 * The folder split of every project over the whole history (the range of the project page's own table): from the first
 * usage day to today. No usage rows, no field. Not wrapped in a try: a throw is a bug and fails the build.
 */
function foldersOf(
  reader: Reader,
  config: Config,
  usage: Row[],
  context: { now: string; home: string; snapshot: Snapshot },
): DashboardProject[] | undefined {
  let start: string | null = null;
  for (const row of usage) {
    const date = row.date;
    if (typeof date === "string" && (start === null || date < start)) start = date;
  }
  if (start === null) return undefined;
  const end = localDay(context.now, config.timezone);
  const split = rangeFolders(reader, config, { history: { start, end } }, context).history ?? [];
  return split.map((p) => ({
    project: p.project,
    folders: p.folders.map((f) => ({
      folder: f.folder,
      cents: f.cost === null ? null : Math.round(f.cost * 100),
      requests: f.requests,
    })),
  }));
}

/** A `</script` (any case) would end the element early and let the rest run as markup; `<!--` starts the parser's escaped state. */
export function assertScriptEmbeddable(script: string): void {
  if (/<\/script/i.test(script)) throw new Error("the dashboard script holds a closing script tag");
  if (script.includes("<!--")) throw new Error("the dashboard script holds an HTML comment opener");
}

/**
 * The local document: the head (meta Content-Security-Policy, style, favicon), the page's body (its first screen, readable
 * without a script), the rows its other views are made from as a data element, which runs nothing, and one inline script, the
 * bundle plus its two calls. The CSP allows exactly that script by its
 * sha256, hashed here, and nothing else: no network, no inline handler. Offline by construction. The one URL in the page is
 * the family footer link, which the reader may follow and the page never loads.
 */
export function localPage(data: DashboardData): string {
  return localDocument(model(data), packData(data));
}

/** The document of a page's input and the packed rows of its later views. */
export function localDocument(input: PageInput, packed: string): string {
  return shell(
    `${renderPage(input)}<script type="application/json" id="${PACKED_ID}">${packed}</script>\n`,
    "MeterDashboard.bindCopy(document);\nMeterDashboard.interact(document, { views: MeterDashboard.storedViews(document) });\nMeterDashboard.awaitRefresh(document);",
  );
}

/** What `Open dashboard` shows when there is no page yet: one line, until the first page takes its place. */
export function waitingPage(): string {
  return shell(
    `<main class="first" data-first-page>
<h1 class="brand">${markInline(26)}<span>Corlecti Meter</span></h1>
<p><span class="fresh" role="status" data-refresh-line>Your page is being made.</span></p>
<p class="muted">The first time takes the longest. The page appears here by itself.</p>
</main>
`,
    "MeterDashboard.awaitRefresh(document);",
  );
}

function shell(body: string, start: string): string {
  const script = `${bundleSource()}\n${start}`;
  assertScriptEmbeddable(script);
  const hash = createHash("sha256").update(script).digest("base64");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; img-src data:; font-src data:">
<title>Corlecti Meter</title>
<link rel="icon" type="image/svg+xml" href="${faviconHref()}">
<style>
${FONT_FACES}
${STYLE}
</style>
</head>
<body data-meter-page>
${body}<script>${script}</script>
</body>
</html>
`;
}
