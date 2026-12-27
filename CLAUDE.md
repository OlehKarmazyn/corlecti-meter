# Corlecti Meter — project law

An open-source macOS tool: it reads the local logs of AI coding assistants (Claude Code first), keeps a durable local
SQLite store of usage facts, shows API-equivalent spend in the menu bar and publishes period records to a Corlecti Map board
over MCP. npm: `corlecti-meter`; source: `https://github.com/OlehKarmazyn/corlecti-meter`. Recipes: the skill
`.claude/skills/meter-dev/SKILL.md`.

## Language
Code, comments, docs, commits: English. No internal tracking ids in comments or docs: say what a rule is.

## Principles (binding, in priority order — the left one wins a conflict)
**Fail-Closed** · **SSOT** · **KISS** · **YAGNI** · **AHA** · **SOLID** · **SoC / dependencies point inward**
· **POLA** · **Reversibility**.
They bind new and changed code inside a task's scope only — never a licence to refactor neighbours.
**Tests are DAMP, not DRY**: literals inline, one behaviour per test, readable top to bottom; a deliberate
duplicate stays; no abstraction "for later".

Here:
- *Fail-Closed*: no key → publish refuses; unknown model → `unpriced_tokens`, never $0; a contract version
  the renderer does not know → refuse; a parse error in one line skips that line and counts it, never the file.
- *SSOT*: the store is the only truth; every number on screen, in `status.json` and on the map comes from
  `rollup()`; prices live in `pricing/*.json`; the contract shape lives in `src/contract/` and its JSON schema.
- *SoC / inward*: `sources/` → `store/` ← `rollup/` ← `tables/` ← `sinks/`, `cli/`; all of them and `menu/` may use `rules/`,
  which uses nobody. A source never knows a sink; the rollup never knows HTTP or SQL strings outside `store/`.
- *POLA*: `--dry-run` on every writing command; the menu bar label says `≈ … API`, never "spent".
- *Reversibility*: additive schema evolution; `meter uninstall` removes everything it installed; the board is
  user data and is never deleted by the tool.

## Structure
```
src/cli/        commands (thin: parse → call a module → print); bins `corlecti-meter` and `meter`
src/hook/       Claude Code's hooks (entry `src/hook.ts`): noise rules, notice
src/config/     config schema + loading (JSON, camelCase, ~/.config/corlecti-meter/config.json)
src/store/      SQLite (node:sqlite) — the only place with SQL; `lock.ts`; one query file per area
src/sources/    one folder per tool; `types.ts` is the Source interface
src/pricing/    cost functions
src/rollup/     pure aggregation → contract objects
src/contract/   TypeScript types + JSON schema for `corlecti-meter/period@1`
src/tables/     table specs, rows, pure plan; no SQL, no network
src/sinks/      one folder per destination; `types.ts` is the Sink interface
src/rules/      shared rules: pure, no clock, no I/O, no `node:`
src/menu/       the menu bar's program, built into the plugin
src/secrets/    Keychain / env: the only module that touches the key
src/service/    launchd, install/uninstall, Claude Code's settings
src/statusline/ status-line entry `dist/statusline.js` (node:fs/node:path only): stdin limits -> spool
swiftbar/       the menu-bar plugin's shell part
skills/         user skills: npm package and Claude Code plugin
.claude-plugin/ marketplace listing of `skills/.claude-plugin/plugin.json`
pricing/        price tables (JSON, versioned)
fonts/          dashboard typefaces (woff2, OFL-1.1), embedded by `scripts/embed-fonts.mjs`
tests/          node:test, fixtures/
docs/           for humans and agents
scripts/        maintenance, never shipped
.githooks/      pre-commit privacy check (git config core.hooksPath .githooks)
.github/        CI, release (public repository only), issue forms, Dependabot
.claude/skills/meter-dev/  contributor skill
```

