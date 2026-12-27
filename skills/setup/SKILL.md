---
name: setup
description: >
  Sets up Corlecti Meter on this Mac together with the person: looks first, asks at most three questions, shows every
  change, and makes the changes after one yes. Corlecti Meter keeps the usage history of Claude Code and shows API-equivalent
  cost and plan limits. Use it when someone says "set up Meter", "install Corlecti Meter", "show my Claude Code usage in
  the menu bar", "connect the status line of Meter", "change what I answered in setup" or "remove Corlecti Meter". When it
  is installed and shows nothing, stops or looks wrong, use the skill doctor of the same plugin; for what was used, the skill ask.
---

# Set up Corlecti Meter

The program looks, plans and writes; the person decides; you carry its questions and its list to them and bring the answers
back. `corlecti-meter` and `meter` are one command: its texts say `meter`. Talk in the person's language. Translate the
program's texts faithfully, both sides of each advice; leave commands, paths and numbers as they are.

## Rules

- Every answer comes from the person. "Take what you suggest" is an answer; silence is not. If nobody can reply here, stop
  after the list of step 5 and print the command that would apply it.
- Never ask for a key, a token or a password, and never accept one in the chat. If one is pasted, do not use it: say that
  it should be replaced.
- Never edit `settings.json` of Claude Code yourself: the program does it, with a backup, or prints the line to paste.
- No `sudo`. Install nothing (Node, Homebrew, SwiftBar, the package) without a yes to that very thing.
- Publish nothing, and do not switch on `limits.oauthUsage`: that setting sends the sign-in of Claude Code to Anthropic,
  and the status line gives the same percentages without it.
- If a sandbox or a permission refuses a command, show it and let the person run it.

## 1. Look

These only read:

```sh
uname -s; node -v; command -v brew
corlecti-meter --version; ls -d ~/.claude/projects
```

| You see | Do |
|---|---|
| not `Darwin` | Stop: Meter runs on macOS only. If this session runs on a server or in a container and the person has a Mac, it has to be done in a session on the Mac |
| no Node, or older than 22.15 (of 23: older than 23.10) | Say which. Offer the way they already install Node (nvm, fnm, Homebrew: `brew install node`), else the installer from https://nodejs.org. Run it only after a yes, then look again |
| `corlecti-meter` answers | It is installed: skip step 3. Ask whether they want an update (`npm i -g corlecti-meter@latest`) or to change an answer; both go on with step 4 |
| no `~/.claude/projects` | Not a blocker: there is nothing to count until Claude Code has been used once |

## 2. Say what it is

Two lines, in your words: Meter reads the logs that Claude Code already keeps on this Mac, and keeps from them a history of
use, the cost at API prices (not their bill) and how much of the plan is used. It has no telemetry, and as it comes it
sends nothing; that changes only when they connect a board themselves. The question of step 3 goes in the same message.

## 3. Install the program, after a yes

Ask: "I install the npm package with `npm i -g corlecti-meter`. It only adds the command; nothing runs yet. Then I ask you
up to three things and show every change before I make it. Yes?" This yes is for the package alone.

If it ends with `EACCES`, npm's folder belongs to root. Do not use `sudo`. Offer the person's own folder, after a yes:
`npm i -g --prefix ~/.local corlecti-meter`; from then on call `~/.local/bin/corlecti-meter`.

## 4. Ask what the program asks

```sh
corlecti-meter setup --dry-run --json
```

It changes nothing and prints one object. Say in a line or two what `checks` found: only what matters to the person. A fix
named there can wait for step 7. Then ask everything in `questions` in **one message**: at most three, numbered, each with
its `title`, its `text` when there is one, and its `options` (label and hint). Mark the `suggested` one as the suggestion.
A form with choices is fine when nothing in it is chosen beforehand.

- For the folder, ask for the full path in the same message. It cannot be inside `~/Documents`.
- For the board, say what it means before they choose: the daily figures, project names included, go to it every hour; they
  make the key and type it themselves; it comes last.
- "How long to keep chats" also takes another number of days.
- The background job, the menu bar file and the notifications (before a limit runs out, when an agent has waited for
  45 minutes, and when a session is done or waits for them) are not asked about: they are lines of the list in step 5. Another question that is missing has nothing to decide on this Mac: take its value from `answers`.

## 5. Show the changes, get one yes

Run the dry run again with the answers as flags (`--dir <path>` goes with `--where folder`):

