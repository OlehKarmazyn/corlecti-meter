# Docs

Where to look, and every command. The front page of the project is [its README](../README.md).

## I want to …

| I want to | Read |
|---|---|
| set Meter up, or undo it | [README § Install](../README.md#install); [what the setup asks and writes](configuration.md#changing-settings) |
| find out why it shows nothing, or something odd | `meter doctor`, then [troubleshooting.md](troubleshooting.md) |
| know what leaves the Mac, and which test proves it | [security.md](security.md) |
| change a setting, the menu bar or the name of a project | [configuration.md](configuration.md) |
| understand the plan limits | [configuration.md § Plan limits](configuration.md#plan-limits) |
| see what used up the 5-hour limit | [window.md](window.md) |
| see what one session did with its time and money | [session.md](session.md) |
| know whether an agent is stuck | [waiting.md](waiting.md) |
| know how the forecast of the week is made, and how often it is right | [forecast.md](forecast.md) |
| be told before a limit runs out, when it burns fast, or when an agent has waited for long | [configuration.md § Notifications](configuration.md#notifications) |
| count the work of another computer too | [configuration.md § Remote hosts](configuration.md#remote-hosts) |
| read the newest figures from a script or a status bar of my own | [status-file.md](status-file.md) |
| have my agent answer from Meter, or draw one window or session | the skill `ask` of the plugin ([README § Install](../README.md#install)); [two pages](artifact/README.md#two-pages) |
| write the figures into a folder, for my own scripts | [configuration.md § Publish targets](configuration.md#publish-targets) |
| connect a Corlecti Map board | [configuration.md § A Corlecti Map board, by hand](configuration.md#a-corlecti-map-board-by-hand) |
| show some of it on a public page | [public-board.md](public-board.md) |
| build my own claude.ai page from a board | [artifact/README.md](artifact/README.md) |
| let an agent answer questions from a board | [how-agents-read-the-map.md](how-agents-read-the-map.md) |
| parse what `meter query --json` prints | [contract-period-v1.md](contract-period-v1.md) |
| read the database myself | [data-model.md](data-model.md) |
| read the logs of another tool | [add-a-source.md](add-a-source.md) |
| send the figures somewhere else | [add-a-sink.md](add-a-sink.md), [change-the-map-layout.md](change-the-map-layout.md) |
| see how the program is built | [architecture.md](architecture.md) |

## Commands

`corlecti-meter` and `meter` are the same command. `meter --help` prints this list; run `meter doctor` when in doubt.

### Every day

| Command | What it does |
|---|---|
| `meter setup` | sets everything up: asks at most three things, shows every change first ([its flags](configuration.md#changing-settings)) |
| `meter doctor` | checks that everything works and names the command that mends what does not; `--all` adds the technical lines |
| `meter dashboard` | writes the page as one offline HTML file; `--open` shows the ready page in the browser at once and makes the new one behind it, `--refresh` reads the new logs first (the menu's `Open dashboard` is both), `--out <file>` puts it elsewhere, `--artifact <dir>` writes the files of a claude.ai page for a board instead (`--target <name>` says which board) |
| `meter query` | one period as a table, or as JSON with `--json`. `--period` takes `YYYY-MM-DD`, `YYYY-MM`, `today`, `last7`, `last30` or `activity`; `--by` takes `project`, `model`, `day`, `folder` (the split of a project into its worktrees and old checkouts, [on this Mac only](data-model.md#folders)) or `session` (each one with everything it started, [on this Mac only](data-model.md#sessions-of-a-period); `--json` with `--titles` for their names) |
| `meter window` | where the 5-hour limit went: when, and which sessions took it; `--at <time>` for another window, `--list` for the newest 20, `--json` with `--titles` for the names of the sessions ([how to read it](window.md)) |
| `meter session` | what one session did with its time and money, with everything it started: `<id>` (8 characters or more) or `current` inside Claude Code; `--calls` lists every call, `--commands` adds the first line of a command on the terminal, `--json` with `--titles` for the names of the sessions ([how to read it](session.md)) |
| `meter waiting` | which sessions of Claude Code have waited for long on this Mac, and what for; `--after <minutes>` for another length than 45, `--json` for a script ([how to read it](waiting.md)) |
| `meter report` | the same period as Markdown, for notes; `--period` as above |
| `meter limits` | reads and prints how much of your plan is used |
| `meter limits record <percent>` | stores a figure you type; `--resets <ISO time>` for the first one of a window, `--window` and `--at` for another window or time |
| `meter notify test` | shows one sample of a notification, and says where macOS keeps the permission; `--dry-run` only says which way it would go ([when it comes](configuration.md#notifications)) |
| `meter notify open <key>` | what a click on a notification of Meter's app runs, not typed by hand: it goes back to the app the notice came from, else it opens your page; `--dry-run` only says which |

A plan-limit reading typed by hand, for 42 % used and a reset in three days:

```sh
meter limits record 42 --resets "$(date -u -v+3d +%Y-%m-%dT09:00:00Z)"
```

### Settings

| Command | What it does |
|---|---|
| `meter config get [<key>]` | prints the settings, or one of them |
| `meter config set <key> <value>` | changes one; `--yes` where it asks for it |
| `meter config boards` | lists the boards and what each is sent |
| `meter menubar` | chooses what the menu bar shows: `title`, `second`, `tokens`, `show`, `window` ([the words](configuration.md#the-menu-bar)) |
| `meter projects` | lists the projects each target is sent; `meter projects <target> add <name...>` and `remove` change a list. `--roots` lists every stored root; `--group <name> '<prefix>'` shows several folders as one project, `--ungroup <name>` takes that back |

### The background

The job runs these for you. By hand they need no waiting for it.

| Command | What it does |
|---|---|
| `meter sync` | reads new logs, sends to every target, then writes the file of the menu bar, and copies the history once a week. `--scheduled` is how the job runs it: it wakes every 5 minutes for the plan limits and the sessions that wait, reads the logs every 15 and sends once an hour. `--no-publish` sends nothing |
| `meter ingest` | reads new logs into the history, nothing else; `--root <dir>` reads another folder, `--no-remotes` leaves other computers out, `--rebuild-summary` first makes the totals of the history again and says how many did not agree |
| `meter status` | writes `status.json`, the file that the menu bar reads ([its fields](status-file.md)); `--out <file>` puts it elsewhere |
| `meter reprice` | moves the history to the prices of this version, after an update that changes a price; `--publish` sends it again |
| `meter restore` | puts a copy of the history back in its place, after one yes; `--from <path>` names the copy, `--dry-run` only tells ([how](troubleshooting.md#putting-a-copy-of-the-history-back)) |
| `meter install` | installs the program, the background job and the menu bar file; `meter setup` runs it for you |
| `meter uninstall` | removes what `install` made, takes the hooks out and puts your status line back; `--delete-data` also deletes the history and its copies |
| `meter statusline install` | connects the status line of Claude Code, for the plan limits |
| `meter statusline uninstall` | takes it out again and puts yours back |
| `meter statusline` | what the status line itself runs; `--text` prints `7d 42% · 5h 10%` for a line of your own |
| `meter hooks install` | connects the hooks of Claude Code, for notices about a session; `--config <path>` for another config file |
| `meter hooks uninstall` | takes them out again |

### Boards and folders

| Command | What it does |
|---|---|
| `meter map init` | makes a Corlecti Map board, or adopts one: `--board-name`, `--parent`, `--board-id`, `--target`; `--write` puts its id into the config |
| `meter publish` | sends the changed rows now; `--target <name>` to one place, `--allow-shrink` lets a settings change lower rows that are already in a table |
| `meter tables --schema` | prints the columns of the tables a board gets, as JSON, for a page of your own |

### Every command

| Flag | What it does |
|---|---|
| `--dry-run` | shows what a command would write and writes nothing |
| `--json` | prints JSON, where a command has that form |
| `--db <path>`, `--config <path>` | another history or config file |
| `--help`, `--version` | the list of commands; the version |

Exit codes: 0 ok, 1 a failure while working, 2 bad usage or bad config. `query`, `report`, `projects` and `status` read the history, so the logs have to be read once before them: the job does it, or `meter sync`.

**What a script may rely on:** the field names of every `--json` output and of `status.json`, for the name in its `schema` field, and the exit codes. New fields may come at any time, so pass over what you do not know. The text for people and the SQLite file may change with any version. Before 1.0 a break is possible; the [changelog](../CHANGELOG.md) names it.
