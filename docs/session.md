# What one session did

`meter session` answers one question: where did the time and the money of this session go? It counts everything the session started: its sub-agents, and its runs (sessions it started from a program with `claude -p`, at every level). It reads the store and the transcripts on your Mac at that moment, changes nothing, sends nothing, and stores nothing of what it read. <!-- claim: session-no-text -->

```sh
meter session current             # inside Claude Code: the session you are in
meter session 1a2b3c4d            # the first 8 characters of its id, or more of them
meter session 1a2b3c4d --calls    # every call as well, and the longest runs of calls without you
meter session 1a2b3c4d --commands # the first line of the commands among the longest calls
meter session 1a2b3c4d --json     # the same as an object, for a script or your agent
```

`meter window` and the page name the sessions with their ids. A session has to be read into the history first: `meter ingest` does it, and so does every sync.

## How to read it

**The first lines** say who and when, the API-equivalent cost, and the part of the 5-hour limit, which is an estimate. A session can lie in several 5-hour windows. Each is split by itself, as `meter window` splits it, and the parts are added up: 100% is one whole window, so the sum can be more. Work in a window without a reading of the limit has a cost and no percent.

**Time** goes from the first to the last activity. Every moment is in exactly one row, the first that fits, so the rows add up:

| Row | What it says |
|---|---|
| `main thread at work` | the session itself waits for the model, or for a call it made. A request that got no answer is in it, sent again and again until it failed: the API errors under the calls say so |
| `only sub-agents at work` | the main thread does not, and at least one sub-agent does |
| `only runs at work` | neither does, and a run does |
| `waiting for your answer` | a question, a plan or a permission is open, and the log says so |
| `asleep on a background task or a wake-up` | nobody works; a background command or a monitor is running (a monitor until its own time-out, when the log says no earlier end), or a wake-up is not due yet |
| `between turns` | none of these: you, or nobody. The log does not say |

Ten sub-agents at work in the same minute are one minute. A wake-up counts as sleep until it is due, also when a prompt came before it. When you interrupt the model, the time it had worked on that answer is not counted as work: where nothing else was at work, it stands in `between turns`. The same goes for a wait of more than 30 minutes for one answer: the Mac was asleep, or no answer came, and the log does not say which. Below the rows stand the time in which only commands and other calls ran, while no model worked and nobody was asked, and the calls you allowed without the log saying when: their time holds the wait for your answer, and nothing tells the two apart.

**Turns** have a working time of their own that Claude Code writes down. A turn that was cut off has none, so its time on the clock is named instead.

**The heaviest stretch** is the step of the table below it with the highest cost, and what it was made of. The table leaves out steps with less than 2% of the cost and joins them in one line.

**Who took it** splits the cost over the main thread, sub-agents and runs. The prompt cache lives for 5 minutes or for an hour. A thread that pauses for longer finds it gone and has to write it again: `written again` says how often and how many tokens, `that cost` what the writing cost. It is no loss of that size: with a warm cache the same tokens would have been read, at the read price. The difference is `rewarm_extra_usd` in `--json`.

**The longest calls** are those of a minute or more. `ran` is the time from its start to its end, `waited` the time before it: behind another command, for your answer, or, for a call that was refused by a rule, all the time until it was. Two remarks can stand beside a call:

- `longer than it may run: the Mac may have been asleep`: a command ran more than 30 seconds over its own time limit, or over 10 minutes when it names none. The clock of the log goes on while a Mac sleeps, so such a call may look long and have run for a short time only.
- `with the time until you allowed it`: you were asked first, and the log does not say for how long.

**Failed and repeated** are counted, not judged. A call is repeated when the same agent made the same one before, with the same input. A test that is run again after a fix is one of them.

**API errors** are the ones Claude Code gave up on, plan limits included. A request that went well when it was sent again leaves only its time, added up over all agents: with several at once it can be longer than the clock.

## What it cannot know

