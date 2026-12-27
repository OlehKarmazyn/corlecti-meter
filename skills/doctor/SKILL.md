---
name: doctor
description: >
  Finds out why Corlecti Meter shows nothing, shows a wrong number or stopped, and mends it together with the person: runs
  its checks, explains each finding in plain words, offers the command that mends it and checks again. Use it when someone
  says "Meter shows nothing", "the menu bar is red or empty", "Meter stopped", "the cost looks wrong", "plan limits are
  old", "Corlecti Meter has no data" or "report a bug in Meter". To install it or to change an answer of the setup, use the
  skill setup of the same plugin; for what used the limit or what a session did or cost, the skill ask.
---

# Find out what is wrong with Corlecti Meter

The program checks itself and names the command that mends each finding. You explain it, ask, run it and look again.
`corlecti-meter` and `meter` are one command: its texts say `meter`. Talk in the person's language.

## Rules

- Checking needs no yes: `doctor` only looks. Every command that mends something needs one.
- The output holds paths, project names and board ids. Show the person what they need; nothing of it goes anywhere else.
- Never ask for a key or a token, never edit `settings.json` of Claude Code or the history yourself, no `sudo`.
- Do not suggest `limits.oauthUsage` as a repair: it sends the sign-in of Claude Code to Anthropic.
- Never delete the history. Claude Code removes old logs, so what Meter kept may exist nowhere else.

## 1. Check

```sh
corlecti-meter --version
corlecti-meter doctor --json
```

If the command is not found, the package is gone or its folder is not on the `PATH`: look at `npm ls -g corlecti-meter`,
then use the skill setup. If it says that Node is too old, that is the finding: Meter needs 22.15 or newer.

Read only `checks`; they are there also when the command ends with code 1. Each has an `id`, a `state` (`ok`, `fix`, `info`), a `line` and, for `fix`, the command. `info` is not
a fault: it is often something the person left out on purpose.

## 2. Explain and mend, one at a time

Go from the top: a later finding is often the result of an earlier one. For each `fix`: say what it means and what the
command does, ask, run it after a yes, then run `corlecti-meter doctor --json` again. Stop when nothing is left to fix, or
when the same finding comes back after its command.

## The checks

| Check | What it is about, and what to know before its command runs |
|---|---|
| `logs` | The logs Claude Code keeps in `~/.claude`. None: use Claude Code once. Another folder (`CLAUDE_CONFIG_DIR`): `claudeDir` in the config of Meter; the command makes that file, or opens the one that is there and the person adds the line. A folder that cannot be opened: the command gives this user the right to read it |
| `reading` | When the logs were last read. `meter sync` reads them now. **With a board connected it also sends the new figures there**, as the background job does every hour; `corlecti-meter ingest` only reads. When the finding is about the history file itself, its command shows the file, names the program that holds it, or, when the history is gone or damaged and a copy is there, puts the copy back: that is `meter restore`, see `history-copy`. A history this user may not open, or on a disk that is not connected, may be whole: the line says what to do, and no copy is put in its place. Logs only partly read: Claude Code may have changed their format. The command updates the package; if it is the newest already, the finding stays, and it is worth an issue (section 4) with the number of records and the Claude Code version |
| `history-copy` | The copies Meter makes of the history once a week, in `backups/` beside it. `meter sync` makes one now, and sends new figures to a board as above. A copy that could not be made for lack of space: the person makes room first. When a copy holds more than the history, or the history is gone or damaged, the command is `meter restore`: it moves the history aside and puts the copy back, deletes nothing and asks in a terminal. Run `corlecti-meter restore --dry-run`, say what it says, with the numbers of both and what goes aside (limit readings are in no log), and after a yes run `corlecti-meter restore --yes`, then `corlecti-meter sync`. A copy named as not offered would lose requests: leave the choice to the person. A copy of another history is only told: never delete one yourself |
| `program` | The background job runs a copy of the program. `meter install` renews the copy after an update, or when a part of it is missing. When the background job or the menu bar file was left out, the command is `meter setup` with a flag that keeps it out |
| `git` | Projects are told apart by their git folder. `xcode-select --install` opens a window of macOS; the person clicks |
| `job` | The background job. `meter install` writes and loads it again, for example when Homebrew or nvm removed the Node it used. When its last run could not finish everything, a board or another computer may only have been unreachable: `meter sync` runs the same in the open, read what it prints |
| `menu-bar` | The free app SwiftBar draws the menu. When SwiftBar reads another folder, use the skill setup: it puts the file there. `meter install` writes the file again when the Node it names is gone |
| `status-line` | Where the plan limits come from. `meter statusline install` changes one line in the settings of Claude Code, with a backup |
| `plan-limits` | The newest percentage. It comes with an answer in Claude Code, on a Pro, Max or Ultra plan. An old one is not a fault, and no command brings a new one |
| `notifications` | Whether the notices that are switched on come. `meter notify test` shows a sample, and the finding goes when one comes; it prints where macOS keeps the permission, which the person gives. `meter waiting` says why it cannot be told which sessions wait. The notices of a session that is done or waits come through a hook of Claude Code: `meter hooks install` adds it to its settings, with a backup |
| `chats-kept` | How long Claude Code keeps chats. The command only opens the settings file: the person corrects it |
| `prices` | A model that this version has no price for. Its tokens are counted, its cost is left out. The command updates the package. Then check again: `program` names the command that renews the copy. If it is the newest version already, the price is on its way: nothing to do |
| `leaves-this-mac` | What is sent, and where. Never a fault |

