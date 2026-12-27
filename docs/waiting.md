# Which session waits

`meter waiting` answers one question: did an agent stop without a word? It names the sessions of Claude Code on this Mac that have been silent for 45 minutes or longer while something they set going has not ended. It writes nothing and sends nothing.

```sh
meter waiting                     # the sessions that wait now
meter waiting --after 20          # silent for 20 minutes or longer
meter waiting --json              # the same as an object, for a script or your agent
```

The menu shows the same rows in grey, and with `notify.asleepMinutes` set one macOS notification comes per wait ([when, and in which words](configuration.md#notifications)). The same look serves `notify.cacheExpires`: a notification before the one-hour cache of an idle session expires.

## How to read it

| Line | What it says |
|---|---|
| `Waiting since 14:05: my-app, a command` | a command was started and has not come back. The session cannot go on before it does |
| `Waiting since 14:05: my-app, a tool` | the same for any other tool, such as a page that is being fetched |
| `Waiting until 15:20: my-app` | the session asked to be woken at that time, and nothing else of it runs |
| `Quiet since 14:05: my-app, a background command still runs` | the turn is over and a command goes on in the background. It may be tests that hang, or a server you left on, so it is not said to be waiting |

The time is the one from which on nothing has happened in the session: no answer, no result, no change of its state, and no work of a sub-agent. It is not the start of the command, which can be much earlier: `--json` has that as `opened_at`. Time the Mac slept does not count, so after it wakes up the count begins again.

The certain ones come first, then the longest. `A session` stands for a project when the history does not know the session yet.

A session that waits for you, with a question or a permission, is not named: it has not stopped without a word. The notice of that one is [`notify.sessionAsks`](configuration.md#notifications). Nor is one that has finished and left nothing running, one that works through its sub-agents, or one whose own `claude -p` runs still work.

## How sure it is

- **Alive.** Claude Code keeps a small file per running session in `~/.claude/sessions`. Meter compares its process with what `ps` says, so a session that was killed is not named, also when its number belongs to another program now. One that was killed and is opened again with `/resume` inside a running Claude Code may, if that does not note when it was opened, still have a call of its first life counted.
- **Not ended.** What is open is read from the transcript: a call without a result, a background command without a note of its end (a `Monitor` ends with its own time at the latest). Whether a command hangs or only takes long, nobody can tell from there. A long `sleep` is a command like any other.
- **In a sub-agent** a call without a result can also be one that asks for your permission. The notification says so.
- **Its own runs.** Work of `claude -p` runs is known once the logs are read, every 15 minutes. A run that began since then is not seen, so its session can be named although it works.
- **Not on this Mac.** Sessions of another computer are not looked at.
- **A format it does not know.** A session file, or a state, that this version of Meter does not know is counted and said (`Nothing can be said of 1 more`), and nothing is guessed about it. When it cannot be told at all which sessions live, the command says why and names nobody, and the menu shows no row.

A session that runs one long command after another gives a notification for each of them, one per command.

## The object

`meter waiting --json` prints `corlecti-meter/waiting@1`; its schema is `src/contract/waiting.v1.schema.json`. New fields may be added: ignore what you do not know. Times are ISO in UTC, `timezone` is yours.

- `after_min`: the minutes from which on a session is named. `woke_at`: when the Mac last woke up, null when it has not slept since it started. `live`: the sessions that run on this Mac, waiting or not. `not_told`: how many of them nothing can be said of.
- `sessions`: an empty list means that nobody waits. Each has
  - `session_id` (for `claude --resume`) and `project` (its display name; null when the history does not know the session);
  - `kind`: `command`, `tool`, `background_command` or `wakeup`; `in_sub_agent`: it is a sub-agent of the session that made the call;
  - `opened_at`: when the call, the command or the wake-up was made; `since`: silent since then; `waited_min`: whole minutes from `since` on;
  - `certainty`: `waits` when it cannot go on before that ends, `runs` when a background command runs and the session is silent;
  - `until`: when a wake-up is due, null for every other kind.

Nobody waiting is exit code 0. When life cannot be told, or the source is switched off (`sources.claudeCode.enabled`), it is exit code 2 and one sentence, also with `--json`.

All of it stays on your Mac. `status.json` has the same list without the session ids; no board and no page has any of it. <!-- claim: waits-stay-here -->
