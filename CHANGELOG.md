# Changelog

All notable changes to Corlecti Meter are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The npm keywords name Claude, token usage, rate limits and usage limits; the README's link to Corlecti Map opens its product page.

## [0.2.0] - 2026-12-27

The first public release.

### Added

**Which session used up the limit**

- Where the 5-hour limit went, on the page and with `meter window`: when it burned, and which sessions took how much of it, each with its sub-agents and with everything it started by `claude -p`. The page has the newest 20 windows; `--json` is for scripts and agents. The parts are estimates.
- `meter session <id>`, or `meter session current` inside Claude Code: where the time and the money of one session went, with its sub-agents and everything it started. Its heaviest stretch, the time at work, asleep and waiting for you, the longest calls, what failed or was repeated, and what writing the cache again after a pause cost. `--calls` lists every call, `--json` prints it for a script. It reads the chat on your Mac at that moment and stores nothing of it.
- `meter query --by session` lists the sessions of a day, a month or any other period, each with everything it started: its cost, its part of the 5-hour limit, its runs and its name.

**Plan limits**

- The weekly and 5-hour percentages, from Claude Code's status line, from readings typed with `meter limits record`, or, opt-in with `limits.oauthUsage`, from Anthropic's usage endpoint with the split by product.
- A forecast: the week should last until its reset, will be close, or may not last. The day is named only late in the week, an hour never; [docs/forecast.md](docs/forecast.md) says how often it is right. A day without work keeps the forecast. Points given back before a reset are shown as such.
- The card of the limits says when a dated offer of Anthropic changes what use counts for (now: the holidays, until 3 January 2027, 16:00 Pacific).
- `Previous limit weeks` has the API value of 1% of the limit in each week, so you can see whether your limit changed. It is a lower bound (≥): claude.ai and computers Meter does not read use the same limit.

**Notifications** (all off until `meter setup`, the menu or `meter config set` turns them on)

- Of a limit: when the 5-hour one burns fast, at 80% of it, when the week may not last, at 90% of the week, and when a used-up limit has reset (`limits.notify`).
- Of a session, while you are elsewhere: it is done, it has stopped, or it waits for you. `my-app is done`, `It took 12 min. In Cursor.` (`notify.sessionDone`, `notify.sessionAsks`; they come through Claude Code's hooks, `meter hooks install`). A click brings its app to the front; in VS Code, Cursor, Windsurf, Zed, Warp and iTerm2 the very window or tab. Meter is silent while you are at that app, in iTerm2, Ghostty and Kitty, where Claude Code notifies by itself, for sub-agents and programs' sessions, and while the session still has work of its own running.
- Of a session that sleeps: it has been silent for 45 minutes while a command, a tool or a background command has not ended, or it waits to wake up by itself (`notify.asleepMinutes`). `meter waiting` and grey rows in the menu name these sessions at any time.
- Before the one-hour cache of an idle session expires, with what writing it again would cost (`notify.cacheExpires`).
- They come under Meter's own icon, from a small app that `meter install` makes on your Mac. `meter notify test` sends a sample. When they stop coming, the menu and `meter doctor` say so.

**Cost**

- What the same work would cost at Anthropic's list prices, from a versioned price table with every model of its pricing page, Claude Opus 5.6 and Claude Sonnet 5.6 included. Tokens of an unknown model are counted apart, never as $0, and a cost that is not known says why.
- A price that changes counts from the time it changed. A new price table that changes no price of the requests you have is taken by itself; one that does asks for `meter reprice`.

**The history**

- Reads Claude Code's local transcripts, subagent logs and prompt history into a SQLite file on your Mac that only your macOS account can read. Each project is named after its git root. The history outlives Claude Code's own logs.
- It also keeps when Claude Code worked: each turn, each time you answered a permission or a question, and each compaction. Only times, counts, ids and code words, never a text or a tool name.
- A request is counted once: also when a session was forked, resumed or logged twice, and behind a proxy that sends no request id.
- A second copy: a full `meter sync` copies the history once a week into `backups/` beside it. When the history is missing or empty while copies are there, Meter says so and writes nothing instead of beginning an empty one, and `meter restore` puts a copy back after one yes. The copies are up to three, each as large as the history.
- A record in a log format that Meter does not know is left out and said, never counted as zero tokens; Meter also notices when answers are missing from a chat. `meter doctor`, the menu and `status.json` say so until a version that knows the format has read the logs.
- A log folder that cannot be opened is named by the run and by `meter doctor`.
- Several machines in one history: `remotes` pulls the logs of another computer over ssh (opt-in).
- The `groups` setting shows every folder under a path as one project (`meter projects --roots`, `--group`, `--ungroup`), and `meter query --by folder` splits a project into the folders where the work happened.

**On the Mac**

- `meter dashboard`: one HTML page that works offline. Five periods, projects and models, each day with its figures, hours and costliest projects, the week's curve, a page per project, and the settings. The chart of the days turns back to the first day, 30 or 90 days at a time, and follows the day you pick. The View menu chooses what is shown.
- A menu bar plugin for SwiftBar: today, 7 and 30 days, a title you choose, and switches for the reading rhythm, the plan limits, the notifications and each board.
- `meter query`, `meter report` and `meter limits` in the terminal, with `--json` for scripts. `status.json` is there for your own programs: [docs/status-file.md](docs/status-file.md) names the fields that stay, and how to tell that a figure is old.
- A background job reads new logs every 15 minutes.

**Setup and repair**

- `meter setup` looks first, asks at most three things, lists every path it would change and changes them after one yes. Any line can be left out, and every answer has a flag.
- `meter doctor` is a list of checks, each with the command that mends it. `meter uninstall` names every file it leaves.
- `--dry-run` on every command that writes.

**In Claude Code**

- A plugin with three skills. `/corlecti-meter:setup` and `/corlecti-meter:doctor` do the setup and the repair in a chat. `/corlecti-meter:ask` answers what used up the limit, what a session did or cost, or whether an agent is stuck. It can draw one 5-hour window or one session as a page; the names of projects, computers, sub-agents and connector tools are replaced in it unless you want them kept.

**Publishing (optional)**

- A Corlecti Map board (tables per day and short text blocks for agents) or a local folder (`.jsonl` and `.csv`), each with its own project list, host label and table switches. Nothing is published until you add one.
- The artifact kit in `docs/artifact/`: the contract, a prompt and the table schema to build a live claude.ai page from your own board.