## Runtime
Node 22 (`node:sqlite`, built-in `fetch`), TypeScript. **Zero runtime dependencies.** Dev deps: `typescript`,
`@types/node`, `@biomejs/biome`. Run node with `--disable-warning=ExperimentalWarning`.

## Commands (the gate)
`npm run gate` = `build`, `lint`, `test` (between steps `npm run test:light`, without the heaviest files). Then
`scripts/check-docs.sh` (docs against the tree) and `scripts/pack-smoke.sh` (the package installs and runs).

## Security
- The Map key is read from the login Keychain (`corlecti-meter` service) or `CORLECTI_MAP_KEY`; never
  written to a file, a log, an error message, `status.json` or a test fixture. Tests use `mmap_test_…` fakes.
- Nothing leaves the machine except the rendered period blocks: counts, costs, model ids, project display
  names; per local day, requests per clock hour, sessions started and prompts per project and per model (the
  hour profile, `Requests by hour`, and the session count go only to a target that publishes all projects; prompts reach a
  project-list target folded; each is switchable per target by `tables`); with `limits.publish` (default off), only to an all-projects target, the weekly plan-limit
  percentages, `last_reading_at` and `first_reading_at` (to the minute), the compare figures (`delta_pct`, `pace_pct`,
  `staleness_h`), the grant figures (`level_pct`, `granted_pct`: a week's end level, points given back), the plan (typed `limits.plan`, else Anthropic's name, else the raw tier) and its origin
  (`plan_origin`: `claude_code` or `user`), the current limit windows (`Plan limits now`, scoped `seven_day_<scope>` too: percentages, reset and reading times
  to the minute and a closed word for why the figures are not current), the curve of the 8 newest weeks (`Plan limit by hour
  of week`: the highest reading per hour of the week that has one, the points given back in it, and that hour's start; never a carried hour), and only with
  `limits.oauthUsage` as well, their split by product and the cost per 1%. The `source` of a reading is never published. No prompt text, no file paths, no branch names. The
  one other request: with `limits.oauthUsage` on (default off), at most one `GET https://api.anthropic.com/api/oauth/usage` per
  sync and per 10 minutes (4 in the last quarter hour before the weekly reset; a fixed URL, not config; sent once more
  when the first got no answer) carrying Claude Code's
  token; it sends no data.
- A setting the installed copy does not know (a newer config) stops every request of the background job, never its reading.
  A released key never gets a new kind of value, which would stop an older copy: a new meaning is a new key.
- What is known of single sessions stays on this Mac. The store keeps which session started which (`started_by`: `parentSessionId`, `via`), and the local
  page carries whole session ids. `meter window`, `query --by session` and `meter session` read session titles from the transcripts, which can hold the person's words: they print them (in `--json` only with
  `--titles`) and store them nowhere; the page has none. Of the calls `meter session` prints no text but the first line of a command with `--commands` (never in `--json`).
  `status.json` says which project's session waits, for what kind of thing and since when, without its id. None of it is on a board or artifact page.
- Who waits (`src/sources/claude-code/live.ts`): of `~/.claude/sessions/<pid>.json` (digit names only: the `.key` files beside them hold a token, never opened) only
  `pid`, `procStart`, `pidDomain`, `sessionId`, `startedAt`, `sessionSince`, `status`, `statusUpdatedAt` are taken, of `agent-<id>.meta.json` only `toolUseId`, `parentAgentId`, `finished`; of the
  transcripts ids, times and kinds. No command, path, title or description leaves it. `meter waiting`, `status` and `sync` start `ps` and `sysctl -n kern.waketime`, also with `--dry-run`.
- Plan limits are read locally by default (`limits.enabled`, default on): the status-line spool
  `spool/limits-*.jsonl` beside the store (renamed, read, deleted by `meter sync`/`meter limits`; only time, window,
  percentage and reset are kept) and readings typed with `meter limits record`; no request, no Keychain read.
- Of a git remote the store keeps `scheme://host/path` or `host:path` without user, password, query or fragment, else nothing, and no
  raw usage object. A copy made before format 11 holds both as they were until the person removes it; no run does.
