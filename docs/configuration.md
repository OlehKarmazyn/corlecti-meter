# Configuration

The meter works without a config file. Write one only to change a default below. The file is JSON with camelCase keys at `~/.config/corlecti-meter/config.json`; `--config <path>` reads another one (a path that is given and missing is an error, exit 2). The loader is `loadConfig` in `src/config/index.ts` and every key is named in `src/config/schema.ts`, the register of keys.

An unknown key, a value of the wrong type or a file that is not JSON is refused with exit 2, and the message names the key.

The background job, `Open dashboard` of the menu and `meter doctor` go on without a key or a word they do not know (`readLeniently` in `src/config/lenient.ts`). After an update the installed copy stays the old one until `meter install`, and it cannot tell what a key of the new version is for. So it leaves the key out, reads the logs, writes `status.json`, gives the notices it knows, and while the key is there it publishes nothing to any target and does not ask the usage endpoint. An unknown key of a `remotes` entry leaves that remote out. The menu says which key it is: run `meter install` after an update, or correct the typing error. A key they do know with a wrong value stops them too.

Precedence for a path: the flag `--db`, then the environment variable, then the config file, then the default. A path value is absolute or starts with `~/`. The defaults below live in `~/Library/Application Support/corlecti-meter/` (the "support folder"), outside `~/Documents`, because macOS keeps a background job out of `~/Documents`.

## Common changes