`settings` is there only when `config.json` holds a key this program does not know. Until it is solved the background job reads the
logs and publishes nothing, because the key may be one that holds something back. Compare the key with the person: a typing error is
corrected in the file; a key of a newer Meter needs the update and then `meter install`.

When the command starts with `meter setup`, do not run it as it is: it asks questions in a terminal. Use the skill setup. A flag
on it (`--job no`, `--menu-bar no`) is what the person left out before: keep it, and never offer `meter install` in its place,
which would add that part.
If the package was installed with `npm i -g --prefix ~/.local`, update it with `npm i -g --prefix ~/.local corlecti-meter@latest`.

## 3. Every check is fine, and it still looks wrong

| They say | Often it is |
|---|---|
| "I did not spend that much" | It is not a bill: it is what the same tokens would cost at API prices |
| "It differs from the figures of Claude Code" | Another period or another day border: compare the same days, `corlecti-meter query --period last7 --by day` |
| "Old months are missing" | The history starts with the oldest log that was there at the first read |
| "The output tokens are low" | The logs hold a placeholder until an answer is complete, so output is a lower bound |
| "There is no cost, or it says n/a" | The model has no price in this version. It is not zero |
| "Work from another computer is missing" | Meter reads this Mac, and others only when `remotes` is set |
| "The menu bar is empty" | SwiftBar is not running, or macOS hides the item because the menu bar is full |
| "Some projects are missing" | macOS may keep the background job out of a folder. `corlecti-meter ingest` from a terminal reads it |

More, by symptom: [troubleshooting](https://github.com/OlehKarmazyn/corlecti-meter/blob/main/docs/troubleshooting.md). What
the background job said last is in `~/Library/Logs/corlecti-meter/sync.err.log`.

## 4. It does not help: collect what an issue needs

An issue is public. Collect only this:

```sh
sw_vers -productVersion; node -v; corlecti-meter --version
corlecti-meter doctor --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).checks.map((c) => c.id + " " + c.state).join("\n")'
```

Add in words: what they did, what they expected, what came instead, and which command did not help. An error message goes in
with every path, project name, board id and key taken out. Never attach the config, the log, `status.json` or the full
output of `doctor`.

Show the person the whole text. They post it themselves at https://github.com/OlehKarmazyn/corlecti-meter/issues/new/choose.

Without the plugin: tell your agent to read `skills/doctor/SKILL.md` in the folder `$(npm root -g)/corlecti-meter`, or at
https://github.com/OlehKarmazyn/corlecti-meter, and to follow it.
