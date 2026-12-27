---
name: meter-dev
description: >
  Contributor skill for Corlecti Meter (the macOS meter that reads Claude Code logs into a local SQLite store, shows
  API-equivalent cost and plan limits, and publishes daily tables to a Corlecti Map board or a local folder). Load it
  before changing code in this repository: it routes a change to its file and has the recipes to add a source, a sink,
  a table column or a dashboard panel, to run the demo store, and to pass the gate.
---

# Corlecti Meter — contributor skill

Read `CLAUDE.md` first: the principles in priority order, the structure, the security rules and the gate. This file only
routes and gives recipes; it restates none of the law. Placeholders: `<tool>` a source, `<kind>` a destination, `<slot>`
a table, `<column>` a column, `<panel>` a dashboard section.

## Routing table — "I need to change X -> file Y"

Every directory of the Structure in `CLAUDE.md` has a row; `scripts/check-docs.sh` fails when one is missing.

| I need to change | File |
|---|---|
| a command, a flag, an exit code | `src/cli/index.ts` registers (`commands`), `src/cli/<name>.ts` runs; `src/cli.ts` is only the entry |
| the config file, a key | `src/config/schema.ts`, `src/config/index.ts`, `src/config/write.ts`, `src/config/settings.ts`; reference `docs/configuration.md` |
| the store: a table, a query, the lock | `src/store/` (the only place with SQL), `src/store/schema.ts`, `src/store/lock.ts` |
| how one tool's logs are read | `src/sources/types.ts`, `src/sources/ingest.ts`, `src/sources/claude-code/` (recipe 1; a changed log format: recipe 7) |
| a price or a cost rule | `pricing/anthropic.json`, then `node scripts/embed-pricing.mjs`; `src/pricing/cost.ts` |
| the look of the dashboard | the colour tokens in `src/sinks/dashboard/web/style.ts` (held to WCAG by `tests/sinks/contrast.test.ts`); the typefaces in `fonts/`, then `node scripts/embed-fonts.mjs` |
| a number on screen, in `status.json` or on a board | `src/rollup/rollup.ts` (`rollup` is the one source of figures) |
| the shape of a record | `src/contract/period.ts` and its schema `src/contract/period.v1.schema.json`; page `docs/contract-period-v1.md` |
| a table: columns, rows, the plan of a publish | `src/tables/tables.ts`, `src/tables/table-collect.ts`, `src/tables/table-plan.ts` (recipe 3) |
| a destination | `src/sinks/types.ts`, `src/sinks/file/`, `src/sinks/corlecti-map/` (recipe 2) |
| the dashboard (local page and claude.ai artifact: one renderer) | `src/sinks/dashboard/web/` (`panels.ts`, `model.ts`, `needs.ts`), `src/sinks/dashboard/local.ts`, `src/sinks/dashboard/artifact.ts` (recipe 4) |
| the Map key or the Claude Code sign-in | `src/secrets/index.ts`, the only module that touches them |
| `meter setup`, `meter doctor`, their checks | `src/cli/checks.ts`, `src/cli/facts.ts`, `src/cli/setup-plan.ts` (what the list says), `src/cli/setup-apply.ts` (what is done) |
| Claude Code's settings file | `src/service/claude-settings.ts`, the only writer; `src/service/keep-chats.ts` |
| the launchd job, install, uninstall | `src/service/` (`install.ts`, `uninstall.ts`, `plist.ts`, `plugin.ts`) |
| what is said of the running week (page, menu, `status.json`, notice), a dated offer that changes what use counts for | `src/rules/forecast.ts` (`forecastOf`, `forecastWords`, `LIMIT_RATES`); then `npm run build && node scripts/forecast-replay.mjs` and the tables of `docs/forecast.md` |
| the notices: a limit runs out or is back, a session waits, its cache expires | what is due and its words `src/rollup/notices.ts` (`waiting.ts`, `cache.ts`, `limits-back.ts`), how it is shown `src/service/notify.ts`, the app with the icon `src/service/notifier.ts` (icon: `node scripts/embed-notifier-icon.mjs`), the memory `src/store/notices.ts`, the stage and `meter notify test` `src/cli/notify.ts` |
| the status line | `src/statusline/` (static imports `node:fs` and `node:path` only), `src/service/statusline.ts`, `src/cli/statusline.ts` |
| the notices about a session (Claude Code's hooks) | `src/hook.ts`, `src/hook/`, words in `src/rollup/notices.ts`, tests `tests/hook/` |
| the menu bar | `src/menu/` (its program, TypeScript; nothing newer than ES2021), `swiftbar/corlecti-meter.1m.sh` (the shell part; `src/service/plugin.ts` puts the program in) |
| a rule the page, the menu and the Node side share (limits, resets, days) | `src/rules/`: pure, no clock, no I/O, a file imports only its neighbours; tests `tests/rules/` |
| the skills users run, the Claude Code plugin | `skills/setup/SKILL.md`, `skills/doctor/SKILL.md`, `skills/ask/SKILL.md` (its page `skills/ask/page.html` gets only the fields that `skills/ask/fill.mjs` lists; test `tests/docs/ask-page.test.ts`); `skills/.claude-plugin/plugin.json` (its version is the one of `package.json`), `.claude-plugin/marketplace.json`; test `tests/docs/plugin.test.ts` |
| a test, a fixture, a fake | `tests/<module>/`, synthetic fixtures under `tests/fixtures/`; the fake board `tests/sinks/fake-map.ts` |
| a page for humans or agents | `docs/`; a privacy sentence needs a claim row in `docs/security.md` |
| a maintenance script, the pre-commit hook | `scripts/run-tests.mjs` (what `npm test` runs node --test through), `scripts/check-docs.sh`, `scripts/pack-smoke.sh`, `scripts/privacy-check.sh` (run by CI and by `.githooks/pre-commit`), `scripts/export-public.sh` (the maintainer's release export), `scripts/demo-store.mjs`, `scripts/clips.mjs` (the moving pictures of the README), `scripts/media.mjs` (its setup clip, and pictures of the page), `scripts/embed-pricing.mjs`, `scripts/embed-agent-doc.mjs`, `scripts/embed-notifier-icon.mjs` |
| CI, release, issue forms | `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/ISSUE_TEMPLATE/` |
| this skill | `.claude/skills/meter-dev/SKILL.md` |

## Recipe 1 — add a source (`<tool>`)

1. Read `docs/add-a-source.md` (the rules for the rows). The interface is `Source` in `src/sources/types.ts`; the model is
   `src/sources/claude-code/index.ts`.
2. Create `src/sources/<tool>/index.ts` with a factory that returns a `Source` (`discover`, `parse`).
3. A synthetic fixture under `tests/fixtures/<tool>/`, never a copy of a real log.
4. Red first: `tests/sources/<tool>.test.ts` runs `runIngest` (in `src/sources/ingest.ts`) on a temp store and asserts the
   summary and one row as literals.
5. Register it in the five places that build the Claude Code source (`docs/add-a-source.md`, step 4). A new config key is a
   design change: open an issue first.
6. Update `docs/add-a-source.md`, `docs/architecture.md` and `docs/data-model.md` in the same change.

## Recipe 2 — add a sink (`<kind>`)

1. Read `docs/add-a-sink.md`. The interface is `src/sinks/types.ts`; the smallest model is `createFileSink` in
   `src/sinks/file/index.ts`.
2. Rows come only through the table layer (`TABLE_SPECS` in `src/tables/tables.ts`), so every destination gets the same rows.
3. Wire it as a case of `sinkFor` in `src/cli/publish.ts`; a new kind of target extends `TARGET_KINDS` in
   `src/config/schema.ts` (open an issue first).
4. Tests with an injected `fetch` on the pattern of `tests/sinks/fake-map.ts`: the right destination, the key on no body,
   `--dry-run` sends no write.

## Recipe 3 — add a table column (`<slot>`, `<column>`)

1. A column of a published table is a one-way door: add a new, nullable, trailing `<column>` to the `<slot>` spec in
   `TABLE_SPECS` in `src/tables/tables.ts`, and its value in the row builder; never drop, retype or rename one.
2. Update the frozen specs in `tests/sinks/tables.test.ts`.
3. Regenerate the schema as `docs/artifact/README.md` § The schema file says, and commit `docs/artifact/tables.schema.json`;
   `tests/cli/tables-schema.test.ts` fails until you do.
4. If the meaning of a field changed for an agent reading the board, edit `docs/how-agents-read-the-map.md`, run
   `node scripts/embed-agent-doc.mjs` and commit both (`docs/change-the-map-layout.md`).

## Recipe 4 — add a dashboard panel (`<panel>`)

1. The page is a registry: `PANELS` in `src/sinks/dashboard/web/panels.ts`. Add `<panel>` to its ids, a spec with its
   `needs` (the slots it reads) and a render function. A panel reads only the page input, never another panel.
2. A slot a panel needs that the board lacks: add it to `NEEDS` in `src/sinks/dashboard/web/needs.ts` (and recipe 3 first
   for a new column). A figure is published, never computed in the page.
3. The web files run in a browser: no `node:` import, imports are `./name.js`, every top-level name is unique across
   `src/sinks/dashboard/web/`, and text from the board goes through `esc()`.
4. A new figure of a day is no panel: it is one entry of `FIGURES` in `src/sinks/dashboard/web/columns.ts`, and the tooltip,
   the tables, the details, the chart's switch and the View menu take it from there.
5. A block per day, per project or per period is made on demand: add it to `pageViews` in `src/sinks/dashboard/web/views.ts`,
   so that a year of history stays a small file.
6. Tests: `tests/sinks/panels.test.ts` (the panel hides without its slot), `tests/sinks/bundle.test.ts`, and
   `tests/sinks/dashboard-parity.test.ts` keeps the local page and the artifact equal.
7. Look at it with the demo store (next recipe) at desktop width.

## Recipe 5 — the demo store

```sh
npm run build && node scripts/demo-store.mjs <dir>
```

It writes a synthetic `meter.db` and `config.json` into an empty `<dir>` and prints the `node dist/cli.js dashboard` line
that renders the page from them (with `METER_NOW` fixed). Open the page in a browser, or take a headless screenshot.
`--rich` writes a year of made-up work instead; `node scripts/media.mjs --out <dir> page day` draws the page from it. The top
of the README is drawn by `scripts/clips.mjs`: when a word or a place on the limits card, the projects, the details or the bars
changes, change it there too (`CONTRIBUTING.md`, The pictures).
`--poor` writes what a Mac that gives little has (a few days, no plan name, a fork, a model without a price); with
`--unpriced` as well, the same store before its first `meter reprice`. Look at a change there too.

## Recipe 6 — a new model or a price change

1. Take the row from https://platform.claude.com/docs/en/about-claude/pricing (input, output, cache hits, both cache writes) and
   put it into `pricing/anthropic.json` under the id without a date or a `[1m]` suffix (`normaliseModel` drops both). A new model
   is one object. A price that changed is not overwritten: the model becomes a list, the old object first and the new one after
   it with `"from": "YYYY-MM-DDTHH:mm"`, the UTC quarter hour the change holds from; each later one is later still. Overwrite a
   price only when it was wrong from the start. Set `version` and the date in `source` to today. Never guess a price or a date:
   a model without a row is counted as unpriced, not as $0.
2. `node scripts/embed-pricing.mjs` (it refuses another shape), and a literal test per price in `tests/pricing/cost.test.ts`. The
   gate names the pins that hold the version, the number of models and the hash of the `Pricing & basis` block.
3. A table that changes no figure of a store reaches it at its next ingest (`ensurePricingVersion`): new models, and a price
   from a time after its newest request of that model. Every other change recosts history, so that user has to run `meter reprice` (and
   `meter reprice --publish` for a board): say so in `CHANGELOG.md`. A `from` is the day the price really changed, also when
   that means a reprice.

## Recipe 7 — the log format changed

The sign: `meter doctor` and the menu say `Claude Code X logs only partly read`, or an issue does.

1. See what changed without showing a chat: print the key names of the records and how often each occurs, no values.
2. Synthetic fixture first: a line of the new shape in `tests/sources/claude-code.test.ts`, red, beside one of the old shape. Both stay
   readable: a history holds logs of many versions.
3. Fix `src/sources/claude-code/parse.ts`. A field it cannot find is still refused, never a 0.
4. A file with the same size and time is not parsed again, so the fixed parser would never see what the old one left out. Raise
   `PARSER_VERSION` in the same file: the next read then parses every log that is still there once more, and when it understands
   all of them the warning goes (`forgetNotUnderstood` in `src/store/sources.ts`). No step of the store is needed. Release soon:
   Claude Code deletes chats after 30 days by default.
5. Reading everything again is safe: `upsertRequests` merges a request into its row (each count keeps its maximum), events and prompts
   are `INSERT OR IGNORE`, a session keeps its greatest figure, `reconcileCopies` runs again. It does not repair a row that was stored
   wrong: a count that was too high, and a model or project already set, stay. That needs a statement of its own in `src/store/migrate.ts`.
6. Test it on a store that holds rows: after the second read the old rows are the same and the new ones are there.

## The gate

```sh
npm run gate && scripts/check-docs.sh && scripts/pack-smoke.sh
```

`npm run gate` is build, lint and tests (between the steps of a change `npm run test:light` leaves out the nine heaviest files); `scripts/check-docs.sh` needs `npm run build` first and checks every link, path,
command, flag, symbol and privacy claim of the docs; `scripts/pack-smoke.sh` packs, installs into a temp prefix and runs
`corlecti-meter --help` and `doctor`. `scripts/privacy-check.sh` refuses a tracked line with a home path, a private id or an
internal note (CI runs it; `git config core.hooksPath .githooks` runs it before each commit). For one test file: `npx --no-install tsc -p tests/tsconfig.json` then
`node --disable-warning=ExperimentalWarning --test build/test/tests/<dir>/<file>.test.js`. Use `npx --no-install` always.