In the menu bar, or by a command in a terminal. Each key is described under [Keys](#keys).

| To change | In the menu bar | In a terminal |
|---|---|---|
| the figure in the menu bar title | `Menu bar ›` | `meter menubar title cost today` ([the words](#the-menu-bar)) |
| notifications before a limit runs out | `Settings › Notifications ›` | `meter config set limits.notify.fiveHour true`, `meter config set limits.notify.week true`, `meter config set limits.notify.speed true` |
| a notification when an agent has waited for long | `Settings › Notifications ›` | `meter config set notify.asleepMinutes 45`, and `null` for none |
| a notification when a session is done or waits for you | `Settings › Notifications ›`, once the hooks are there | `meter hooks install`, `meter config set notify.sessionDone true`, `meter config set notify.sessionAsks true` (`meter setup` offers all three) |
| a notification before the cache of a session expires, or when a used-up limit is back | `Settings › Notifications ›` | `meter config set notify.cacheExpires true`, `meter config set limits.notify.back true` |
| how fast the 5-hour limit has to burn for a notification | not there | `meter config set limits.notify.speedPoints 20` ([what the number does](#notifications)) |
| how often new logs are read | `Settings › Read new logs` | `meter config set service.intervalSeconds 300` |
| several folders shown as one project | not there | `meter projects --group shop '~/work/shop*'` |
| the price of your plan | not there | `meter config set planPriceUsd 200` |
| the time zone | not there | `meter config set timezone Europe/Berlin` |
| the computer name on boards | not there | `meter config set hostLabel laptop` |

## Keys

| key | type | default | what it does |
|---|---|---|---|
| `dbPath` | path | `<support folder>/meter.db` | the SQLite store. Environment `METER_DB`; the flag `--db <path>` beats both and also moves `status.json` beside the store (unless `METER_STATUS` is set). Its copies go to `backups/` beside it; there is no key for them |
| `statusPath` | path | `<support folder>/status.json` | the file the menu bar plugin reads; `meter status` and `meter sync` write it. Environment `METER_STATUS` |
| `appDir` | path | `<support folder>/app` | where `meter install` copies the build that the background job runs. Environment `METER_APP_DIR` |
| `lockDir` | path | the support folder | where the single-instance lock lives; `--db` moves the store and leaves the lock where it is. Environment `METER_LOCK_DIR` |
| `claudeDir` | path | `~/.claude` | the folder `meter ingest` reads: `projects/` (transcripts, subagents) and `history.jsonl`. `meter ingest --root <dir>` reads another folder for one run. `CLAUDE_CONFIG_DIR` is not followed, as the background job does not see it: with it set, name its folder here (`meter doctor` says so) |
| `timezone` | IANA zone name, for example `Europe/Berlin` | the zone pinned in the store at the first ingest, else the zone of the Mac | the zone that decides every day and every hour of every record. The order is this key, then the pinned zone, then the system zone; `meter doctor` prints the zone and where it came from |
| `hostLabel` | string without `/` | the computer name without `.local`, lower-cased | the `host` cell of every row that has one. It must be unique per board ([known limits](troubleshooting.md#known-limits-of-the-tables)). A target's own `hostLabel` beats it |
| `aliases` | object, project root to display name | `{}` | the display name of a project, keyed by its root (the git root path, or the transcript slug of a project whose folder is gone); a name holds no `/`. Without an alias the name is the last segment of the root. A change of the aliases rewrites every record once |
| `groups` | object, display name to a non-empty list of path prefixes | `{}` | one display name for every project root under a prefix, so a repository and all its worktrees show as one project with no entry per worktree. A prefix is a folder (`~/work/Map/app` names that folder and every folder under it, never `~/work/Map/app-x`) or, ending in `*`, a plain string prefix (`"~/work/Meter*"` also names `~/work/Meter-fix`); a project whose folder is gone matches by the most frequent folder its requests ran in. An exact `aliases` entry beats a group, and the longest matching prefix wins; one prefix in two groups is refused. A group name holds no `/` and is not `other`, `unknown` or `home`. A remote's roots match after its `pathMap`. A target that lists project names shows a grouped project only when it lists the group name: list the group name in `projects`. A group named like a name a list target already publishes widens that target to every member (publish says `shared by N roots`). A change of the groups rewrites every record once, as for `aliases`; the stored roots never change, so removing a group restores the old names. Change it with `meter projects`: `--roots` prints every stored root with its name, kind, group, 30-day cost and three most used folders (as `meter query --by folder` names them); `--group <name> '<prefix>'...` adds prefixes (quote one ending in `*`: zsh expands it) and gives a list target that lists every member the group name in their place, and refuses one that lists some of them or the group name already; `--ungroup <name> [<target>...]` removes the group and gives a target that lists it the member names back, once that target is named on the line. Both take `--dry-run` |
| `sources.claudeCode.enabled` | boolean | `true` | `false` makes `meter ingest` and `meter sync` read nothing, unless `--root` is given |
| `publish` | object, or a non-empty array of targets | one target `default` with no board | where records go. The object form is the target `default` and takes every target key below except `name`; the array form takes `name` in every element, and `boardId` in every Map element. See [Publish targets](#publish-targets) |
| `publish[].name` | string `[a-z0-9][a-z0-9-]*` | `default` for the object form | the name of a target, unique in the list. It is also the Keychain account of the target's key (`-a <name>`; `default` uses `$USER`), so a name equal to the user name is refused when the key is read |
| `publish[].boardId` | string or `null` | `null` | the Corlecti Map board of the target. `null` (object form only) means publishing is not configured, and `meter sync` says `publish skipped: no board configured`. Two targets on one board are refused |
| `publish[].url` | https URL | `https://map.corlecti.com/api/mcp` | the MCP server of the target; any other scheme is refused before a request |
| `publish[].projects` | `"all"` or a list of project display names | `"all"` | which projects the board shows; every other project is folded into `other`. Write the first list by hand, then `meter projects <target> add\|remove <name...>` edits it |
| `publish[].hostLabel` | string without `/`, or `null` | `null` (the global `hostLabel`) | the host text of this target's rows; give a public board a neutral one so the computer name stays home. Unique per board; a change on a fresh store leaves the old label's rows ([known limits](troubleshooting.md#known-limits-of-the-tables)) |
| `publish[].byHour` | boolean | `true` | `false` drops `days[].by_hour` from the period records of the text blocks and stops the `Requests by hour` table (the hours of the day); either `byHour: false` or `tables.hours: false` stops that table. A list target never gets it |
| `publish[].tables` | object with the keys `prompts`, `hours`, `limits`, `limitsNow`, `limitCurve`, each a boolean | all `true` | which optional Map data tables the target publishes (the five keys below). `Usage by day` and `Activity by day` are always on (they are the board). A list target (`projects` is a list) never gets `hours`, `limits`, `limitsNow` or `limitCurve` whatever the switch says, and its `sessions` cells are empty; with `limits.enabled` off the three limits tables are not built either. `false` skips the table before any request: it is not created, listed, read, written or deleted from, and rows already on the board stay as they are. Any other key, or a value that is not a boolean, is refused with exit 2 naming the path (`publish[1].tables.hours: expected true or false`) |
| `publish[].tables.prompts` | boolean | `true` | `Prompts by day`: the day's prompts per project (folded on a list target) and per model |
| `publish[].tables.hours` | boolean | `true` | `Requests by hour`: requests per clock hour of each day; also needs `byHour` not `false` and `projects: "all"` |
| `publish[].tables.limits` | boolean | `true` | `Plan limits by week`; also needs `limits.enabled` and `projects: "all"` |
| `publish[].tables.limitsNow` | boolean | `true` | `Plan limits now`: the windows of the newest fetch; also needs `limits.enabled` and `projects: "all"` |
| `publish[].tables.limitCurve` | boolean | `true` | `Plan limit by hour of week`: per week, the highest reading of each hour of the week that has one (8 newest weeks kept, ≤ 1 344 rows); also needs `limits.enabled`, `limits.publish` and `projects: "all"` |
| `publish[].kind` | `"corlecti-map"` or `"file"` | `"corlecti-map"` | where the target goes: a Corlecti Map board, or a local folder (`dir`). A `file` target takes no `boardId` and no `url`, and needs no key. Adding a kind is a change of the code (see [add-a-sink.md](add-a-sink.md)) |
| `publish[].dir` | path | none | `file` targets only, and required there: the folder the tables are written to (`~/` expanded; anything not absolute is refused; refused on a Map target). It is created owner-only when missing. Two targets with one folder are refused |
| `publish[].enabled` | boolean | `true` | `false` keeps the target in the file but skips it: `meter publish`, `meter sync` and `meter reprice --publish` print `publish skipped: target <name> is disabled` and send nothing; its `lastRun` in `status.json` is `null`. While a Map target is disabled, `meter reprice --publish` leaves the republish notice raised, since that board still holds the old prices |
| `service.intervalSeconds` | positive integer | `900` | seconds between two reads of the logs by the background job; each one also makes the local page and `status.json` anew. The menu has it under `Settings › Read new logs`. The launchd job wakes every 300 seconds (`StartInterval`; this value when it was shorter at the install) and, between two reads, takes in the plan limits and looks which sessions wait. The menu bar calls `status.json` stale after three times this, never under an hour |
| `service.publishSeconds` | positive integer | `3600` | seconds between two publishes by the background job. It publishes only when it reads, so the slower of the two values counts. `Sync now` in the menu and a `meter sync` typed by hand publish at once |
| `service.swiftbarPluginDir` | path | `~/Library/Application Support/SwiftBar/Plugins` | where `meter install` writes the menu bar plugin; point SwiftBar at this folder |
| `planPriceUsd` | number greater than 0, or `null` | `null` | the monthly price of your plan in dollars. With it the menu shows `Value multiple (30 days)`: the API-equivalent cost of the last 30 days divided by this price. With `null` the menu has no such line |
| `menuBar` | object, every sub-key optional | the defaults of the rows below, which give the menu bar of a config without this key | what the menu bar shows. Change it by hand or with `meter menubar` (see [The menu bar](#the-menu-bar)); the resolved object is also written to `status.json` as `display`. An unknown sub-key, an unknown value, a duplicate in a list or an empty `windows` is refused with exit 2, naming the key |
| `menuBar.title.metric` | `cost`, `prompts`, `requests`, `tokens`, `sessions`, `limit7d` or `limit5h` | `cost` | the figure in the menu bar title; `cost` reads `≈ $83 API today`; `limit7d` and `limit5h` are the percent of the plan's 7-day and 5-hour limit used and read `63%`, or `7d 63% · 5h 12%` when both are in the title (`limit n/a` while there is no reading, `(old)` when the reading is over two hours old; they need `limits.enabled`) |
| `menuBar.title.window` | `today`, `last7` or `last30` | `today` | the window of the title figure |
| `menuBar.title.second` | the same words as `metric`, or `null` | `null` | a second figure after the first; it must differ from `metric` |
| `menuBar.windows` | a non-empty list of `today`, `last7`, `last30` | all three | which windows the dropdown shows, always in that order whatever the order in the file |
| `menuBar.show` | a list of `prompts`, `requests`, `tokens`, `sessions`, `trend`, `spark`, `topProjects`, `topModels`, `limits` | `["prompts", "requests", "tokens", "limits"]` | which details each window shows, in that order; `limits` is one line of its own, the plan limits, shown once there is a reading |
| `menuBar.tokens` | `output`, `split`, `inOut` or `total` | `output` | how the token count is written: output only (a lower bound, shown with `≥`), the four kinds split, input and output, or the total |
| `remotes` | a list of remotes | `[]` | other machines whose Claude Code logs the meter pulls over ssh and counts under their own host label. No entry: no pull, and every output is what it was without the key. See [Remote hosts](#remote-hosts) |
| `remotes[].label` | string without `/` | required | the host label of the remote's rows (the dashboard's host split, the `sources` of a record, and the `host` cell on a board with `"projects": "all"` and no `hostLabel` of its own; any other target adds the remote's figures to this computer's rows and never gets the label) and the folder `<support folder>/remotes/<label>/` the copy lands in. Unique, and never this computer's `hostLabel` or a target's `hostLabel` |
| `remotes[].ssh` | a plain ssh host or alias, `[A-Za-z0-9._@-]+` | required | what `ssh` connects to; an alias of `~/.ssh/config` is the usual form. It is passed as one argument, never through a shell |
| `remotes[].claudeDir` | path on the remote, absolute or starting with `~/` | `~/.claude` | the remote's Claude Code folder; `projects/` and `history.jsonl` under it are pulled |
| `remotes[].pathMap` | a list of pairs `["<remote prefix>", "<local prefix>"]` | `[]` | rewrites the remote's working folders before the project is resolved, longest prefix first, so a repo checked out on both machines is one project. A folder no prefix matches keeps its remote path and is named after its transcript folder |
| `remotes[].enabled` | boolean | `true` | `false` keeps the entry in the file and skips it: no pull, no ingest of its copy, no line in the menu bar |
| `limits.enabled` | boolean | `true` | reads the subscription's limit use (the 5-hour and 7-day percentages of claude.ai Settings → Usage) locally: the status-line spool, readings typed with `meter limits record`, and the plan in `~/.claude.json`. No network call and no Keychain read. `false`: none of that is read, and `meter limits` refuses. See [Plan limits](#plan-limits) |
| `limits.oauthUsage` | boolean | `false` | also asks Anthropic's undocumented usage endpoint with Claude Code's sign-in token, the only source of the split by product. See [Plan limits](#plan-limits) § Wording |
| `limits.publish` | boolean | `false` | limit data (`Plan limits by week`, `Plan limits now`, `Plan limit by hour of week`) may reach a publish target (still only one with `projects: "all"` and the table's switch). The local dashboard shows it either way |
| `limits.notify.fiveHour` | boolean | `false` (`meter setup` offers to turn it on, with the two others) | one macOS notification when 80% of the 5-hour limit is used: `5-hour limit: 82% used`, with the time of the reset. See [Notifications](#notifications) |
| `limits.notify.week` | boolean | `false` | one notification when the weekly limit may not last until its reset (the [forecast](forecast.md) of the page and of the ⚠ in the menu, from 75% used on), and one at 90%. See [Notifications](#notifications) |
| `limits.notify.speed` | boolean | `false` | one notification when the 5-hour limit is used so fast that it would end before its reset: `5-hour limit: +24% in 12 min`, with the time it would end. See [Notifications](#notifications) |
| `limits.notify.speedPoints` | integer from 5 to 100 | `15` | how many percent of the 5-hour limit in 10 minutes count as fast, for `limits.notify.speed` |
| `limits.notify.back` | boolean | `false` | one notification when the 5-hour or the weekly limit, used up to 95% or more, has reset: `The 5-hour limit is back`. See [Notifications](#notifications) |
| `notify.asleepMinutes` | integer from 5 to 1440 or `null` | `null` (`meter setup` offers to turn it on) | one macOS notification when a session of Claude Code has waited this many minutes for something that has not ended: `my-app has been waiting for 45 min`. It needs no plan limits. `null`: no notification; the menu and `meter waiting` then count from 45 minutes. See [Notifications](#notifications) |
| `notify.sessionDone` | boolean | `false` (`meter setup` offers to turn it on, with the next one and the hooks) | one macOS notification when a session of Claude Code is done, or has stopped on an error of the API, and you are elsewhere: `my-app is done`. It comes through Claude Code's hooks: `meter hooks install`. See [Notifications](#notifications) |
| `notify.sessionAsks` | boolean | `false` | one when a session waits for your permission or answer: `my-app waits for you`. The same hooks. See [Notifications](#notifications) |
| `notify.cacheExpires` | boolean | `false` | one notification about ten minutes before the one-hour cache of an idle session expires: `The cache of my-app expires soon`. See [Notifications](#notifications) |
| `limits.plan` | non-empty string or `null` | `null` | a plan name typed by you; it overrides the one Claude Code's profile names, and `~/.claude.json` is then not opened |
| `limits.statusLine.previous` | object with `"type": "command"` and a string `command` (other keys kept) | absent | written only by `meter statusline install` and `meter statusline uninstall`, never by hand: the status line of `~/.claude/settings.json` that install wrapped, verbatim, so uninstall can put it back. See [Status line](#status-line) |

`service.*` and `appDir` are read by `meter install` and by the job; `meter install --dry-run` prints the plan they make.

## Publish targets

A config with one board can use the object form:

```json config
{
  "publish": { "boardId": "<board id of your board>" }
}
```

A second target, for a public page, turns `publish` into a list. The old object becomes the element named `default`:

```json config
{
  "timezone": "Europe/Berlin",
  "planPriceUsd": 200,
  "aliases": { "/Users/you/work/site": "my-site" },
  "publish": [
    { "name": "default", "boardId": "<board id of your full board>" },
    { "name": "public", "boardId": "<board id of the public board>", "projects": ["my-site"], "hostLabel": "public" }
  ]
}
```

A `file` target writes the same table rows a Map target with the same options would get to a local folder, with no key and
no network: per table `<slot>.jsonl` and `<slot>.csv`, then `manifest.json` (the files, their columns and the time of the run).
It is an export, and it keeps the same privacy rules as a Map target (`projects`, `hostLabel`, `byHour`, `tables`):

```json config
{
  "publish": [
    { "name": "default", "boardId": "<board id of your full board>" },
    { "name": "export", "kind": "file", "dir": "~/meter-export", "projects": ["my-site"] },
    { "name": "old", "boardId": "<board id of a board you paused>", "enabled": false }
  ]
}
```

Two folders and every worktree beside them shown as one project (quote the `*`; JSON needs it in a string anyway):

```json config
{
  "groups": { "Meter": ["~/work/Meter*"], "Map": ["~/work/Map/app", "~/work/Map/landing"] }
}
```

Each Map target reads its own key from the login Keychain (service `corlecti-meter`, account `-a <name>`), and `CORLECTI_MAP_KEY` is refused when the config holds more than one Map target (a `file` target has no key and does not count). [public-board.md](public-board.md) walks through a public board; [security.md](security.md) lists what each target sends.

### A Corlecti Map board, by hand

`meter setup` makes the board when you answer `map`. The same by hand, with a key minted in [Corlecti Map](https://map.corlecti.com), a separate hosted product with its own account:

```sh
read -rs CORLECTI_MAP_KEY && export CORLECTI_MAP_KEY             # paste a key that may create boards, then Enter; this shell only
corlecti-meter map init --board-name "AI Usage" --write          # add --parent <board id> to nest it, or --board-id <id> to adopt a board
security add-generic-password -U -s corlecti-meter -a "$USER" -T /usr/bin/security -w    # paste a key seated on this board
unset CORLECTI_MAP_KEY
corlecti-meter publish --dry-run                                 # read the plan
corlecti-meter publish                                           # the background job keeps the board current from here
```

`read -rs` takes the key from the keyboard and keeps it off the screen and out of your shell history; typing the key after `export` would put it into the history file. A Map key is shown once, when you mint it: keep it until the board is made.

`map init` creates the skeleton (root, `Summary`, `Today`, `Last 7 days`, `Last 30 days`, `How agents read this map`, `Pricing & basis`) and adopts a board of the same name instead of making a second one; `--write` puts the board id into the config. The first `publish` creates the data tables and sends every row; later ones send the rows that changed. Known limits of the tables (host labels, a zone change): [troubleshooting.md](troubleshooting.md#known-limits-of-the-tables). With a board you can also build a live claude.ai page of your own: [artifact/README.md](artifact/README.md).

## Remote hosts

A second machine (a Linux box, another Mac) runs Claude Code too, and its transcripts never reach this Mac. The meter can pull them over ssh and count them as their own host, beside this computer's. It is opt-in: without a `remotes` entry nothing is pulled.

To add one:

1. Make `ssh <host>` work from this Mac without a password prompt (a key in `~/.ssh`, the host in `~/.ssh/known_hosts`): the pull runs with `BatchMode=yes`, so it never asks. `rsync` must be installed on both machines.
2. Add the entry:

```json config
{
  "remotes": [
    {
      "label": "workstation",
      "ssh": "workstation",
      "claudeDir": "~/.claude",
      "pathMap": [["/home/you/", "/Users/you/"]]
    }
  ]
}
```

3. Run `meter ingest` (or wait for the next run of the background job). Each real run first copies the remote's `projects/` and `history.jsonl` (either may be missing there) into `<support folder>/remotes/<label>/` with `rsync -a` (it never deletes from the copy, so the copy keeps what Claude Code pruned on the remote), then reads that copy like the local logs. Its rows carry the host `<label>`; this computer's rows keep `hostLabel`. A target with a `hostLabel` of its own, or with a project list, shows one name for both computers and their figures added.

`pathMap` makes one project of a repo that lives on both machines: `/home/you/work/app` on the remote is read as `/Users/you/work/app`, which resolves to the same git repo here. A remote folder with no local twin keeps its remote path and is named after its transcript folder.

To switch a remote off without losing the entry, set `"enabled": false`; to drop it, delete the entry (the rows already counted stay in the store, and so does the copy under `remotes/<label>/`, which you may delete by hand).

`--no-remotes` skips the pull for one run; `--dry-run` never pulls (no network, no write) and reads whatever copy is already there. A pull that fails (the machine is asleep, ssh refuses, rsync stops) never stops the local ingest: the run exits 1 with one line, `remote <label>: not reached (<why>)`, and the menu bar shows `<label>: not reached since <time>` until a later pull succeeds. [troubleshooting.md](troubleshooting.md#a-remote-is-not-reached) says what to check.

## Plan limits

The meter's own figures come from the local logs, so they miss claude.ai chats and cloud sessions. The subscription's limit use covers every channel: the percentages claude.ai shows in Settings → Usage and Claude Code shows in `/usage`. The meter shows them beside the API-equivalent cost, from three sources:

| Source | How it arrives | What it gives |
|---|---|---|
| the status line | Claude Code's status line passes `rate_limits` to its command; the meter's status-line command appends each window to `spool/limits-YYYY-MM-DD.jsonl` beside the store, and each `meter sync` (or `meter limits`) reads those files into the store | the 5-hour and 7-day percentages and resets, while Claude Code runs (Pro, Max and Ultra plans) |
| a typed reading | `meter limits record 42` (the 7-day window; `--window five_hour` or a model's own weekly window such as `--window seven_day_fable`, `--at <ISO time>` for a reading of the last 7 days, `--resets <ISO time>`, `--dry-run`) | one reading, when nothing else reaches the meter |
| the endpoint | `limits.oauthUsage: true` (see Wording below) | both windows, a model's own weekly limit (`seven_day_<scope>`, such as `seven_day_fable`) and the split of the week by product |

Reading limits (`limits.enabled`) is on by default and reads nothing outside the Mac: no request, no Keychain. What is shown now is, per window, the newest reading of any source whose reset is still ahead (a window with none is not shown); among the readings with the same reset (to the minute, or under a minute apart) it takes the highest, so an idle session cannot lower it, until a grant: Anthropic can give part of a limit back before its reset, and a reading at least 5 points under that highest one starts the figure again from there (a status-line reading only when it is the first of a climb: five different figures, each a small step over the last, over an hour or more, or when the endpoint or a typed figure comes next and is as low. An idle session repeats the old figure it saw last, and several of them can print any mix of old figures, but none of them climbs. So with the status line alone points given back are seen an hour or more late, or not at all; `meter limits record <percent>` says them at once). When Anthropic moves the weekly reset, the running week is the one its new reset names; a status-line reading that only repeats a figure of the week left behind does not bring that week back, a new figure with the old reset does. `meter limits` then prints `given back: week 66% → 19% at <time> (+47 pts)`, and `status.json` lists the grants under `limits.grants`. The status line reports only while Claude Code works; when the logs hold no use since the week's newest reading, that figure still stands, and the page and the menu judge the week from it ([forecast.md](forecast.md)). `meter limits record` without `--resets` takes the reset of the running week (for another window, of its newest reading) that is still ahead of the reading's time; when there is none it exits 2 and asks for `--resets`. `--at` refuses a time in the future or more than 7 days back.

The figures stay on the Mac unless `limits.publish` is on; `limits.enabled` alone publishes nothing. The dashboard opens with the plan limits whenever there is a reading, and says whether the week will last until the reset; show the figures in the menu bar with `meter menubar show limits on` (or Display › Show › Plan limits). `meter limits --dry-run` counts what the spool holds, names the plan a reading would carry (`plan: Ultra (from Claude Code)` or `(set by you)`), and stores nothing.

**Wording.** `limits.oauthUsage`:

> Experimental, off by default: reads the Claude Code sign-in token from your Keychain (read-only) to call an undocumented Anthropic endpoint that returns your plan-limit usage by product. Anthropic's terms restrict third-party use of subscription credentials; this may stop working or be considered outside those terms. Your account, your decision.

```json config
{
  "limits": { "oauthUsage": true }
}
```

With it, each real `meter sync` (and `meter limits`) also asks the usage endpoint once (twice when the first request got no answer at all), but not within ten minutes of its last success (status-line and typed readings do not count), and stores one row per window; `meter limits --dry-run` asks it and prints each window (`week 63% resets ...`). The menu bar line reads `Plan limits: 7d 63% · 5h 12%`; its submenu lists each window with its reset time.

**Which plan.** The same percentage means a different amount of use on different plans, so each reading also records the plan the account was on: `limits.plan` when you typed one (`set by you`), else from Claude Code's profile file `~/.claude.json`, the two fields `oauthAccount.organizationRateLimitTier` (the raw tier) and `oauthAccount.planDisplayName` (Anthropic's own name of the plan) (read-only; nothing else of that file is read), at the moment a reading is stored, and only with `limits.enabled`; `status.json` names where it came from (`limits.planOrigin`: `claude_code` or `user`), and so do the Map tables (`plan_origin`). The store keeps both (`default_claude_max_20x` and, for example, `Ultra`); outputs show Anthropic's name, or the raw tier string when the profile had no name. On this Mac (the page, `status.json`, `meter limits`) the tiers `default_claude_max_5x` and `default_claude_max_20x` read `Max 5x` and `Max 20x`; a board gets the raw string, so that its weeks stay comparable. A missing file or field is no plan, not an error. `status.json` has `limits.plan`, the dashboard's Plan limits section a `Plan: …` line, and the Map table `Plan limits by week` a text column `plan`: the plan at the week's latest reading that named one. Compare a week's `$ per 1%` with another's only on the same plan.

**This week by product.** Only with `limits.oauthUsage`: without it there is no split, and the only value per 1% is the estimate of `Previous limit weeks` below. The endpoint also splits the week by product (Claude Code, Chats, Cowork, Other, and any product it adds later, shown by its own name). When it does, `meter limits --dry-run` prints the split after the windows, and the dashboard adds a folded section "This week by product", from `limits.breakdown` in `status.json`:

| Column | Meaning |
|---|---|
| Product | the endpoint's name for the product |
| Share of week | the product's share of the week's use (the rows add up to about 100%) |
| % of limit | the same in points of the weekly limit (the rows add up to the 7-day figure) |
| ≈ API $ | what that share is worth at API list prices: `measured` for Claude Code, `estimate` for every other |

Claude Code is the one product the meter measures. Its API-equivalent cost over the split's own window (from `window_started_at`, which starts mid-day, to the time the endpoint computed the split; every host, the same cost rules as every other figure, exact to the minute), divided by Claude Code's points of the limit, is the price of one point. Every other product is its points times that price, and the line under the table gives the whole weekly limit (100 points) the same way. That is why it is an estimate: it assumes a point of the limit costs the same in a chat as in Claude Code, which Anthropic does not say. No dollar figure is shown (a dash, and the reason under the table) when Claude Code used under 5% of the limit (a small base makes a wild number), when the meter's records start after the window began, when the window has tokens of a model without a price, or when the meter measured no Claude Code cost in the window. Coverage is checked at the window's start only: a remote host the meter did not reach this week, or Claude Code run on a machine the meter does not read, leaves part of Claude Code's use out of the measured cost, and then every figure in the table is too low. The split is unofficial too: when the answer has none, or one the meter cannot read, there is no table and the 7-day figure is shown as before (`limits: by product: <n> skipped (unexpected shape)` counts what was dropped).

**By week, and on the Map.** Every stored reading is kept, so the meter also compares weeks: the dashboard has a folded section `Previous limit weeks` (newest first: the week's end, the highest reading of the week, Claude Code's API-equivalent cost in it, the API value of 1% of the limit, and whether the week is finished; the running week counts up to now), and each publish target with `"projects": "all"` gets a data table `Plan limits by week` (a target with a project list, such as a public board, never does) with one row per week (its columns: [how-agents-read-the-map.md](how-agents-read-the-map.md#the-plan-limits-table)). A week the meter's records do not cover from its start, or one with tokens of a model without a price, has no dollar figure. With the module off neither appears. With a split the value per 1% is the split's own figure (`1% ≈ $…`). Without one it is the week's cost over the points used, those given back included, marked `≥`: claude.ai and computers Meter does not read use the same limit, so 1% is worth at least that. It is `n/a` under 5% used, with a model without a price, and when work followed the last reading.

**The macOS dialog.** With `limits.oauthUsage`, the token is read from Claude Code's own Keychain item with `/usr/bin/security`. The first read by the background job may show a dialog asking whether `security` may use the item `Claude Code-credentials`: click Always Allow. Deny, or no answer within a minute, is the failure `Keychain refused`.

**What breaks it.** The endpoint is the one Claude Code itself reads, but it is unofficial: Anthropic may change or close it, and the meter then shows `unexpected answer` or `HTTP <status>` rather than a wrong figure. A run that cannot get figures keeps going (exit 1 and one line, `limits: <reason>; the last figures are kept`), and the menu bar shows `Plan limits: <reason> since <time>` in red until a later run succeeds; the last good figures stay, marked with their age. Figures more than two hours old are marked with their age too, problem or not. Claude Code's token expires when Claude Code has not run for a while: the meter never refreshes it (that would sign Claude Code out) and shows `token expired — open Claude Code` until Claude Code has run. [security.md](security.md#the-plan-limits-module) says what is read and sent; [troubleshooting.md](troubleshooting.md#plan-limits-are-not-current) what each failure means.

### Notifications

With `limits.notify.fiveHour`, `limits.notify.week` or `limits.notify.speed` on, `meter sync` looks after each reading of the limits (in the background job: every 5 minutes at most) and says once, in time to act, that a limit is about to end:

| When | Text |
|---|---|
| 80% of the 5-hour limit is used | `5-hour limit: 82% used` · `It resets at 18:20, in 1 h 10 min.` |
| 15% of the 5-hour limit or more goes in 10 minutes (`limits.notify.speedPoints`), under 80% is used, and at that pace it ends before its reset | `5-hour limit: +24% in 12 min` · `33% used. At this pace it ends at 08:58, 4 h 2 min before the reset.` |
| the page says that the week may not last ([how it judges](forecast.md)), and 75% is used | `The weekly limit may not last` · `78% used. At this pace it is used up before the reset, Wed 21:00.` |
| 90% of the weekly limit is used | `Weekly limit: 91% used` · `It resets Wed 21:00.` |

- Each of these is given once per window. A new window arms it again, and so do 15 or more points of the week given back. At 90% the forecast is not said any more.
- The speed is the newest reading of the running 5-hour window against one of the same source that is 5 to 20 minutes older, the closest to 10. When the endpoint is behind the status line, the higher figure stands for both. It takes two readings, so nothing is said in the first minutes of a window. Several sessions write the status line: a figure below the highest is an idle session's and is left out, and a figure that only repeats is no reading to start from. Only the usage endpoint or a reading you type can say that points were given back; the speed then starts anew.
- `limits.notify.speedPoints` is a speed, not a level: at 15% in 10 minutes a whole limit lasts 67 minutes, at 5% 3 h 20 min, at 30% 33 minutes. A lower number speaks earlier and at a slower burn; a higher one later or not at all, as 80% may come first. The number does nothing while `limits.notify.speed` is off, and `meter config set` then says so.
- The notice of the speed leaves the one at 80% to come. After the one at 80% no speed notice is given in that window.
- Only a reading of the last 15 minutes counts, so a Mac that wakes up says nothing about yesterday.

With `notify.asleepMinutes` set, `meter sync` also looks which sessions of Claude Code have been silent for that many minutes while something has not ended (in the background job every 5 minutes, so it comes at most that much later). It needs no plan limits:

| When | Text |
|---|---|
| a command or a tool has not come back | `my-app has been waiting for 45 min` · `For a command that has not come back since 14:05.` |
| the same in a sub-agent, where nobody can tell it from a question for your permission | `my-app has been waiting for 45 min` · `For a command that has not come back, or for your permission, since 14:05.` |
| the turn is over and a command goes on in the background: a job that hangs, or a server you left on | `my-app: a background command has been running for 45 min` · `Nothing else has happened in the session since 14:05.` |
| the session asked to be woken later | `my-app has been waiting for 45 min` · `It goes on by itself at 15:20.` |

- It is given once for each thing a session waits for: a server you left on is spoken of once, and a new command beside it once more. A session that wakes itself again and again is spoken of once, until you write to it.
- A session that waits for you is not named here: `notify.sessionAsks` is for that one. [waiting.md](waiting.md) tells how sure each of these is.

With `notify.sessionDone` or `notify.sessionAsks` on and the hooks connected (`meter hooks install`), Claude Code itself tells Meter what a session does, so the notice comes within seconds:

| When | Text |
|---|---|
| a turn has ended (`notify.sessionDone`) | `my-app is done` · `It took 12 min. In Cursor.` |
| the same while a background command still runs | `my-app is done` · `It took 12 min. A background command still runs. In Cursor.` |
| a turn has ended on an error of the API (`notify.sessionDone`) | `my-app stopped` · `Claude's usage limit is reached. In Cursor.`, or `Claude Code needs you to sign in.`, or `The API gave an error.` |
| the session asks for your permission or an answer (`notify.sessionAsks`), about 6 seconds after it asked | `my-app waits for you` · `For your permission or an answer. In Cursor.` |

- The time is counted from your prompt; under a minute it is left out. A session that began after the last read of the logs is named by its folder.
- No notice comes while you are at the app of the session (it is in front, and the keyboard or the mouse was used in the last 2 minutes), and none for a sub-agent, for a `claude -p` or SDK run, or for the desktop app, which notifies by itself.
- A question asked while you are at that app is kept in mind for 9 minutes: Meter looks every 15 seconds, and speaks once you are not there while the session still waits for the same answer.
- No "done" comes while a sub-agent, a workflow or another background task runs (a background command or a `Monitor` does not count), while a wake-up is set, or for a session another session started, once its logs have been read.
- Meter looks at the session 3 seconds after the turn. One that is still busy then (a slow hook of another tool keeps it so) is looked at again every 5 seconds for 5 minutes, and gets its "done" or "stopped" when it has ended. Nothing is said when you write to it first, when it stays busy, waits for you or is gone.
- "Done" comes once for each prompt of yours, and once more only when it said that a background command still runs and now none does. A question comes once for each wait. What the session has open when "done" or "stopped" is said is not spoken of again by `notify.asleepMinutes`; a question takes nothing from it, so a command you allow and that then hangs is still named.
- When Meter cannot read what Claude Code writes about its sessions (a format of a newer version), both still come, without a time, so that the change does not pass in silence.

Which app the session runs in decides what the notice says, where a click leads, and whether Meter speaks at all:

| The session runs in | The notice says | A click brings you to | Claude Code notifies by itself |
|---|---|---|---|
| VS Code, VS Code Insiders, Cursor, Windsurf, Zed | `In Cursor.` | the window of the project | no |
| Warp | `In Warp.` | the tab of the session | no |
| iTerm2 | `In iTerm.` | the tab of the session | yes, so Meter is silent |
| Ghostty, Kitty | `In one of your Ghostty windows.` | the app | yes, so Meter is silent |
| Terminal and any other app | `In one of your Terminal windows.` | the app | no |
| inside tmux: the app of the terminal that shows the pane | `In one of your iTerm windows.` | the app | no: tmux keeps them back, unless its `allow-passthrough` is on |
| no app: a background session, or a tmux that no terminal shows | `It runs in the background.` | your page | no |

When `preferredNotifChannel` in the settings of Claude Code is `notifications_disabled` or `terminal_bell`, Claude Code shows nothing in iTerm2, Ghostty and Kitty, and Meter speaks there too. Without the address the terminal gives of its tab (`ITERM_SESSION_ID`, `WARP_FOCUS_URL`) a click brings only the app, and the notice says `In one of your Warp windows.`

With `notify.cacheExpires` on, `meter sync` also says when the one-hour cache of a session is about to expire, so that you can go on in it while it is still cheap:

| When | Text |
|---|---|
| a session is idle, or waits for your answer to a question or a plan, has nothing open, and its last request used a one-hour cache of 100,000 tokens or more, 50 to 60 minutes ago | `The cache of my-app expires soon` · `At 15:20. After that its 180k tokens are written anew, about $1.80 at API prices.` |
| the same for several sessions at once | `The cache of 3 sessions expires soon` · `my-app at 15:20, blog at 15:24, …` |

- It is given once per idle stretch: the next request of the session begins a new one. The sum is what writing those tokens into the cache costs beyond reading them; with a model that has no price there is no sum.
- It saves little: in the author's month, measured, the caches that expired this way were 0.56% of the cost. A five-minute cache is too short for a notice, so a session that has one is never named.
- A session that waits for your permission has its call open and is not named. Neither is one that was active since the logs were last read, so with `service.intervalSeconds` of half an hour or more most of these notices do not come.

With `limits.notify.back` on, `meter sync` says when a used-up limit is back: `The 5-hour limit is back` or `The weekly limit is back` · `It was used up to 98%.` It comes once per window whose last reading was 95% or more, within 30 minutes of its reset; a Mac that slept through that says nothing. A week whose reset Anthropic moved while it went on is not one that ended.

For all of them, with times in `timezone`:

- Meter shows it with its own small app, which `meter install` makes on your Mac: the notification carries Meter's icon. A click on one about a session, or about the cache of one session, brings the app that session runs in to the front, on any other it opens the page, like `Open dashboard`. Without the app (it could not be made, or the install is from before it: run `meter install` again) it goes through SwiftBar when SwiftBar runs and shows Meter, where a click opens the page, else through macOS itself (`osascript`), where a click opens nothing of Meter. Meter does not start SwiftBar for it.
- One that fails is one line in the job log. It is not tried again.
- Turn it on or off in the menu (`Settings › Notifications`), or with `meter config set limits.notify.week true`, `meter config set notify.asleepMinutes 45` and `meter config set notify.sessionDone true`; `false` (`null` for `notify.asleepMinutes`) turns it off, and `meter hooks uninstall` takes the hooks out. `meter notify test` shows a sample.
- macOS asks for its permission with the first notification of a program and does not show that one. So `setup`, `install` and the menu show the sample when they turn a notice on: choose Options › Allow in the question.

## Status line

Claude Code's status line hands the command it runs the session's JSON on stdin, and for Pro, Max and Ultra plans that JSON carries the
5-hour and 7-day limit percentages (`rate_limits.five_hour` and `rate_limits.seven_day`, each `used_percentage` 0 to 100 and
`resets_at` in epoch seconds; only after the session's first answer, and either may be absent). The status-line entry
`<appDir>/statusline.js` keeps those readings in a spool beside the store, so the limits are known without asking any server.

**What it writes.** `<folder of dbPath>/spool/limits-YYYY-MM-DD.jsonl` (the UTC date of the reading), one line per window:

```
{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}
```

A window is written when its percentage or reset changed, or ten minutes after its last line; `spool/last.json` keeps the newest
reading per window. Nothing else of the JSON is kept ([security.md](security.md#the-status-line)). A percentage outside 0 to 100,
or stdin over 1 MB, is no reading. The entry never fails the line: any failure is silent, and the exit code is 0 (or the chained command's).

**Install.** After `meter install` (which copies `statusline.js` into `appDir`):

1. `meter statusline install --dry-run` prints `statusLine before:` and `statusLine after:`, and writes nothing.
2. `meter statusline install` sets `statusLine` in `~/.claude/settings.json` to
   `'<node>' '<appDir>/statusline.js' --db '<dbPath>'` and creates the spool folder. A status line you already had is kept: it is
   wrapped with `--chain '<your command>'` (it gets the same stdin and still prints your line) and stored in config
   `limits.statusLine.previous`. The line that wraps it first looks whether Node and `statusline.js` are there, and runs your command
   by itself when one of them is gone: `if [ -x '<node>' ] && [ -f '<appDir>/statusline.js' ]; then ...; else /bin/sh -c '<your command>'; fi`. Only `statusLine` changes, every other byte stays; the file before the change is at `settings.json.meter-backup`.
3. `meter statusline uninstall` puts your line back (or removes the key) and clears `limits.statusLine.previous`; `meter uninstall`
   does the same first. A line you changed after install is left as it is, and the stored one is printed to restore by hand.

With `CLAUDE_CONFIG_DIR` set, all three commands use `$CLAUDE_CONFIG_DIR/settings.json` instead, with the same refusals; uninstall deletes `settings.json.meter-backup`, and deletes a `settings.json` that install created and that holds nothing else. `<node>` is a path that outlives an upgrade of Node, where the version manager keeps one that leads to the Node in use: Homebrew's `opt/node/bin/node` (or `opt/node@22/bin/node`, or `bin/node`), the `default` alias of fnm; the job and the menu use the same. For nvm, Volta and asdf it is the file of the version in use. After removing that version run `meter install` and `meter statusline install`: they write the Node in use and keep the chained command. `meter doctor --all`
prints `status line: installed`, `not installed`, `another command`, or what is gone.

**Refusals** (exit 2, nothing written; the snippet to add by hand is printed): `settings.json` is a symbolic link or lies in a git
work tree, is not valid JSON or not an object, or its `statusLine` is not a command; `~/.claude` is missing; `statusline.js` is not
in `appDir` (run `meter install` first); `--db`, `--config` or a `METER_*` path is given (the line must name the job's store).
The snippet, for `~/.claude/settings.json` or the file it links to, is guarded: a machine that reads the same file and has no
`statusline.js`, or no Node at that path, prints nothing (or, when the snippet wraps your line, runs that line with `else /bin/sh -c '<your command>'`):

```
{"statusLine": {"type": "command", "command": "if [ -x '<node>' ] && [ -f '<appDir>/statusline.js' ]; then '<node>' '<appDir>/statusline.js' --db '<dbPath>'; fi"}}
```

`meter doctor` and `meter statusline uninstall` know every form as meter's, those of older versions too; a hand edit makes it another command.

`meter statusline --text` prints `7d 42% · 5h 10%` from stdin, for a status line of your own.

## Changing settings

`meter config get` lists every setting as `<key> = <json>`, in config order: per publish target `publish.<name>.enabled`, `.byHour`, `.tables.prompts`, `.tables.hours`, `.tables.limits`, `.tables.limitsNow`, `.tables.limitCurve`, then `.kind`, `.boardId` (or `.dir`) and `.projects`; then `limits.enabled`, `limits.notify.fiveHour`, `limits.notify.week`, `limits.notify.speed`, `limits.notify.speedPoints`, `limits.notify.back`, `limits.publish`, `limits.oauthUsage`, `limits.plan`, `notify.asleepMinutes`, `notify.sessionDone`, `notify.sessionAsks`, `notify.cacheExpires`, `service.intervalSeconds`, `service.publishSeconds`, `planPriceUsd`, `timezone` and `hostLabel`. `meter config get <key>` prints one value's JSON; `--json` prints one object. The values are resolved: a key the file leaves out shows its default.

`meter config boards` prints, per publish target, what that board receives: a head line `<name> · <Corlecti Map board|Folder> · <All projects|n chosen projects> · <publishing|off>`, then `  ✓ <table>` for each table it gets and `  — <table>: <reason>` for each it does not. It shows the effective result, not the raw switch: a target with a `projects` list never gets `Requests by hour` or the plan-limit tables even with their switches on, and the plan-limit tables also need `limits.enabled` and `limits.publish`. `--json` prints the same as `{"schema": "corlecti-meter/boards@1", "boards": [...]}`, one object per target in `boards` (`name`, `kind`, `enabled`, `projects`, `host`, and `items` with `key`, `label`, `what`, `on`, `sent`, `why`). A target with no board id receives nothing: the command says `no board is configured` in one line, and `--json` marks it `"board": false`. It reads the config and writes nothing.

`meter config set <key> <value>` writes one of them. The value is typed by the key: `true` or `false`, `null` where a key may be null, a number for `planPriceUsd`, `notify.asleepMinutes`, `limits.notify.speedPoints` and the two `service` rhythms, else the word as a string. The edited file goes through the same checks as loading it before anything is written: a refusal names the key, exits 2 and leaves the file byte for byte as it was. It prints `set <key> = <json>`, or `<key> is already <json>` and writes nothing; `--dry-run` prints `would set <key>: <old> → <new>`. Every key it does not set keeps its value and its order (the file is re-written as 2-space JSON, as `meter menubar` does), the copy before the change is `config.json.bak`, and the write waits for the same lock as `meter menubar`.

- A target is named as the file names it: `publish.<name>.…` of a list element, or `publish.default.…` of the object form (written as `publish: {}` when the file has none). A target the file does not name is refused.
- `limits.oauthUsage true` prints the wording above and exits 2 unless `--yes` is given, `--dry-run` included; `false` needs no `--yes`.
- `.kind`, `.dir`, `menuBar`, paths, `service.swiftbarPluginDir`, `remotes`, `aliases` and `limits.statusLine.previous` are refused with the command that changes them (`meter menubar`, `meter statusline install`) or "edit config.json"; `.projects` with `meter projects <name> add|remove`, `groups` with `meter projects --group|--ungroup`, `.boardId` with `meter map init … --write`.

```sh
meter config set publish.public.tables.hours false
meter config set limits.plan "Max 5x"
meter config set limits.oauthUsage true --yes
```

**`meter map init --write`** puts the board id of a run that printed its line into the target it was for: `publish.boardId` of the object form (made when the file has no `publish`), or the target's element of the list, appended as the printed line when the list lacks it. A new named target is refused while `publish` is the object form (it becomes a list by hand), and a target that already names another board is refused: the meter never moves a target to another board. `--dry-run --write` prints `would write boardId to <path>`. A `file` target is refused before any key is read: `<name> is a file target: it writes to <dir> and has no board` (so is `meter dashboard --artifact --target <name>`).

**`meter setup`** looks at the Mac (the checks of `meter doctor`), asks at most three things, lists every path it would change, and changes them after one `y`. It runs `meter install` itself.

| Question | Flag | Suggested |
|---|---|---|
| Where should the figures go? | `--where mac\|folder\|map` (`folder` takes `--dir <path>`) | `mac` |
| Show how much of your plan is used? (not asked when the status line is connected) | `--limits yes\|no` | `yes` |
| How long should Claude Code keep your chats? (not asked at 90 days or more, or when your organization sets it) | `--keep-chats leave\|<days>` | `leave` |
| not asked: the background job, the menu bar file, the notifications before a limit runs out and when an agent has waited for 45 min (without plan limits only the second), and, as a line of their own, when a session is done or waits for you (both switches and the hooks in `~/.claude/settings.json`; a file Meter does not write gets the piece to paste instead); each is a line of the list | `--job yes\|no`, `--menu-bar yes\|no`, `--notify yes\|no` | `yes` |

- Enter takes the suggested answer; a wrong one is asked again. In the list, a number leaves that line out, and the same number takes it back; the program's own folder stays.
- When the file at `dbPath` is no history of Meter, is damaged, is held by another program, or is gone while copies of it are there, setup says so before the questions, changes nothing and exits 2.
- The end of the input is never an answer: setup stops, changes nothing, exits 2 and prints the line with the flags.
- `--yes` applies without a question, and only when every answer came as a flag; else it exits 2 and names the missing ones.
- `--dry-run` shows the list and starts no program. `--dry-run --json` asks nothing and prints one object: `checks`, `questions`, `answers`, `missing` (flags still to give), `changes` (`id`, `paths`, `what`, `canLeaveOut`) and `notes` (what is not changed and why, with the line to `paste`). Only a dry run takes `--db` and `--config`.
- `folder` adds a target of kind `file` to `publish`; a single board there becomes the first of the list and keeps its name. `map` runs `meter map init --board-name <name> --write` (as a flag answer: the name `AI Usage`, plan limits not sent); a no to plan limits is written as `limits.publish: false`, and the list says whether they are sent; without a key it prints the commands to run by hand, and the other lines are still done.
- When SwiftBar reads another plugin folder than `service.swiftbarPluginDir`, the menu bar file goes there and the config remembers the folder.

It never asks about the usage endpoint ([security.md](security.md#settings)). The exit code is the highest of its steps.

**How long Claude Code keeps chats** is Claude Code's own setting, `cleanupPeriodDays` in `~/.claude/settings.json` (30 days when it is not there; `$CLAUDE_CONFIG_DIR` is honoured). Meter keeps its figures either way. `setup` can make it longer, never shorter, with the refusals and the backup of the status line above. `meter uninstall` leaves it and says where it is: a shorter time deletes older chats.

**Surfaces.** The menu bar's `Settings ›` begins with how often new logs are read, then `Read plan limits` (`limits.enabled`), `Notifications ›` (`Before the 5-hour limit ends`, `Before the weekly limit ends`, `When the 5-hour limit burns fast`, `When a used-up limit is back`, `When a session is done`, `When a session waits for you`, `When the cache of a session expires`, `When an agent has waited for 45 min`, `Send a test`; with the plan limits off the first four are not there; without the hooks the two about a session that is done or waits are one grey row that names `meter hooks install`) and a grey row that says how to turn on the usage by product. Then it has a submenu per target: `Publish to this board` (`Write to this folder` for a `file` target) and one row per table switch (`Prompts by day`, `Requests by hour of day`, …; `byHour` has no row of its own: when it is `false` the hours row says so), each ticked when on; a switch that is on but sends nothing to this target reads `(not sent)` and stays clickable. A target with no board id has no switches: `Settings ›` says `No board configured: the figures stay on this Mac`, the menu has no `Maps` group and the page's panel says the same (`targets[].board` is `false` in `status.json`). A click runs `meter config set <key> <value>`, then `meter status`. Below the targets, `Send plan limits to boards` switches `limits.publish`; the usage endpoint's switch is never offered there (it needs `--yes`). Then a read-only `Limits:` line (the source of the 7-day figure, the plan and where it came from, or `off`), `Run setup…` (in a Terminal) and `Open config.json`. The page has a Settings view that only shows: a card per target (`What each board receives`: kind, which projects, the computer name on its rows, `Publishing` or `Off`, and each table with a ✓ or — and, when it is not sent, why), the settings of `On this Mac` (plan limits and general, each in words with a help line; a rhythm reads `every 15 minutes`), and, under a closed `For the terminal and agents`, the table of keys, values and the line that changes each. A row that a command changes has a `Copy command` button. While no board is configured the rows about boards are left out. The artifact page has no Settings view. The switches decide only what goes to a board: the page and the menu bar always show everything. `status.json` carries `targets[].items` (`key`, `label`, `on`, `sent` per switch) and `limits.publish` for the menu.

## The menu bar

The `menuBar` key decides what the menu bar title and the dropdown show. Every sub-key is optional; without the key the menu is the default one. `meter menubar` changes it without opening the file:

| Command | What it does |
|---|---|
| `meter menubar` | prints the resolved `menuBar` as JSON |
| `meter menubar title <metric> [<window>]` | the title figure and, when given, its window |
| `meter menubar second <metric\|none>` | a second figure in the title, or none |
| `meter menubar tokens <mode>` | `output`, `split`, `inOut` or `total` |
| `meter menubar show <item> on\|off` | one detail of the dropdown windows |
| `meter menubar window <name> on\|off` | one dropdown window; the last one cannot be turned off |

Each verb changes the `menuBar` key of `config.json`. Every other key, its value and the order of the keys stay, but the file is re-formatted as 2-space JSON. A missing file is created, mode `0600`, only at the default path: an explicit `--config` that points to a missing file is refused (exit 2). The write runs under the same lock as `meter projects`; when another meter run holds it (a sync takes about 35 seconds), `meter menubar` waits up to 60 seconds. A verb that leaves the value as it is writes nothing. `--dry-run` prints the object that would be written; a word outside the lists above exits 2 and changes nothing. The menu bar plugin uses these commands for its Display submenu, each followed by `meter status`.

The menu follows `display` in `status.json` (the resolved `menuBar`): the title reads `<figure>[ · <second figure>] today|7d|30d`, the dropdown shows the chosen windows with the chosen details, the `Menu bar ›` submenu switches the period (today, 7 days, 30 days), the figure (cost, prompts, requests, tokens, sessions, the plan limit used over 7 days or 5 hours) and the second figure with one click, and the `Display ›` submenu changes the details and windows of the dropdown (each click runs `meter menubar …`, then `meter status`). A limit figure has no period word and is the bare percent, labelled `7d` / `5h` only when both limits are in the title; with only limit figures in the title the period rows have no click. The limit rows are offered while `limits.enabled` is on. `Open dashboard` runs `meter dashboard --open --refresh`: the page of the last read opens at once and says `Reading new logs…`; when the new page is written, the open one loads it by itself. `Settings › Read new logs` sets how often the background job reads (5, 15, 30 or 60 minutes; `service.intervalSeconds`). A line `≥ N tokens of unpriced models` is shown whenever a window has such tokens, whatever `show` says. The show item `limits` (on by default) adds the plan limits line; its Display row exists only while `limits.enabled` is on, and a plan limits failure is shown whatever `show` says. A `display` with a value the plugin does not know is ignored as a whole and the default menu is shown.

### The backup copy

Before `meter menubar` or `meter projects` replaces an existing `config.json`, the current file is copied to `config.json.bak` beside it (beside the real file when the path is a symlink). The copy has the mode of the original, only the last one is kept, and a dry run, a refused change, a change that alters nothing and the creation of a new file leave no copy. When the meter refuses `config.json` (invalid JSON or a bad value) and a copy exists, the message adds `A copy from before meter's last change is at <path>.bak.`; to restore it, copy the `.bak` file over `config.json`. `meter uninstall` leaves the config and its copy in place.

```json config
{
  "menuBar": {
    "title": { "metric": "tokens", "window": "last7", "second": "cost" },
    "windows": ["today", "last30"],
    "show": ["prompts", "spark"],
    "tokens": "split"
  }
}
```
