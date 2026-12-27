# Architecture

How Corlecti Meter is built, for an agent that has to change it. Read this page first, then the page of the part you touch. The project rules (principles, security, gate) are in [CLAUDE.md](../CLAUDE.md); this page maps them onto files.

## The pipeline

```text
Claude Code logs ──ingest──▶ store (SQLite) ──rollup──▶ period objects ──▶ sinks ──▶ Corlecti Map text blocks and data tables
 (~/.claude)        sources/    store/        rollup/      contract/        sinks/
                                                  └──────▶ status.json ──▶ menu bar plugin (swiftbar/, menu/)
```

`meter sync` runs the whole line under one instance lock: ingest once, publish to every target in config order, write `status.json`, and once a week copy the store (`weeklyCopy` in `src/store/backup.ts`). A failing stage does not stop the next. Two things end the run before any stage: a store that is gone while copies of it are there (`assertNotGone`), and a store of an older format that cannot be copied first (`bringUpToDate` in `src/cli/publish.ts`, `publish` does the same). The launchd job runs `meter sync --scheduled` every 5 minutes as a Standard process (a Background one is throttled by macOS to many times slower): the full sync once per `service.intervalSeconds` (meta `last_sync_at`, the start of the newest full sync; a manual `meter sync` restarts it), but not in the first 3 minutes after boot (`BOOT_SETTLE_S`: at login it would run beside every other app starting; the next tick does it, and `Sync now` is never held back), and in between only two things: the limits stage and the `limits` of `status.json` (`refreshLimits` in `src/cli/status.ts`; the whole file on a new local day, after a change of the config, or when it is missing or older than a full sync should be), when a status-line reading waits in the spool or the usage endpoint's wait has passed (10 minutes, 4 in the last quarter hour before the weekly reset), and a look at which sessions wait, which writes `status.json` when the list is another one. With nothing new it prints nothing.

**Remote hosts** (config `remotes`, opt-in): before the ingest, a real `meter ingest` or `meter sync` pulls each enabled remote's `projects/` and `history.jsonl` over ssh with `rsync -a` into `<support folder>/remotes/<label>/` (`pullRemote` in `src/sources/remote/index.ts`: one call filtered to those two, either may be missing; argv only, `BatchMode=yes`, nothing deleted from the copy), then reads that copy with the same claude-code source, its paths rewritten by the remote's `pathMap` (`pathMapper` in `src/sources/claude-code/project.ts`) and its rows written under `host_id` `remote:<label>` (`ingestRemotes` in `src/cli/remotes.ts`). This computer's logs are read first. A failed pull is recorded in `meta` (`recordRemotePull` in `src/store/remotes.ts`), never stops the local ingest, and makes the run exit 1. `--dry-run` and `--no-remotes` never pull. Every reader maps a row's host id to a label: this computer's id to `hostLabel` (or the target's), `remote:<label>` to `<label>` (`aggregate` in `src/rollup/rollup.ts`, from `SessionRow.remote`).

**Plan limits** (config `limits.enabled`, default on): after the ingest, a real `meter sync` (or `meter limits`) takes the readings the status line left in the spool beside the store (`ingestSpool` in `src/sources/limits/spool.ts`); no request, no Keychain read. Only with `limits.oauthUsage` (default off) it also reads Claude Code's OAuth access token read-only from the Keychain (`readClaudeCodeToken` in `src/secrets/index.ts`), asks the usage endpoint once, or twice when the first request got no answer (`fetchLimits` in `src/sources/limits/index.ts`, with the fetch and the token reader injected), and stores one row per known window in `limit_snapshots` (`writeLimitSnapshot` in `src/store/limits.ts`); not within ten minutes of a success. A failure or an expired token is recorded in `meta` (`limits_problem`), never stops the run, and a failure makes it exit 1. `meter status` and `meter dashboard` read the newest snapshot and the problem with `readLimits` (`limits` of `status.json`, the menu bar line, the dashboard's Plan limits section). The same fetch stores the week's split by product, when the answer has one, in `limit_breakdown`; `readLimitsView` in `src/rollup/limits.ts` adds it as `limits.breakdown`, priced by `estimateBreakdown` from `windowCost` in `src/rollup/read.ts` (the allocation path of every cost, cut by timestamps instead of local days). The stage lives in `src/cli/limits.ts`. With `limits.enabled` off, none of it runs.

