import { TABLE_COLUMNS, TABLE_FIGURES, TIP_FIGURES } from "./columns.js";

// The page's tokens, dark first: amber is now and what is selected, teal is the past and "fine", red is a limit that will not
// last. `tests/sinks/contrast.test.ts` computes the contrast of both themes from these two blocks.
const TOKENS_DARK = `color-scheme:dark;
--ground:#0d1014; --dot:#262d37; --surface:#151a21; --raised:#1c222b; --line:#2a313b; --control:#6b7686; --text:#e8ebf0; --muted:#9ba4b1;
--accent:#f0b34a; --accent-ink:#1b1405; --accent-text:#f0b34a; --accent-mark:#f0b34a; --pole:#b87a10; --accent-wash:rgb(240 179 74/10%);
--past:#6fb8ad; --past-wash:rgb(111 184 173/45%); --hot:#ff7b5c; --hot-wash:rgb(255 123 92/9%);
--shadow:0 1px 0 rgb(255 255 255/3%) inset,0 8px 24px rgb(0 0 0/35%);
--ui:'DM Sans',system-ui,sans-serif; --mono:'JetBrains Mono',ui-monospace,Menlo,monospace;`;

const TOKENS_LIGHT = `color-scheme:light;
--ground:#eceef1; --dot:#d3d8df; --surface:#ffffff; --raised:#f6f7f9; --line:#dce0e6; --control:#7b8695; --text:#14181e; --muted:#55606e;
--accent-text:#855400; --accent-mark:#b87a10; --pole:#f0b34a; --accent-wash:rgb(240 179 74/18%);
--past:#1f766b; --past-wash:rgb(31 118 107/45%); --hot:#b3321f; --hot-wash:rgb(179 50 31/7%);
--shadow:0 1px 2px rgb(20 24 30/6%),0 6px 18px rgb(20 24 30/6%);`;

// A column of the tables is hidden by its place in the row, from the list of figures: the cells carry no class, so a page of a
// thousand projects stays small. A project's own table (`days`) has no share column. A column that is on by default is hidden by
// a class on <html>, one that is off is shown by a class, so the page without a script shows the defaults.
const COLUMN_CSS = TABLE_COLUMNS.map(({ id, on }) => {
  const at = TABLE_FIGURES.findIndex((f) => f.id === id);
  const root = on ? `html.hide-c-${id}` : `html:not(.show-c-${id})`;
  const cell = (table: string, n: number): string => `${root} ${table} tr > :nth-child(${n})`;
  // the name and the share stand before the figures
  const places =
    id === "share" ? [cell(".figs", 2)] : [cell(".figs:not(.days)", at + 3), cell(".days", at + 2)];
  return `${places.join(", ")} { display: none; }`;
}).join("\n");

const TIP_CSS = TIP_FIGURES.map(({ id }) => `html.hide-t-${id} .t-${id} { display: none; }`).join("\n");