```sh
corlecti-meter setup --where mac --limits yes --notify yes --keep-chats leave --job yes --menu-bar yes --dry-run --json
```

Show every entry of `changes` as a numbered line in plain words: `what` it is and all its `paths`. Say which can be left
out (`canLeaveOut`), that settings and config files are copied beside themselves first, and that `corlecti-meter uninstall`
takes it all back except the history, the config and how long chats are kept. Then every line of `notes`: what is not
changed, why, and the line to paste when there is one (`paste`), exactly as printed.

| Left out | Flag |
|---|---|
| `job` | `--job no`; then logs are read, and a board is updated, only when someone runs `corlecti-meter sync` |
| `menu-bar` | `--menu-bar no` |
| `status-line` | `--limits no` |
| `notify` | `--notify no`; without plan limits the line is only about an agent that has waited for long |
| `sessions` | `--notify no`, which leaves `notify` out too. To keep `notify`: apply, then `corlecti-meter hooks uninstall` and `corlecti-meter config set notify.sessionDone false` and the same for `notify.sessionAsks` |
| `keep-chats` | `--keep-chats leave` |
| `folder` | `--where mac` |

Ask once: "Shall I make these changes? Name a number to leave it out." "Yes, without 3" is a yes: change the flag and apply.
Any other change of the list means a new list and a new question.

**A Corlecti Map board** is made by the person, because it needs a key. Use `--where mac` here, and say that the board is not in this list because it comes last.

## 6. Apply

The same flags with `--yes` in place of `--dry-run --json`:

```sh
corlecti-meter setup --where mac --limits yes --notify yes --keep-chats leave --job yes --menu-bar yes --yes
```

A test notification comes at the end. macOS may ask whether Corlecti Meter (or SwiftBar) may notify them: tell them to choose Options › Allow.

Say what each line of the output did. A line with `!` was not done: say why, and do not try to do it another way.

## 7. Finish

1. `corlecti-meter doctor`. The first read takes about a minute; if it is still running, wait and look again. Explain what
   is left to fix. Plan limits come with the next answer in Claude Code, on a Pro, Max or Ultra plan.
2. `corlecti-meter dashboard --open` writes the page, opens it in the browser and ends. Without the background job,
   `corlecti-meter sync` comes first.
3. Say how to undo it: `corlecti-meter uninstall`, then `npm rm -g corlecti-meter`. It puts their status line back.
4. If they chose the board, go on with [board.md](board.md): the person makes it in their own terminal.
5. Say that they can now ask you what used up the limit, or what a session did: that is the skill ask of this plugin.

**To remove Meter**, show what `corlecti-meter uninstall --dry-run` prints, get a
yes, then run the two commands of 3 in that order. The key of a board leaves the Keychain too. The plugin goes with
`claude plugin marketplace remove corlecti-meter`, which takes the plugin and its source. `--delete-data` also removes the history with every copy Meter made of it, and nothing brings it back: use it only when they ask for exactly that.

## What you may meet

| Case | Say and do |
|---|---|
| SwiftBar is missing | The menu bar needs this free app; the page works without it. Offer `brew install --cask swiftbar`, or https://github.com/swiftbar/SwiftBar when there is no Homebrew. When SwiftBar asks for a plugin folder, close it and run `corlecti-meter doctor`: the `menu-bar` check has the line that sets the folder |
| They have a status line already | It goes on: Meter runs it inside its own and shows its output. Undo puts it back |
| Settings are refused: a link, a git work tree, a file that is not valid JSON | Meter does not write there, for example because another computer shares the file. Give the line of `notes` to paste; the rest goes on |
| `CLAUDE_CONFIG_DIR` is set | Meter reads `~/.claude` until `claudeDir` in its config names the other folder: [configuration](https://github.com/OlehKarmazyn/corlecti-meter/blob/main/docs/configuration.md) |

## What we suggest, and what we do not

- Keep chats 90 days only if they reopen old ones. Meter keeps its figures either way, and a chat may hold a printed secret.
- The status line, not the usage endpoint (`limits.oauthUsage`).
- Look at the page first; connect a board later, if at all.
- Do not move the history into a synced folder (iCloud, Dropbox): two computers writing one database can break it. The
  folder of step 4 holds copies and may be synced.

Without the plugin: ask your agent to read `skills/setup/SKILL.md` in the folder `$(npm root -g)/corlecti-meter`, or at
https://github.com/OlehKarmazyn/corlecti-meter, and to follow it.