**Waiting sessions**: `lookAtSessions` in `src/sources/claude-code/live.ts` finds the sessions that live (Claude Code's file per process against one `ps` call) and what each has open (its transcript and those of its open sub-agents). `waitsOf` in `src/rollup/waiting.ts` is the pure half: what each state of a session lets be named, since when it is silent, and which wait was not spoken of yet (`dueWaits`). One look costs about a quarter of a second and keeps no cache. `src/cli/waiting.ts` joins the two for `meter waiting`, `meter status` and `meter sync`; a real sync looks in every run, between two full syncs too, and there writes `status.json` only when the list is another one. A look that fails is no failure of the run. The same look serves the notice about a cache that expires: `dueCache` in `src/rollup/cache.ts` joins it with each session's last request and the time the logs were last read. The one about a used-up limit that is back is `dueBack` over the ended windows (`src/rollup/limits-back.ts`). How sure each answer is: [waiting.md](waiting.md).

**Session notices**: Claude Code runs `dist/hook.js` at `Stop`, `StopFailure` and the notifications that ask you something (`meter hooks install`). `gate` in `src/hook/gate.ts` ends what is silent by the input, the environment or the switch before anything else is loaded. Past it, `runHook` in `src/hook/run.ts` holds the noise rules: the one session (`lookAtSessions` with its id), its app and whether you are at it (`src/service/host-app.ts`; both are looked at again while a turn that ended is still busy, and while you are at the app of a question), and what was said before (`claimSessionNotice`, one transaction, so of two hooks at the same moment one speaks). Its words are in `src/rollup/notices.ts`; when it speaks and in which words: [configuration.md § Notifications](configuration.md#notifications).

## The dashboard: two shells, one renderer

```text
store ──collectTables──▶ table rows ──┬──▶ Map board (the tables)
 (local page)                         └──▶ buildLocalData ──┐
                                                            ├──▶ model ──▶ panels ──▶ HTML
Map board ──query_dataset──▶ rows ──decodeTable─────────────┘     web/model.ts  web/panels.ts
 (artifact page, in the viewer's browser)
```

The local page (`meter dashboard`) takes the rows from `collectTables`, the publisher's own path, so it shows what the board shows. Three fields of `DashboardData` that hold figures are local only: `folders` (set by `buildLocalData` from `rangeFolders`; the project page lists a project's folders, collapsed), `limitWeek` (`limitWeekUsage` in `src/rollup/limit-week.ts`), the running limit week counted from its reset to the minute, and `windows` (`explainWindows` in `src/rollup/window.ts`, cut down by `local.ts`), where the newest 20 five-hour windows went, by session. A board carries whole days, so there the card counts from the day of the reset and says so. The artifact page (`meter dashboard --artifact <dir>`) holds no figure: opened in claude.ai, it reads the board's tables with the viewer's own connector (`list_datasets`, `query_dataset`) and decodes the pages fail-closed (`web/decode.ts`). Both feed the same `model()` and the same panels. A figure the board lacks is published by the table publisher, not computed in the page, and `tests/sinks/dashboard-parity.test.ts` keeps the two inputs equal.

## Layers and arrows

The arrows of `CLAUDE.md`: `sources/` → `store/` ← `rollup/` ← `tables/` ← `sinks/`, `cli/`. Dependencies point inward: the store knows no other folder but `rules/`, a source never knows a sink, the rollup never knows HTTP or SQL. `rules/` is used by any of them and by `menu/`, and uses nobody (of `contract/` it may take types).

| Folder | Role | Entry points |
|---|---|---|
| `src/sources/` | reads one tool's logs and returns the store's input types; `remote/` pulls another machine's logs into a local copy; `limits/` asks the usage endpoint for the subscription's limit use | `Source` in `src/sources/types.ts`, `createClaudeCodeSource` in `src/sources/claude-code/index.ts`, `runIngest` in `src/sources/ingest.ts`, `pullRemote` in `src/sources/remote/index.ts`, `fetchLimits` in `src/sources/limits/index.ts` |
| `src/store/` | SQLite through `node:sqlite`; the only place with SQL; one query file per area | `openStore` in `src/store/index.ts`, `TABLES_V1` in `src/store/schema.ts`, `migrate` in `src/store/migrate.ts`, `weeklyCopy` in `src/store/backup.ts`, `withLock` in `src/store/lock.ts` |
| `src/pricing/` | price table, cost of logged tokens, allocation of a session's cost, calibration | `costLogged` in `src/pricing/cost.ts`, `allocateSessionCost` in `src/pricing/allocate.ts`, `calibrationFactor` in `src/pricing/calibration.ts`, `assertPricingCurrent` in `src/pricing/version.ts` |
| `src/rollup/` | pure aggregation of store rows into contract objects | `rollup` in `src/rollup/rollup.ts`, `readSnapshot` and `periodObject` in `src/rollup/read.ts`, `contentHash` in `src/rollup/hash.ts`, `explainWindow` in `src/rollup/window.ts` (a 5-hour window by session, for `meter window`; `explainWindows`, several over one snapshot, for the local page), `periodSessions` in `src/rollup/session-list.ts` (the sessions of a period, for `meter query --by session`), `waitsOf` in `src/rollup/waiting.ts` (which sessions wait), `explainSessions` in `src/rollup/session.ts` (one session with its runs, for `meter session`; the command hands it what `readSessionDetail` in `src/sources/claude-code/detail.ts` read), `union` in `src/rollup/spans.ts` (stretches of time) |
| `src/contract/` | the shapes of `corlecti-meter/period@1` (the record of the CLI and the dashboard) and `corlecti-meter/status@1`, and of `corlecti-meter/window@1` (`meter window --json`), `corlecti-meter/session@1` (`meter session --json`), `corlecti-meter/sessions@1` (`meter query --by session --json`, types only) and `corlecti-meter/waiting@1` (`meter waiting --json`), with JSON schemas | `PERIOD_SCHEMA` in `src/contract/period.ts`, `buildStatus` in `src/contract/status.ts` |
| `src/tables/` | the destination-neutral table layer: column specs, rows, the rows of one snapshot, and the pure plan against a ledger; no SQL, no network | `usageRows` in `src/tables/tables.ts`, `collectTables` in `src/tables/table-collect.ts`, `planSlot` in `src/tables/table-plan.ts` |
| `src/sinks/` | one folder per destination; one `Sink` per kind of publish target, picked by `sinkFor` in `src/cli/publish.ts` (`switch (target.kind)`). `corlecti-map`: the text blocks, then the data tables. `file`: the same table rows as `<slot>.jsonl` and `<slot>.csv` plus `manifest.json` in a local folder, no key and no network | `Sink` in `src/sinks/types.ts`; `createMapTargetSink` in `src/sinks/corlecti-map/sink.ts` over `createMapSink` (the text blocks: Summary, the months, Activity) in `src/sinks/corlecti-map/publish.ts` and the data tables' runner `table-publish.ts` (`runTables`, the per-row ledger `table_ledger`), `datasets.ts` (the client of the table tools); `createFileSink` in `src/sinks/file/index.ts` |
| `src/sinks/dashboard/` | the local destination: `meter dashboard` renders one offline HTML page (its only link is the family footer line to `https://corlecti.com`) from the same table rows the Map board gets. Two shells, one renderer: `buildLocalData` in `local.ts` takes the rows from `collectTables` (the publisher's own path), `model()` in `web/model.ts` turns rows into a `PageInput`, `renderPage()` in `web/page.ts` draws the panels of `web/panels.ts` into one `<section data-panel>` each (the week chart, `web/week.ts`, draws one week of the weekly limit as steps; its compare week, even-pace line, projection at the average pace so far and its red are view geometry over the published cells, the same in both shells, and add no figure to the board; `sentence` in `src/sinks/dashboard/web/sentence.ts` turns the same projection into the sentence at the top, or says why there is none; what may be said, by the page, the menu, `status.json` and the notification alike, is `forecastOf` in `src/rules/forecast.ts`, [measured](forecast.md)), and `localPage()` wraps that in the head and one inline script (the artifact shell wraps the same renderer in the viewer's browser). `web/` is browser-safe: it imports only `./name.js` and the shared `../../../rules/name.js` by name, uses no Node module and no `require`, and declares each top-level name once across its files; `bundle.ts` (`bundleSource`) reads the compiled `web/*.js` and the rules they import, refuses a file that breaks those rules, orders them by their imports and wraps them as one IIFE that sets `globalThis.MeterDashboard`, so the page and the artifact run one script with no bundler and no generated file. The script is `bundle` + `MeterDashboard.interact(document, …)` and its sha256 is the only script the page's CSP allows. The HTML holds what the page opens with; every other day, period, project page, drawing and tooltip is made on demand by the same renderers (`pageViews` in `src/sinks/dashboard/web/views.ts`), from the rows that the local page carries packed by column in a data element that runs nothing (`packData` in `src/sinks/dashboard/web/pack.ts`), or from the board's rows in the artifact. `bring` in `interact.ts` is the one place that writes such a part into the page. The script shows and hides parts, writes relative times from the absolute ones in the HTML, keeps the view in the URL hash, and in `localStorage` what the View menu chose: the figures of the day tooltip, the columns of the tables, and the panels (one `meter.panel.<id>` key each, `web/prefs.ts`). The five periods (`pagePeriods` in `src/sinks/dashboard/web/periods.ts`) drive the table, the details and the marked bars. A figure is one entry of `FIGURES` in `src/sinks/dashboard/web/columns.ts`: the tooltip, the tables, the details, the chart's switch and the menu read that list. DM Sans and JetBrains Mono (`fonts/`, OFL-1.1) are embedded in both shells by `scripts/embed-fonts.mjs`. A pure render with no publish state, so it does not implement `Sink`. The comparisons of a day (change against the previous day, 7-day average trend, change against the 30-day average, month so far) are derived by `dayContext` in `web/view.ts` | `localPage` and `buildLocalData` in `src/sinks/dashboard/local.ts`, `bundleSource` in `src/sinks/dashboard/bundle.ts`, `interact` in `src/sinks/dashboard/web/interact.ts`, `dashboardCommand` in `src/cli/dashboard.ts` |
| `src/rules/` | each rule that the page, the menu and the Node side share, once: days and their words, a reset and a window that is over, points given back, an old reading, the running week and what may be said of it, the words of a 5-hour window and of a rhythm. Pure: no clock, no I/O, no `node:`; a file imports only its neighbours | `forecastOf` in `src/rules/forecast.ts`, `weekForecast` in `src/rules/week.ts`, `sameReset` in `src/rules/reset.ts`, `carriedAt` in `src/rules/curve.ts` |
| `src/menu/` | the menu bar's program, run by the JavaScript of macOS (nothing newer than ES2021): `menuSource` in `src/sinks/dashboard/bundle.ts` joins the compiled files with the rules they import, and install puts the result into the plugin | `run` and `menu` in `src/menu/menu.ts` |
| `src/secrets/` | the Map key: Keychain and environment; Claude Code's sign-in, read-only (config `limits`) | `readKey` and `deleteKey` in `src/secrets/index.ts`, `readClaudeCodeToken` in the same file |
| `src/statusline/` | the status-line entry `dist/statusline.js`: stdin -> the spool beside the store; imports only `node:fs` and `node:path` (and `node:child_process` inside `--chain`), never the store or the config; `command.ts` is the installed command | `runStatusLine` in `src/statusline/run.ts`, `readReadings` in `src/statusline/capture.ts`, `spoolDir` in `src/statusline/spool.ts`, `parseOurCommand` in `src/statusline/command.ts` |
| `src/hook/` | what Claude Code runs at a hook, `dist/hook.js`: a session is done, has stopped or asks; the quick look (`gate.ts`, `node:fs` and `node:path` alone), then the noise rules and the notice; it writes only the memory of what was said | `gate` in `src/hook/gate.ts`, `runHook` in `src/hook/run.ts` |
| `src/service/` | the launchd job, the app copy, the plugin, install and uninstall; `statusline.ts` changes `statusLine` of Claude Code's settings, `hooks.ts` our own elements of its `hooks` | `installPlan` in `src/service/plan.ts`, `runInstall` in `src/service/install.ts`, `runUninstall` in `src/service/uninstall.ts`, `runStatusLineInstall` in `src/service/statusline.ts`, `runHooksInstall` in `src/service/hooks.ts` |
| `src/config/` | the config file: schema, loading, four writers (the project lists, the `menuBar` key, `limits.statusLine.previous`, and one checked edit for every other command) | `loadConfig` in `src/config/index.ts`, `applyFile` in `src/config/schema.ts`, `changeTargetProjects`, `changeMenuBar`, `changeStatusLinePrevious` and `changeConfigFile` in `src/config/write.ts` |
| `src/cli/` | thin commands: parse arguments, call a module, print | `commands` and `main` in `src/cli/index.ts` |
| `swiftbar/` | the shell part of the menu bar plugin, with a placeholder for the program of `src/menu/` (`renderPlugin` in `src/service/plugin.ts` fills it); it reads `status.json` and starts no program of the meter on a refresh | `swiftbar/corlecti-meter.1m.sh` |

Imports between the folders of `src/` today (what each folder imports from another one):

| Folder | Imports from |
|---|---|
| `store` | `rules` |
| `sources` | `rollup` (types and a constant), `secrets` (types), `store` |
| `pricing` | `rules`, `store` |
| `contract` | `pricing`, `store` (types and constants) |
| `rollup` | `config`, `contract`, `pricing`, `rules`, `store` |
| `tables` | `config`, `contract`, `rollup`, `rules`, `store` (types, the reader, the ledger types) |
| `sinks` | `config`, `contract`, `pricing`, `rollup`, `rules`, `store` (the reader), `tables` |
| `secrets` | `config` |
| `statusline` | none |
| `hook` | `cli` (the display name of a project, the trouble a notice is remembered by), `config`, `contract`, `rollup`, `secrets` (types), `service`, `sources`, `store` |
| `service` | `config`, `rollup` (types), `secrets`, `sinks` (the script joiner), `sources` (the remote copies' folder), `statusline`, `store` (the lock) |
| `rules` | `contract` (types) |
| `menu` | `rules` |
| `cli` | every folder above but `menu` |

## Where each number comes from

Every figure on screen, in `status.json` and on a board comes from `rollup()` in `src/rollup/rollup.ts`. The read path is the same for every command:

1. `readSnapshot` in `src/rollup/read.ts` reads sessions, rows, the requests per quarter hour and 429 events from the store (the sums come from the summary `usage_quarters`, kept with the requests: [data-model.md](data-model.md#the-summary)), after `assertPricingCurrent` has checked the price version.
2. `rollupInputs` in `src/rollup/read.ts` calibrates and allocates the cost of every session (the cost-state of Claude Code, spread over days and projects in proportion to list-price cost; a cost-state below half of the session's logged list-price cost is partial and is ignored).
3. `rollup` builds the period object; costs are rounded to cents once, inside each local day, by largest remainder (`largestRemainder` in `src/rollup/cents.ts`); a longer period adds up the cents of its days, so rows, days and totals reconcile, and the menu bar, the dashboard and the data tables show the same cost for the same days.

`periodObject` in `src/rollup/read.ts` runs all three for one `--period`. `meter query`, `meter report`, `meter status` and the publish path (`collectPeriods` in `src/sinks/corlecti-map/collect.ts`) read the same way, which is why a day costs the same in every object.

Prices live in `pricing/anthropic.json`; `scripts/embed-pricing.mjs` writes them into `src/pricing/table.ts`, so `dist/` is self-contained. A model has one price, or a list of them, each later one with `from`, the UTC quarter hour it holds from. Every figure prices a token at the price of its own time: a read that folds the time away divides its sums where a price changes (`changes` of `readUse` in `src/store/summary.ts`), and `costLogged` in `src/pricing/cost.ts` prices each side before any share is taken. The agent doc `docs/how-agents-read-the-map.md` is embedded the same way by `scripts/embed-agent-doc.mjs` into `src/sinks/corlecti-map/agent-doc.ts`; edit the Markdown, run the script, commit both.

## Runs and locks

| Command | Takes the instance lock | Writes |
|---|---|---|
| `meter ingest`, `meter sync`, `meter publish`, `meter reprice` | yes (a dry run takes none) | the store, the board, `status.json` as the command says |
| `meter projects <target> add\|remove` | yes, waits up to 2 s | the config file, through `changeTargetProjects`; `config.json.bak` holds the file as it was before |
| `meter projects --group\|--ungroup` | yes, waits up to 2 s (a dry run takes none) | the config file, through `changeConfigFile`: `groups` and the target lists, in one write planned by `src/cli/groups.ts`; `config.json.bak` holds the file as it was before |
| `meter menubar <verb> ...` | yes, waits up to 60 s (a dry run takes none) | the config file, through `changeMenuBar`; a missing file is created only at the default path, an explicit missing `--config` is refused; `config.json.bak` holds the file as it was before |
| `meter dashboard` | no; with `--refresh` as `meter sync --no-publish` | `dashboard.html` next to `status.json` (or `--out`); with `--open` first the mark on the page that is there (`page-state.ts`), then the new page; with `--artifact <dir>` the artifact shell, `index.html` and `capabilities.json` in `<dir>`, no store read; a dry run writes nothing |
| `meter setup` | for each file it changes, up to 60 s; not while it asks | after the one yes, what its list names: `src/cli/setup-apply.ts` runs `runInstall`, `runStatusLineInstall`, `raiseKeepChats` and `changeConfigFile`, the background job last |
| `meter restore` | yes, after its question; a held one is not waited for (a dry run takes none) | the store: a proven copy takes its place, the files that were there are renamed (`putBack` in `src/store/restore.ts`) |
| `meter query`, `meter report`, `meter projects` (list, `--roots`), `meter doctor` | no | nothing |

The lock is a file `meter.lock` in `lockDir` (`INSTANCE_LOCK` in `src/store/lock.ts`), written atomically and judged stale by PID and boot time. A held lock makes a writing command exit 1 with `another meter run is in progress`.

## State on disk

| What | Default path | Key |
|---|---|---|
| store | `~/Library/Application Support/corlecti-meter/meter.db` | `dbPath`, `METER_DB` |
| copies of the store | `~/Library/Application Support/corlecti-meter/backups/` (beside the store): the newest two weekly ones and one from before the last change of format, each as large as the store was when it was made | `dbPath` |
| copies of remotes | `~/Library/Application Support/corlecti-meter/remotes/<label>/` (beside the store) | `remotes`, `dbPath` |
| status file | `~/Library/Application Support/corlecti-meter/status.json` | `statusPath`, `METER_STATUS` |
| dashboard page | `~/Library/Application Support/corlecti-meter/dashboard.html` | `--out` |
| app copy | `~/Library/Application Support/corlecti-meter/app` | `appDir`, `METER_APP_DIR` |
| lock | `~/Library/Application Support/corlecti-meter/meter.lock` | `lockDir`, `METER_LOCK_DIR` |
| config | `~/.config/corlecti-meter/config.json` | `--config` |
| logs of the job | `~/Library/Logs/corlecti-meter/` | |

These live outside `~/Documents` because macOS keeps a background job from reading there. Precedence: flag, then environment, then config file, then default (`loadConfig` in `src/config/index.ts`). `--db <path>` also moves `status.json` beside the database.

## Commands

`commands` in `src/cli/index.ts` is the registry: one line per command, each with its own `flags`. Global flags `--db`, `--config`, `--json`, `--dry-run`. Exit codes: 0 ok, 1 failure while working, 2 bad usage or bad config. A command that has no JSON form refuses `--json` (`JSON_UNSUPPORTED`). `install`, `uninstall` and `dashboard` are built with an injected `exec`; only the registration in `src/cli/index.ts` passes the real runner (`realExec` in `src/service/exec.ts`), so a test cannot start `launchctl` by forgetting an argument.

## Extending

| To | Read |
|---|---|
| read the logs of another tool | [add-a-source.md](add-a-source.md) |
| publish somewhere else (a new `kind` of target: open an issue first, then a `case` in `sinkFor`), or lay a board out differently | [add-a-sink.md](add-a-sink.md), [change-the-map-layout.md](change-the-map-layout.md) |
| export the tables to a local folder | a `file` target: [configuration.md](configuration.md#publish-targets) |
| understand the tables | [data-model.md](data-model.md) |
| parse a record | [contract-period-v1.md](contract-period-v1.md) |