- **Without its transcript** a session has its cost, percent, cache, turns and answers, and no time, calls or waits: Claude Code deletes old transcripts, and the transcripts of another computer are not read here. A line says so, and `--json` has null, never 0. When only a run misses its transcript, the time is not known, and the calls are those of the others.
- **What came after the logs were last read** is left out, in the transcript too, so that time and cost speak of the same work. A line has the time of that read.
- **A background command or monitor without an end in the log** is counted. How long it ran is not known, so sleep on it, if there was any, is in `between turns`.
- **What a session copied** from the one it was forked from or goes on from belongs to that one.
- **The percents are shared out by cost**, and claude.ai and computers Meter does not read use the same limit: see [window.md § How sure it is](window.md#how-sure-it-is).

## What it shows of your work

No text of a chat, no path, no error text and no input of a tool is in the output, with one exception that you ask for: `--commands` prints the first line of a command, 120 characters at most, on the terminal only. It is refused together with `--json`. <!-- claim: session-no-text -->

The names of the sessions are on the terminal, and in `--json` only with `--titles`: they can hold your words. `--json` always holds names of projects, tools (those of a connector too), models and types of agents. Look at them before you paste it somewhere.

## The object

`meter session --json` prints `corlecti-meter/session@1`; its schema is `src/contract/session.v1.schema.json`. Until version 1.0 a field may still change its name or meaning; the changelog then says so. New fields may be added: ignore what you do not know. Times are ISO in UTC, `timezone` is yours. `_ms` is whole milliseconds, `_usd` is to the cent, points are to a tenth. Money and points of the parts add up to their total. A cost is null where nothing has a price, points are null where nothing was measured.

- `generated_at`, `logs_read_at`: when it was made, and when the logs of this Mac were last read, or null.
- `session`: `session_id`, `project`, `host` (null: this Mac), `started_at`, `started_by` (`session_id` and `via`, or null), `first_at`, `last_at` (of the requests of all of it), and `title` with `--titles`.
- `transcripts`: `read` and `missing`, of the sessions in `use`.
- `use`: `cost_usd`, `points`, `requests`, `sessions` (itself and those below it with a request), `sub_agents`, `unpriced_tokens`, `compactions`.
- `windows`: each 5-hour window that has a reading and work of it: `starts_at`, `resets_at`, `points`, `share_pct`, `cost_usd`. `cost_outside_windows_usd` is the rest.
- `parts`: `main`, `subagents`, `runs`, each with `cost_usd`, `points`, `requests` and `cache`.
- `cache`: `write_5m`, `write_1h`, `rewrites` (requests that found the cache gone), `rewritten_5m`, `rewritten_1h` (tokens written again), `rewritten_usd` (what writing them cost), `rewarm_extra_usd` (that, less what reading them would have cost).
- `models`: `model`, `cost_usd`, `requests`, the most cost first.
- `step_minutes` and `steps`: `from`, `cost_usd`, `points`, `main_usd`, `subagents_usd`, `runs_usd`. A step without a request is left out.
- `heaviest`: the fields of a step, and `to`, `requests`, `agents_at_once` (the main thread, sub-agents and runs at work at one moment, at most), `model` (the one with the most cost), `cache`.
- `time`: `span_ms` is the sum of `main_ms`, `subagents_ms`, `runs_ms`, `asked_ms`, `asleep_ms` and `between_ms`. Beside the sum: `only_calls_ms` (at least one call ran, no model worked, and nobody was asked), and `asked_untold` with `calls` and `ms`.
- `turns`, of this session without its runs: `count`, `worked_ms`, `without_figure`, `without_figure_ms`, `answers` (moments you answered), `answered_ms` (the waits for them, without permissions you gave).
- `calls`: `count`, `failed`, `refused`, `stopped`, `no_result`, `repeated`, `repeated_after_failure`, `over_minute`, and `by_tool` with `tool`, `count`, `failed`, `refused`, `repeated`, `busy_ms` (the time at least one of them ran). A tool with an unusual name is `other`.
- `waits`, the 10 longest calls: `session_id`, `agent_id` (null: the main thread), `tool`, `started_at`, `ms`, `queued_ms`, `asked` (`told`: you were asked and that is not in `ms`; `untold`: `ms` may hold it; null: nobody was), `outcome` (`ok`, `failed`, `refused`, `stopped`, `no_result`), `over_own_limit`.
- `sleeps`, the 10 longest: `from`, `to`, `ms`, `on` (`command`, `monitor`, `wakeup`). `background_without_end`: how many background commands and monitors have no end in the log.
- `errors`: `count`, `limit_hits`, `by` with `error`, `status`, `count`; `retry_ms` (null when a session here has no cost figure of its own yet, or goes on from another one); `only_errors` with `turns` and `ms`: turns that hold an error and no request.
- `agents`, every sub-agent, those of the runs too: `agent_id`, `session_id`, `type`, `started_at`, `last_at`, `active_ms`, `model`, `cost_usd`, `points`, `requests`, `calls`, `failed`, `cache`. Those with the `session_id` you asked for add up to `parts.subagents`.
- `runs`: the fields that name a session, and `first_at`, `last_at`, `active_ms`, `cost_usd`, `points`, `requests`, `sub_agents`.
- With `--calls`: `call_list`, all calls by start with the fields of `waits` and `repeated`; `streaks`, the 5 longest runs of calls without a moment of yours in between: `from`, `to`, `ms`, `calls`, `failed`, `repeated`.

A question it cannot answer ends with exit code 2 and one sentence that says why: no such session, several that begin with these characters, or `current` outside Claude Code.

A page of one session to look at or to show is made by the skill `ask`: [two pages](artifact/README.md#two-pages).
