<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/logo-light.svg" width="72" alt="The Corlecti mark: a letter C cut out of a square, its two ends amber like a magnet's.">
</picture>

# Corlecti Meter

**See which session emptied your Claude limit.**

A free macOS tool for Claude Code. It also warns you early when the week may not last. <!-- claim: week-words -->

🔒 **Stays on your Mac.** No account, no telemetry. <!-- claim: setup-defaults-local --> Nothing leaves your Mac unless you switch it on. <!-- claim: setup-defaults-local -->

[![CI](https://github.com/OlehKarmazyn/corlecti-meter/actions/workflows/ci.yml/badge.svg)](https://github.com/OlehKarmazyn/corlecti-meter/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/corlecti-meter)](https://www.npmjs.com/package/corlecti-meter)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)
![Node 22.15 or later](https://img.shields.io/badge/Node-22.15%2B-3c873a)
![Runtime dependencies: 0](https://img.shields.io/badge/dependencies-0-2ea043)
![Telemetry: none](https://img.shields.io/badge/telemetry-none-2ea043) <!-- claim: setup-defaults-local -->

[Install](#install) · [Which session](#which-session-was-it) · [Docs](docs/README.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

</div>

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/window-dark.svg">
  <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/window-light.svg" alt="Gone in 53 minutes: the block Where the 5-hour limit went, its curve climbing to 100%. Who ate it? This session: about 80% went to one session of trail-map and its 48 runs. Then the words Scroll down.">
</picture></p>

<p align="center"><sub>Example figures. The parts are estimates.</sub></p>

```sh
npm i -g corlecti-meter
corlecti-meter setup
corlecti-meter dashboard --open   # wait a minute before this one: the logs are read first
```

- **Keeps your history.** Claude Code deletes chats after 30 days by default; Meter keeps the figures.
- **Asks first.** Setup lists every change and waits for your yes. <!-- claim: setup-asks-first -->

## Which session was it?

The 5-hour limit is gone after an hour of work. The page shows which session took the most of it, by project and session id, with everything it started by `claude -p`, and when it burned. The parts are estimates, shared out by cost. The percentages are recorded from the setup on, so a limit that ran out earlier stays unexplained. In a terminal: `corlecti-meter window` ([how to read it](docs/window.md)); `corlecti-meter session <id>` tells what one session did.

## Will the week last?

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/week-dark.svg">
  <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/week-light.svg" alt="The card of the limits over one week, from its reset on Wednesday: the curve climbs in the hours of work and rests between them, both limits count down, and the sentence goes from should last to it will be close to may run out on Tue 15 Dec.">
</picture></p>

<p align="center"><sub>Example figures of a Max 5x plan. Dollars are what the same tokens cost at API prices; your bill is the plan.</sub></p>

After a day of readings the page says one of three things: the limit should last, it will be close, or it may not last. <!-- claim: week-words --> The menu speaks up for the last two. <!-- claim: week-words --> They judge by your average pace since the reset, so the answer changes as you work. A day is named only late in the week, an hour never. <!-- claim: week-words --> It is an estimate ([how often it is right](docs/forecast.md)).

## Where did it go?

Every project and model, with its share and its cost at API prices. Click a day for its projects and hours.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/day-dark.svg">
  <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/day-light.svg" alt="A pointer moves along thirty daily bars. A click on Sunday 13 December turns the two cards above, the projects and the details, to that day.">
</picture></p>

## It calls you back

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/notices-dark.svg">
  <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/notices-light.svg" alt="Four notifications, one after another: trail-map is done; invoice-api waits for you; 5-hour limit: +24% in 12 min; a warning about the week. A click lands on the first.">
</picture></p>

**When it is your turn.** While you are in another app: “my-app is done. It took 12 min. In Cursor.”, “my-app waits for you”, or an agent has been silent for 45 minutes. <!-- claim: notify-asleep-opt-in --> A click goes back to the session's app. <!-- claim: click-opens-checked --> In iTerm2, Ghostty and Kitty Claude Code does this by itself, and Meter stays silent. [When it stays silent](docs/configuration.md#notifications).

**It tries to tell you first.** One notification when the 5-hour limit burns fast (“+24% in 12 min”), one at 80% of it, one when the week may not last, one at 90% of the week. <!-- claim: week-words -->

The setup offers all of these, and the menu has a switch for each. <!-- claim: notify-opt-in --> <!-- claim: session-notices-opt-in -->

## It keeps your history

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/history-dark.svg">
  <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/history-light.svg" alt="Two rows of bars from September to December. In the row of Claude Code chats the old ones fade and about the last 30 days stay; in the row of Meter figures all stay.">
</picture></p>

Costs and counts reach back to the first chat you still have at the setup; the limit percentages start at the setup.

## Show it, or ask about it

Both need a board of [Corlecti Map](https://mapsite.corlecti.com), a separate hosted product of mine.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/prompts-dark.svg">
    <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/prompts-light.svg" width="49%" alt="A card with the title Activity by month: 1,804 prompts in December 2026 and a line over ten months.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/tokens-dark.svg">
    <img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/tokens-light.svg" width="49%" alt="A card with the title Usage by month: 150,419,475 output tokens in December 2026 and a line over four months.">
  </picture>
</p>

<p align="center"><sub>My own two cards, copied on 26 December 2026.</sub></p>

**A card for your GitHub profile or site.** It redraws as Meter publishes, and shows one figure you choose: prompts, tokens or cost. It links to a board of its own, where your projects are summed up as `other` ([how to make one](docs/public-board.md#a-card-for-your-github-profile-or-site)).

**An agent that knows your spending.** Give Claude Code or claude.ai your private board and ask: “Which project cost the most this month, on which days, and with which model?”

## Beside `/usage`

Claude Code has `/usage`, and it is good at the present. Meter is for what lies behind it:

| | `/usage` | Meter |
|---|---|---|
| Used now, 5 hours and week | yes | yes |
| Your skills, subagents and what to change | yes | – |
| Which session used up the 5-hour limit | – | yes |
| By project | – | yes |
| How far back | 7 days for the breakdown | costs from the first chat you still have, percentages from the setup; both are kept |
| Whether the week should last | – | yes |

## What stays on your Mac

Everything, unless you connect a board or switch on the usage endpoint [below](#what-we-suggest): Meter has no telemetry and sends nothing. <!-- claim: setup-defaults-local -->

To a board go the counts and costs per day and hour, model names, project names and the name of your computer; you choose the projects, the name, and whether plan limits go too. Prompts, file paths and branch names never do. <!-- claim: no-logs-text --> [Every field that is sent](docs/security.md).

Every promise about your data has a test that fails when the code stops keeping it: [the list of promises and tests](docs/security.md#claims).

## Install

You need a Mac, [Node](https://nodejs.org) 22.15 or later, and Claude Code. Projects are told apart with git, which comes with `xcode-select --install`. The menu bar and its switches need the free app SwiftBar ([below](#the-menu-bar)). Without it you still get the page and the warnings. <!-- claim: notify-never-starts-swiftbar -->

The short way:

```sh
npm i -g corlecti-meter
corlecti-meter setup
corlecti-meter dashboard --open   # wait a minute before this one: the logs are read first
```

Or let Claude Code guide you and answer questions on the way (it installs the npm package after a yes, and uses a few tokens):

```sh
claude plugin install corlecti-meter --marketplace OlehKarmazyn/corlecti-meter
claude "/corlecti-meter:setup"
```

With the plugin you can later ask Claude Code what used up your limit, or what a session did: its skill `ask` answers from Meter.

<details>
<summary>npm answers <code>EACCES</code>?</summary>

It does with the Node installer of nodejs.org. Install into your own folder:

```sh
npm i -g --prefix ~/.local corlecti-meter
~/.local/bin/corlecti-meter setup
```

`setup` then prints a line under “Command”. Run it and open a new terminal window: now `corlecti-meter` works by its name. Every later `npm` command for Meter needs the same prefix, as in `npm rm -g --prefix ~/.local corlecti-meter`.

</details>

Both lead to the same setup. It asks at most three things: where the figures go, whether to show your plan limits, and how long Claude Code keeps chats. Then it lists every change, the notifications among them; you can leave lines out. It changes nothing before your yes. <!-- claim: setup-asks-first --> `corlecti-meter setup --dry-run` asks its questions, then stops at the list. `meter` is a short name for the same command.

<p><img src="https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/setup.webp" alt="A terminal runs corlecti-meter setup: it looks at the Mac, asks three questions, lists six changes, waits for y, and reports that there is nothing to fix."></p>

**Allow the notifications.** At the end macOS asks whether Corlecti Meter may notify you: choose Options › Allow. `corlecti-meter notify test` then shows one; a click opens the page.

### The menu bar

1. Install [SwiftBar](https://github.com/swiftbar/SwiftBar/releases/latest), before the setup or after it.
2. If it asks for a folder, run `corlecti-meter doctor`: it has the line that sets it.
3. To see the menu after a restart, add SwiftBar in System Settings › General › Login Items.

### Undo, update, repair

**Undo:**

```sh
corlecti-meter uninstall
npm rm -g corlecti-meter                            # with the prefix, if you installed it with one
claude plugin marketplace remove corlecti-meter     # if you used the plugin; it goes with it
```

`uninstall` puts your status line back and names every file it leaves. <!-- claim: uninstall-names-the-rest --> Your history and its copies stay unless you add `--delete-data`. <!-- claim: uninstall-keeps-data --> These stay too: the config in `~/.config/corlecti-meter`, how long Claude Code keeps chats, SwiftBar itself, the `PATH` line if you added one, and a board with its card, if you made one.

**Something wrong, or just updated Meter or Node?** `corlecti-meter doctor` names what to mend and the command for it. The icon is missing though SwiftBar runs: [where to look](docs/troubleshooting.md#the-menu-bar). To update Meter: `npm i -g corlecti-meter@latest` (with the prefix, if you used one), then run what `doctor` names. To hear of a new version, choose Watch › Custom › Releases at the top of [the repository](https://github.com/OlehKarmazyn/corlecti-meter).

## What it changes on your Mac

- **A background job, `com.corlecti.meter`.** Every 5 minutes it takes in the plan percentages and looks which sessions wait, every 15 it reads the new logs (the menu can change that). Its log: `~/Library/Logs/corlecti-meter`. macOS announces it as software from “Node.js Foundation”: the job is run by your Node.
- **A change in `~/.claude/settings.json`.** The status line now runs Meter, and the one you had inside it. Claude Code hands its plan percentages to the status line, so they come with no sign-in and no Keychain prompt. <!-- claim: limits-off-no-read --> If you want to hear when a session is done, three hooks there start Meter; it changes no other hook. <!-- claim: hooks-own-only --> How long chats are kept is in this file too. A backup lies beside it.
- **Its own files.** The program, your history, and `Corlecti Meter.app`, which shows the notifications: `~/Library/Application Support/corlecti-meter`. The settings: `~/.config/corlecti-meter`. The menu: a file in SwiftBar's plugin folder.
- **It reads `~/.claude`.** The token counts are in your chats. From `~/.claude.json` it takes two words: your plan and its tier. Meter keeps counts, times, models, session ids, folders, branches, the addresses of git remotes and the names of the skills, subagents and MCP servers that ran; the text of a chat is not stored. <!-- claim: chat-text-not-stored --> To see which sessions run and wait it reads the small file Claude Code keeps for each: its process, its state and times, no name and no folder. <!-- claim: waits-fields-only -->
- **The Keychain.** It holds the key of a board, if you connect one; `uninstall` takes that key out. Your Claude sign-in is there too: Meter reads it if you switch on the usage endpoint below.
- **`xcode-select`, `git`, `launchctl`, `defaults`, `pgrep`, `ps`, `sysctl`, `lsappinfo`, `ioreg`, `tmux`.** `setup` and `doctor` ask them whether git, the job and SwiftBar work. `ps` says which sessions still run, `sysctl` when the Mac last woke up, `lsappinfo` and `ioreg` whether you are at the app of a session, so that Meter stays silent, and `tmux` which terminal shows a session that runs in one of its panes. Reading the logs asks git for a folder's repository and its remote. The setup makes the small app of the notifications with programs of macOS; [every program and why](docs/security.md).

## What we suggest

- **Keep chats for 90 days if you reopen old ones.** Else leave it: chats are plain text, with any secret that was printed in one.
- **Leave the usage endpoint off.** Only a command you type turns it on. <!-- claim: menu-never-oauth -->

<details>
<summary>What the usage endpoint is, and why it is off</summary>

Experimental, off by default: reads the Claude Code sign-in token from your Keychain (read-only) <!-- claim: limits-off-no-read --> to call an undocumented Anthropic endpoint that returns your plan-limit usage by product. Anthropic's terms restrict third-party use of subscription credentials; this may stop working or be considered outside those terms. Your account, your decision.

</details>

## What it cannot do yet

- macOS only, for now. <!-- claim: macos-only --> One user of the Mac, one Claude account.
- It reads the logs of Claude Code. Work on claude.ai counts in the percentage and is missing from the table. Other tools may follow.
- Plan limits need a Pro, Max or Ultra plan, and arrive with the next answer in Claude Code.
- Prices come with each version. A model without one shows `n/a`, never a guess. <!-- claim: no-price-no-guess -->
- It is young: expect changes before 1.0.

## Build on it

TypeScript and SQLite, with zero runtime dependencies. A new [destination](docs/add-a-sink.md) is one small interface; a new [source](docs/add-a-source.md) needs a little more. A [skill](.claude/skills/meter-dev/SKILL.md) guides your agent through both.

## Questions, wrong figures, ideas

[Open an issue](https://github.com/OlehKarmazyn/corlecti-meter/issues/new/choose): there is a form for a bug, for a figure that looks wrong or a question, and for an idea. Issues are public, so leave out logs, paths and project names. A security problem goes [another way](SECURITY.md#report-a-problem).

I maintain Meter alone. I read everything; an answer can take a week or two, and I will turn some ideas down.

[All commands and docs](docs/README.md) · [Configuration](docs/configuration.md) · [Troubleshooting](docs/troubleshooting.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md)

## Licence

[MIT](LICENSE). It covers the code; the name Corlecti and the logo stay mine, so give a fork its own. Made by [Oleh Karmazyn](https://github.com/OlehKarmazyn).

Corlecti Meter is an independent project, not affiliated with or endorsed by Anthropic. <!-- claim: non-affiliation --> Claude and Claude Code are trademarks of Anthropic, PBC.