- HTTPS only; Map server URL: config, default `https://map.corlecti.com/api/mcp`.
- Store, config, `status.json` and the installed copy of the app live outside `~/Documents` (macOS privacy blocks a
  launchd job there): `~/Library/Application Support/corlecti-meter/`.
- The store is copied to `backups/` beside it (`src/store/backup.ts`, 0600): weekly by a full `sync`, and before any change of its format, or the format stays. Only a proven copy that holds no less
  replaces an older one of the same history; a store that is gone while copies exist is refused, never remade; only a person's `meter restore` puts one back (`src/store/restore.ts`: the lock, a proven copy, one yes; old files are moved aside, never deleted).
- Every writing command has `--dry-run` (`ingest`, `status`, `reprice`, `publish`, `sync`, `map init`,
  `setup`, `install`, `uninstall`, `dashboard`, `limits`, `limits record`, `notify test`, `restore`, `statusline|hooks install|uninstall`).
- `meter setup` changes nothing before one yes (end of input is never one; `--yes` needs every answer as a flag).
- Three keys of Claude Code's user `settings.json` are written, one at a time, every other byte kept, a backup beside it, a link or a
  git work tree refused: `statusLine`, `cleanupPeriodDays` (by `setup` alone, never shortened, left by `uninstall`; also read from
  the managed settings file) and Meter's own elements of `hooks`.
- The hook (`dist/hook.js`: nothing on stdout, exit 0) speaks with `notify.sessionDone` or `.sessionAsks` on (default off). Of stdin it
  takes the event, session id, notification type, `agent_id`, error code, `type`/`status` of `background_tasks`, count of
  `session_crons`; reads that session and `preferredNotifChannel`; starts `ps`, `defaults`, `lsappinfo`, `ioreg`, `open`, `tmux`; keeps ids, times and where a click leads
  (app id, project folder or terminal address; newest 100, 14 days: docs/security.md).
- `meter doctor` and `setup`'s first look write nothing, make no database (SQLite may mark a reader in `-shm`). They start `launchctl print`, `defaults read
  com.ameba.SwiftBar PluginDirectory`, `pgrep` for SwiftBar and `git --version` (`xcode-select -p` first when it is the git of macOS); with `--dry-run` none. `ingest` and `sync` ask `xcode-select -p` once before the git of macOS (`src/sources/git-tools.ts`).
- Notices before a limit runs out, when a used-up one is back (`limits.notify.*`), about a session that waits long or whose cache expires (`notify.*`; needs no limits), default off: shown by a real `sync`, once each (a sample by `setup`, `install`, the menu or `notify test`), sent nowhere. They
  go through Meter's own applet (`<appDir>/Corlecti Meter.app`, `install` makes it: `cp`, `osacompile`, `plutil`, `codesign`; fixed bundle id), else through
  `swiftbar://notify` (after `pgrep`, that `defaults read`) or `osascript`. Of a limit: percentages and times; of a session: the project's display name, what happened, times, the app's name, cache tokens and price. Never a path, a command, a title or a session id. SwiftBar is
  never started.
- Claude Code's sign-in (config `limits.oauthUsage`) is only read from its Keychain item `Claude Code-credentials`; never
  written or refreshed, and its token is never in a file, a log, an error, `status.json` or a test fixture.
- With `limits.enabled` and no typed `limits.plan`, `~/.claude.json` is only read, for the two fields `oauthAccount.organizationRateLimitTier` and `.planDisplayName`
  (the plan); the email, names and ids beside it are never read into the store, a log, an error, `status.json` or a fixture.

## Data facts
Transcript `output_tokens` are placeholders until the last copy of a request (keep the max per field); `cost-state` is
the complete session figure; project identity = the git common dir resolved at ingest; no byte cursors (4 GB parse in 11 s). Sums are read from `usage_quarters` (session, quarter hour of UTC), built again in the
transaction that writes the requests; `requests` is a view over `request_rows`.
