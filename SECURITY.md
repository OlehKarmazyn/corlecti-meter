# Security policy

Corlecti Meter reads the logs of Claude Code into a store on your Mac and, when you set a publish target, writes daily tables to a Corlecti Map board or a local folder. This page says what leaves the machine, how the key is handled, and how to report a problem.

## What leaves the machine

With the default config the meter sends nothing. <!-- claim: setup-defaults-local --> A Corlecti Map target receives a few text blocks and the rows of its data tables, all rendered from the store: counts (requests, prompts, tokens), costs, model ids and project display names, plus a host label and the local calendar day of each row; they go to the `url` of the target, over https. The list of every table, column and switch is [docs/security.md § What leaves the machine](docs/security.md#what-leaves-the-machine).

Prompt text, file paths and branch names are never part of a record. <!-- claim: no-logs-text -->
A project name that looks like a path stops the publish before any request. <!-- claim: path-refused -->
The server URL has to be https. <!-- claim: https-only -->
A project that a target does not list is folded into `other`, and its name is on no request body of that target. <!-- claim: hidden-names -->
Each target sends its own key to its own board. <!-- claim: own-key-own-board -->

Plan-limit figures reach a board only with `limits.publish` on. <!-- claim: limits-publish-opt-in -->

Coming in: with an entry in config `remotes` (off by default), the meter copies the Claude Code logs of that machine to this Mac over ssh, whole transcripts included. <!-- claim: remotes-opt-in -->

The full field list, the per-target settings and the test behind every statement are in [docs/security.md](docs/security.md).

## Plan limits

The status line: `meter statusline install` adds the meter's command to Claude Code's `statusLine` in `~/.claude/settings.json`, keeps the previous command running and saves a backup copy; `meter statusline uninstall` restores it. `meter setup` does the same after your yes, and can also make Claude Code keep chats longer, never shorter. <!-- claim: keep-chats-longer-only --> Of what Claude Code hands the command, the meter keeps the time, window, percentage and reset of each limit window. <!-- claim: statusline-only-limits -->

The usage endpoint is opt-in: `limits.oauthUsage` is off by default and `meter config set limits.oauthUsage true` asks for `--yes`. While it is off, the plan-limits part of a sync reads no Keychain item and makes no request. <!-- claim: limits-off-no-read --> When on, the Claude Code sign-in is read with `security find-generic-password` and nothing else is started. <!-- claim: claude-token-read-only -->

## The key

The Corlecti Map key is read from the login Keychain (service `corlecti-meter`, one item per target) or from `CORLECTI_MAP_KEY`. It travels in the `Authorization` header of a request to the target's server and in no request body. <!-- claim: key-header-only --> It appears in no command output, in no byte of the store file and in no request body. <!-- claim: key-nowhere-local --> An error message never contains it, even when the server echoes it. <!-- claim: key-not-in-errors -->

Seat a key that is limited to one board, so that a leaked key reaches that board and the rest of your maps stay out of reach. Replace a key with `security add-generic-password -U -s corlecti-meter -a <account> -T /usr/bin/security -w`.

## Report a problem

Report it privately through a GitHub security advisory: https://github.com/OlehKarmazyn/corlecti-meter/security/advisories/new. Please keep the details out of public issues until a fix is out. If that page fails for you, write to hello@corlecti.com.

One person maintains Meter. Expect a first answer within a week.

A useful report holds:

- the version (`corlecti-meter --version`, or the commit when built from source) and the macOS and Node versions
- the command and the output that show the problem, with every key, path and project name removed
- what you expected the meter to do, and what it did

## What counts as a vulnerability

- the key reaching a file, a log line, an error message, a request body or another board
- a record that carries prompt text, a file path, a branch name or a project that the target hides
- `meter install` or `meter uninstall` writing or deleting outside the plan that `--dry-run` prints
- the menu bar plugin running text from a project name as a command
- a publish that lowers a row already in a table while `--allow-shrink` is absent

## Supported versions

The newest 0.x release receives security fixes; older releases are superseded by it. Fixes land on the default branch of https://github.com/OlehKarmazyn/corlecti-meter and ship in the next release.