export const STYLE = `:root { ${TOKENS_DARK} }
@media (prefers-color-scheme: light) { :root { ${TOKENS_LIGHT} } }
* { box-sizing: border-box; min-width: 0; }
[hidden] { display: none !important; }
body { margin: 0; background: radial-gradient(circle at 1px 1px, var(--dot) 1px, transparent 1.2px) 0 0/24px 24px var(--ground); color: var(--text); font: 15px/1.5 var(--ui); min-height: 100vh; overflow-x: clip; }
main { max-width: 1228px; margin: 0 auto; padding: 20px 24px 48px; display: grid; gap: 16px; }
.page { display: grid; gap: 16px; }
main.viewing .page { display: none; }
html.js main:not(.viewing-settings) > [data-panel="settings"] { display: none; }
main > [data-panel="projects"]:not(:has(> .project-panel:not([hidden]))) { display: none; }
h1, h2, h3, p { margin: 0; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; }
button:disabled { opacity: 0.45; cursor: default; }
input[type="checkbox"] { accent-color: var(--accent-mark); width: 16px; height: 16px; margin: 0; vertical-align: -3px; }
:focus-visible { outline: 2px solid var(--accent-mark); outline-offset: 2px; }
#tables:focus, [data-panel="details"]:focus, .project-panel h2:focus { outline: none; }
.mono, code { font-family: var(--mono); font-size: 13px; }
.muted, .note { color: var(--muted); }
.note { font-size: 13px; margin: 12px 2px 0; }
.in .note, .curve .note, .det .note, .project-panel .note { margin-left: 0; margin-right: 0; }
.empty { padding: 14px 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
.lines { max-width: 1228px; margin: 0 auto; padding: 16px 24px 0; }
.lines [data-approve] { margin-top: 8px; }
.btn, .lines button, main > p > button { min-height: 36px; padding: 6px 14px; border: 1px solid var(--control); background: var(--raised); border-radius: 8px; font-size: 14px; font-weight: 500; }
.btn:hover:not(:disabled) { border-color: var(--text); }
.btn.pri { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.end { margin-left: auto; display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; }
.isle { display: inline-flex; flex-wrap: wrap; gap: 2px; background: var(--ground); border: 1px solid var(--line); border-radius: 10px; padding: 3px; }
.isle button { min-height: 32px; padding: 4px 12px; border: 0; background: none; border-radius: 7px; color: var(--muted); font-size: 14px; font-weight: 500; }
.isle button:hover { color: var(--text); }
.isle button[aria-pressed="true"] { background: var(--raised); color: var(--text); box-shadow: inset 0 -2px 0 var(--accent-mark); }
.top { position: relative; z-index: 20; display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; }
.top .end { font-size: 13px; }
.fresh { display: inline-flex; align-items: center; gap: 8px; color: var(--text); }
.fresh[hidden] { display: none; }
.fresh.busy::before { content: ""; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--line); border-top-color: var(--accent-mark); animation: fresh-turn .9s linear infinite; }
@keyframes fresh-turn { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: reduce) { .fresh.busy::before { animation: none; } }
.first { min-height: 70vh; display: grid; place-content: center; justify-items: center; gap: 14px; text-align: center; }
.first p { margin: 0; }
[data-panel="header"] > .empty { margin-top: 12px; }
.brand { display: flex; gap: 10px; align-items: center; font-weight: 600; font-size: 16px; }
.mark { color: var(--text); flex: none; }
/* the poles lie between the square and the C, so they take the amber that reads on the square: bright on dark, deep on light */
.mark .poles { fill: var(--pole); }
.menu { position: absolute; top: calc(100% + 8px); right: 0; z-index: 20; display: grid; grid-template-columns: repeat(3, auto); gap: 8px 28px; padding: 16px 18px; background: var(--raised); color: var(--text); border: 1px solid var(--control); border-radius: 12px; box-shadow: var(--shadow); font-size: 14px; }
.menu fieldset { border: 0; margin: 0; padding: 0; }
.menu legend { padding: 0; margin-bottom: 4px; font-size: 13px; color: var(--muted); }
.menu label { display: flex; align-items: center; gap: 10px; min-height: 32px; cursor: pointer; white-space: nowrap; }
.block { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); }
.block > header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; min-height: 60px; padding: 8px 18px; border-bottom: 1px solid var(--line); background: var(--raised); border-radius: 12px 12px 0 0; }
.block h2 { font-size: 15px; font-weight: 600; }
.block .in { padding: 18px; }
h3 { font-size: 13px; font-weight: 500; color: var(--muted); margin: 0 0 8px; }
details.block > summary { padding: 13px 18px; font-weight: 600; font-size: 15px; cursor: pointer; }
details.block > .in { padding-top: 0; }
details.block h3 { margin-top: 16px; }
summary { cursor: pointer; font-size: 14px; }
.in > details, .det > details { margin-top: 12px; }
.hero { display: grid; grid-template-columns: minmax(300px, 5fr) 7fr; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); }
.hero > .say { padding: 24px; display: flex; flex-direction: column; gap: 20px; }
.hero > .say + section { border-left: 1px solid var(--line); }
.hero:has(> section:only-child) > section, .hero:has(> [hidden]) > section { grid-column: 1 / -1; border-left: 0; }
.hero:not(:has(> section:not([hidden]))), .two:not(:has(> section:not([hidden]))) { display: none; }
.hero:has(.verdict.hot:not([hidden])) { border-color: var(--hot); }
.verdict h2 { font-size: 30px; line-height: 1.15; font-weight: 600; letter-spacing: -0.015em; text-wrap: balance; }
.verdict em { font-style: normal; }
.verdict.fine em { color: var(--past); }
.verdict.hot em { color: var(--hot); }
.verdict .sub { margin-top: 8px; color: var(--muted); }
.also { margin: -8px 0 0; }
.also b { color: var(--hot); }
.gauge { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; align-items: baseline; }
.gauge .lbl { font-weight: 500; }
.gauge .pct { font: 600 24px/1 var(--mono); letter-spacing: -0.03em; }
.track { grid-column: 1 / -1; position: relative; height: 12px; border-radius: 6px; background: var(--ground); border: 1px solid var(--control); }
.track i { position: absolute; inset: 1px auto 1px 1px; width: calc(var(--w) - 2px); border-radius: 4px; background: var(--accent-mark); }
.track u { position: absolute; top: -4px; bottom: -4px; width: 2px; background: var(--text); }
.verdict.hot:not([hidden]) ~ .gauge.wk .track i { background: var(--hot); }
.gauge small { grid-column: 1 / -1; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 12px; color: var(--muted); font-size: 13px; }
.say .last { margin: auto 0 0; }
.say > .note { margin: 0; }
.wk-start { display: grid; gap: 10px; font-size: 15px; }
.wk-start p { margin: 0; }
.wk-start code { color: var(--accent-text); overflow-wrap: anywhere; }
.curve { position: relative; padding: 16px 18px; }
.cmp { position: absolute; top: 16px; right: 18px; display: flex; align-items: center; gap: 8px; min-height: 32px; font-size: 13px; color: var(--muted); cursor: pointer; }
.wk-head { display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: center; min-height: 32px; padding-right: 200px; margin-bottom: 8px; }
.wk-head h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
.wk-pager { display: flex; align-items: center; gap: 4px; }
.wk-pager button { min-height: 32px; min-width: 32px; padding: 0; background: none; border: 1px solid transparent; border-radius: 7px; color: var(--muted); font-size: 18px; line-height: 1; }
.wk-pager.dates button { border-color: var(--control); color: var(--text); }
.wk-pager button:hover:not(:disabled) { border-color: var(--control); color: var(--text); }
.wk-label { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
svg { display: block; width: 100%; height: auto; }
.mark { width: 26px; height: 26px; }
.plot { overflow-x: auto; }
.wk-plot svg { min-width: 440px; }
.plot svg[viewBox^="0 0 792"] { min-width: 720px; }
.axis { font: 11px var(--mono); fill: var(--muted); }
.axis.xlabel { font-size: 10px; }
.grid { stroke: var(--line); stroke-width: 1; }
.wk-line, .wk-cmp-line, .wk-even, .wk-proj { fill: none; }
.wk-line { stroke: var(--accent-mark); stroke-width: 3; }
.wk-wash { fill: var(--accent-wash); }
.wk-cmp-line { stroke: var(--past); stroke-width: 1.8; stroke-dasharray: 10 3; }
.wk-even { stroke: var(--control); stroke-width: 1; stroke-dasharray: 2 5; }
.wk-proj { stroke: var(--accent-mark); stroke-width: 2.5; stroke-dasharray: 1 6; stroke-linecap: round; }
.wk-dot { fill: var(--accent-mark); }
.wk-now { font: 600 12px var(--mono); fill: var(--accent-text); paint-order: stroke; stroke: var(--surface); stroke-width: 5px; stroke-linejoin: round; }
.week:has(.wk-fore.hot:not([hidden])) .wk-line, .week:has(.wk-fore.hot:not([hidden])) .wk-proj { stroke: var(--hot); }
.week:has(.wk-fore.hot:not([hidden])) .wk-wash { fill: var(--hot-wash); }
.week:has(.wk-fore.hot:not([hidden])) :is(.wk-dot, .wk-now) { fill: var(--hot); }
.wk-legend { list-style: none; display: flex; flex-wrap: wrap; gap: 2px 18px; margin: 6px 0 0; padding: 0; font-size: 13px; color: var(--muted); }
.wk-legend li { display: inline-flex; align-items: center; gap: 8px; }
.wk-swatch { width: 24px; height: 8px; }
html.week-cmp-none .wk-cmp { display: none; }
.wk-nums { display: flex; flex-wrap: wrap; gap: 6px 24px; margin: 12px 0 0; padding-top: 10px; border-top: 1px solid var(--line); font-size: 13px; }
.wk-nums dt { color: var(--muted); font-size: 12px; }
.wk-nums dd { margin: 0; font-family: var(--mono); font-variant-numeric: tabular-nums; }
.wk-link, .name { background: none; border: 0; padding: 0; min-height: 24px; max-width: 100%; text-align: left; font: inherit; overflow: hidden; text-overflow: ellipsis; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--control); }
.wk-link:hover, .name:hover { text-decoration-color: currentColor; }
tr[data-week] { cursor: pointer; }
.w5-say { font-size: 17px; line-height: 1.4; font-weight: 500; max-width: 72ch; overflow-wrap: anywhere; }
.w5-now { font-size: 13px; color: var(--accent-text); }
.w5-pick { min-height: 36px; max-width: 100%; padding: 6px 10px; border: 1px solid var(--control); border-radius: 8px; background: var(--ground); color: inherit; font: inherit; font-size: 14px; }
html.js .w5-plain { display: none; }
.w5 > details { margin-top: 12px; }
.w5-plot { margin-top: 16px; }
.w5-line, .w5-gap { fill: none; stroke: var(--accent-mark); stroke-width: 2; }
.w5-gap { stroke-dasharray: 3 5; }
.w5-dot { fill: var(--accent-mark); }
.w5-step:focus { outline: none; }
.w5-step:hover .hit { fill: var(--accent-wash); }
.w5-step:focus-visible .hit { fill: var(--accent-wash); stroke: var(--accent-text); stroke-width: 2; }
.w5-key { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.w5-key svg { width: 24px; height: 8px; }
.w5-fast { margin: 8px 0 0; font-size: 14px; overflow-wrap: anywhere; }
.w5-table { margin-top: 14px; }
.w5-who { display: inline-block; margin-right: 6px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; font-weight: 500; }
.w5-table .w5-copy { position: relative; width: 1%; }
.w5-run td { background: var(--raised); }
.w5-run td:first-child { padding-left: 28px; }
.w5-runs { min-height: 28px; padding: 2px 8px; border: 1px solid var(--control); border-radius: 7px; background: none; }
.w5-runs:hover { border-color: var(--text); }
.w5-runs::before { content: "\\25B8"; margin-right: 6px; }
.w5-runs[aria-expanded="true"]::before { content: "\\25BE"; }
.w5-code { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.w5 .note { margin-top: 6px; }
.cards { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; }
.per { text-align: left; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 13px 16px; box-shadow: var(--shadow); display: grid; gap: 3px; align-content: start; }
.per:hover { background: var(--raised); }
.per[aria-pressed="true"] { border-color: var(--accent-mark); box-shadow: inset 0 0 0 1px var(--accent-mark), var(--shadow); background: linear-gradient(var(--accent-wash), var(--accent-wash)), var(--surface); }
.per .n { font-size: 14px; font-weight: 500; }
.per .v { font: 600 23px/1.2 var(--mono); letter-spacing: -0.03em; }
.per .d, .per .r { font-size: 13px; line-height: 1.35; color: var(--muted); }
.per .r { font-size: 12px; }
.two { display: grid; grid-template-columns: minmax(0, 8fr) minmax(270px, 4fr); gap: 16px; align-items: start; }
.two:has(> [hidden]) > section, .two:has(> section:only-child) > section { grid-column: 1 / -1; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { padding: 9px 10px; text-align: right; border-bottom: 1px solid var(--line); white-space: nowrap; }
th { font-weight: 500; color: var(--muted); font-size: 13px; }
td { font-family: var(--mono); font-variant-numeric: tabular-nums; }
th:first-child, td:first-child { text-align: left; font-family: var(--ui); }
.figs td:first-child { font-weight: 500; max-width: 230px; overflow: hidden; text-overflow: ellipsis; }
tbody tr:hover, tbody tr:focus-within { background: var(--raised); }
tfoot th, tfoot td { border-bottom: 0; color: var(--text); font-weight: 600; font-size: 14px; }
td > i { float: left; width: 72px; height: 8px; margin: 7px 10px 0 0; border-radius: 4px; border: 1px solid var(--control); background: linear-gradient(var(--past), var(--past)) 0 0/var(--w) 100% no-repeat var(--ground); }
${COLUMN_CSS}
td:has(> i) { width: 140px; min-width: 140px; }
html.js #tables:not(.all) tr.x { display: none; }
.foot { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; margin-top: 14px; font-size: 14px; }
.foot .muted { font-size: 13px; }
.foot a { color: inherit; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--control); }
.foot a:hover { text-decoration-color: currentColor; }
.find { min-height: 36px; padding: 6px 12px; border: 1px solid var(--control); border-radius: 8px; background: var(--ground); width: 220px; font-size: 14px; }
.find::placeholder { color: var(--muted); opacity: 1; }
.facts { display: grid; grid-template-columns: 1fr auto; gap: 7px 12px; margin: 0; font-size: 14px; }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; text-align: right; font-family: var(--mono); font-variant-numeric: tabular-nums; }
.det .facts { margin-top: 8px; }
.det [data-fold="comparisons"] .facts { grid-template-columns: 1fr; gap: 0; }
.det [data-fold="comparisons"] dd { text-align: left; font-size: 13px; margin-bottom: 8px; }
.hrs { display: grid; grid-template-columns: repeat(24, 1fr); gap: 2px; align-items: end; height: 72px; margin: 0 0 4px; border-bottom: 1px solid var(--control); }
.hrs i { background: var(--past); border-radius: 2px 2px 0 0; min-height: 2px; }
.hrs i.now { background: var(--accent-mark); box-shadow: 0 5px 0 -1px var(--accent-mark); }
.hrs i:hover { filter: brightness(1.25); }
.hx { display: flex; justify-content: space-between; font: 12px var(--mono); color: var(--muted); margin-bottom: 14px; }
.chart-sum { margin: 0 0 8px; font-size: 14px; color: var(--muted); }
svg .hit { fill: transparent; stroke: none; }
svg .bar { fill: var(--past-wash); stroke: var(--past); stroke-width: 1; }
svg .bar.none { fill: none; stroke: var(--control); stroke-dasharray: 2 2; }
svg .base { stroke: var(--control); }
svg .gap { fill: var(--control); }
svg .on .bar { fill: var(--accent-mark); stroke: var(--accent-mark); }
svg .on .bar.none { fill: none; }
svg .on .hit { fill: var(--accent-wash); }
svg a { cursor: pointer; }
svg a, svg a:focus, svg a:focus-visible { outline: none; }
svg g[data-tipday]:hover .hit, svg a:hover .hit { fill: var(--accent-wash); }
svg a:hover .bar, svg g[data-tipday]:hover .bar { stroke: var(--text); }
svg a[aria-current="date"] .hit { stroke: var(--accent-mark); stroke-width: 1.5; }
svg a:focus-visible .hit { stroke: var(--accent-text); stroke-width: 2; }
.tip, .daytip { position: absolute; z-index: 30; pointer-events: none; background: var(--raised); color: var(--text); border: 1px solid var(--control); border-radius: 8px; box-shadow: var(--shadow); font-size: 13px; }
.tip { padding: 5px 10px; max-width: min(360px, calc(100vw - 16px)); }
.daytip { padding: 9px 14px; width: 250px; line-height: 1.4; }
.tiphead { margin: 0 0 4px; font-weight: 600; }
.tipbody dl { display: grid; gap: 2px; margin: 0; }
.tipbody dl > div { display: flex; justify-content: space-between; gap: 16px; }
.tipbody dt { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tipbody dd { margin: 0; font-family: var(--mono); font-variant-numeric: tabular-nums; }
.tipbody .top3 { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--line); }
.tipbody .top3 dt { color: var(--text); }
.tipnote { margin: 8px 0 0; color: var(--muted); overflow-wrap: anywhere; }
${TIP_CSS}
.leaves { font-size: 14px; color: var(--muted); padding: 4px 2px; }
.leaves .ok { color: var(--past); }
.leaves .out { color: var(--accent-text); }
.project-panel { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); padding: 18px; }
.project-panel h2 { margin: 16px 0 8px; font-size: 22px; overflow-wrap: anywhere; }
.folders { margin-top: 14px; }
.family { margin-top: 24px; font-size: 13px; color: var(--muted); text-align: center; }
.family a { color: inherit; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--control); }
.family a:hover, .family a:focus-visible { color: var(--accent-text); text-decoration-color: currentColor; }
.st .scroll th, .st .scroll td { text-align: left; vertical-align: top; white-space: normal; }
.st .scroll th[scope="row"] { font-size: 14px; font-weight: 400; }
.st-group th { padding-top: 16px; background: var(--raised); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
.st-label { display: block; color: var(--text); }
.st-key { display: block; margin-top: 2px; font-size: 12px; color: var(--muted); }
.st-value { color: var(--text); }
.st-change { font-size: 12px; color: var(--muted); }
.lead { margin: 0 0 16px; font-size: 15px; color: var(--text); }
#settings h3 { margin: 20px 0 10px; }
.bd-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
.bd-card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
.bd-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.bd-name { font-size: 16px; text-transform: none; letter-spacing: 0; color: var(--text); font-weight: 600; }
.bd-kind { font-size: 13px; color: var(--muted); }
.bd-state { margin-left: auto; font-size: 13px; font-family: var(--mono); color: var(--muted); }
.bd-state.bd-on { color: var(--accent-text); }
.bd-meta { margin: 4px 0 12px; font-size: 13px; color: var(--muted); }
.bd-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.bd-item { display: flex; gap: 10px; align-items: flex-start; }
.bd-mark { flex: none; width: 18px; text-align: center; font-family: var(--mono); color: var(--muted); }
.bd-sent { color: var(--accent-text); font-weight: 600; }
.bd-text { display: flex; flex-direction: column; }
.bd-label { color: var(--text); font-size: 14px; }
.bd-what { color: var(--muted); font-size: 13px; }
.bd-why { color: var(--text); font-size: 13px; margin-top: 2px; }
.mac-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.mac-row { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(80px, 1fr); gap: 0 16px; }
.mac-label { color: var(--text); font-size: 14px; }
.mac-value { color: var(--text); font-family: var(--mono); font-size: 13px; }
.mac-help { grid-column: 1 / -1; color: var(--muted); font-size: 13px; }
.copy-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 6px; grid-column: 1 / -1; }
.copy-line code { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.btn.copy { min-height: 24px; padding: 2px 8px; border-color: var(--line); background: none; font-size: 12px; font-weight: 400; color: var(--muted); }
.btn.copy:hover { border-color: currentColor; color: var(--text); }
.st-change .copy-line { margin-top: 0; }
.st-more { margin-top: 16px; }
.st-more summary { cursor: pointer; font-size: 14px; color: var(--text); }
.st-more .tbl { margin-top: 12px; }
@media (max-width: 900px) {
  .hero, .two { grid-template-columns: minmax(0, 1fr); }
  .hero > .say + section { border-left: 0; border-top: 1px solid var(--line); }
  .cards { grid-template-columns: repeat(2, 1fr); }
  .cards .per:first-child { grid-column: 1 / -1; }
  .menu { grid-template-columns: repeat(2, auto); }
}
@media (max-width: 600px) {
  main { padding: 14px 12px 40px; }
  .verdict h2 { font-size: 25px; }
  .hero > .say { padding: 18px; }
  .block .in, .curve { padding: 14px; }
  .btn, .isle button, .wk-pager button { min-height: 44px; }
  .wk-pager button { min-width: 44px; }
  .top .end { margin-left: 0; width: 100%; }
  .top .end > span { flex: 1 1 100%; }
  .menu { left: 0; right: 0; grid-template-columns: 1fr; max-height: 70vh; overflow-y: auto; }
  .menu label { min-height: 40px; }
  .cmp { position: static; min-height: 40px; }
  .wk-head { padding-right: 0; }
  .foot .end, .block > header .end { margin-left: 0; }
  td > i { width: 40px; }
  td:has(> i) { width: auto; min-width: 108px; }
  .figs td:first-child { max-width: 150px; }
  .end:has(> .w5-pick) { width: 100%; }
  .w5-pick { width: 100%; min-height: 44px; }
  .w5-runs, .w5 .btn.copy { min-height: 44px; }
  .w5-who { max-width: 150px; }
}
@media (prefers-reduced-motion: no-preference) { .per, .isle button, .btn { transition: background 0.12s, border-color 0.12s; } }`;
