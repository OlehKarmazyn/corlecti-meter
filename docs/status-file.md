# The status file

`status.json` holds the newest figures in one small file. Meter writes it for its menu, and any program of yours can read it: a status bar, a widget, a script that waits before a long run. Nothing is started and nothing is asked of a server.

It lies at `~/Library/Application Support/corlecti-meter/status.json`; the config key `statusPath` or the variable `METER_STATUS` puts it elsewhere. The background job writes it after each read of the logs, and also when the plan limits or the list of waiting sessions change; `meter status` writes it now, and `meter status --dry-run` prints the same and writes nothing.

- **It is replaced whole.** A new file is written beside it and takes its name, so you never read half of one. Watch the folder, not the file: a watcher that holds the file keeps looking at the old one.
- **Only your macOS account can read it.** It has names of projects, so think before you copy it somewhere.

## What stays

For as long as `schema` is `corlecti-meter/status@1`, the fields in this table keep their name, their unit and their meaning. Fields are only added: ignore what you do not know. Any field but `schema` and `generatedAt` can be absent, and an absent one or a null means "not known", never 0. Another `schema` is another file: do not read it as this one.

Times are ISO in UTC. `[]` stands for each entry of a list.

| Field | What it says |
|---|---|
| `schema` | `corlecti-meter/status@1` |
| `generatedAt` | when the file was written |
| `today`, `last7`, `last30` | three periods in whole days of your time zone, today included. Each has the fields that the next rows name for `today` |
| `today.cost_usd` | the API-equivalent cost in dollars; null when nothing in it has a price |
| `today.requests`, `today.prompts`, `today.sessions` | how many |
| `today.unpriced_tokens` | tokens of models without a price: they are in no cost |
| `today.tokens.input`, `today.tokens.output`, `today.tokens.cache_read`, `today.tokens.cache_write` | tokens by kind; `output` is a lower bound |
| `lastIngestAt` | when the logs were last read; null: never |
| `timezone` | your time zone, the one the days are cut in |
| `rhythm.readLateSeconds` | the age in seconds from which on the file counts as old |
| `limits` | the plan limits; absent while `limits.enabled` is off |
| `limits.fetchedAt` | the time of the newest reading; null without one |
| `limits.windows[].window` | `five_hour`, `seven_day`, or `seven_day_<name>` for a part of the plan with a week of its own |
| `limits.windows[].utilization` | percent used, 0 to 100 |
| `limits.windows[].resetsAt` | when the window ends; null when the reading did not say |
| `limits.problem.reason`, `limits.problem.since` | why the figures are not current, in words, and since when; `limits.problem` is null when they are |
| `waiting` | the sessions of Claude Code that have been silent for long while something they set going has not ended |
| `waiting.afterMinutes` | the minutes of silence from which on a session is named |
| `waiting.sessions[].project`, `waiting.sessions[].kind`, `waiting.sessions[].inSubAgent`, `waiting.sessions[].openedAt`, `waiting.sessions[].since`, `waiting.sessions[].certainty`, `waiting.sessions[].until` | who waits, for what and since when, with the meanings of [`meter waiting --json`](waiting.md#the-object). An empty list: nobody waits |
| `rateLimit.hits`, `rateLimit.lastAt`, `rateLimit.resetsAt` | how often a request was refused by a limit in the last 7 days, when last, and when that limit resets, if the log said so; `rateLimit` is null when none was |
| `warnings` | sentences for a person, for example that a folder could not be read. Show them; do not parse them |

Everything else in the file belongs to Meter's own menu and can change with any version, `targets`, `display` and `notify` among it. All of it is described in [contract-period-v1.md § `status@1`](contract-period-v1.md#status1).

## Three ages

A file that is there can still be old, and its parts age by themselves.

1. **The file**, by `generatedAt`. It is old when that is more than `rhythm.readLateSeconds` back (an hour, when the file does not say), and when it is more than ten minutes in the future: a clock was wrong. Then the job does not run, and nothing in the file speaks of now.
2. **The use**, by `lastIngestAt`. The file can be new while the logs were not read: a change of the limits writes it too. The costs and counts are as of that time.
3. **The limits**, by `limits.fetchedAt`. Readings come with the answers of Claude Code, so without work there is no new one. A window whose `resetsAt` has passed says nothing about the one after it: treat its percent as not known, not as 0.

`waiting` counts only while the file is not old. When the field is absent it could not be told who waits, or the source is off: that is not "nobody waits".

## An example

The percent of the weekly limit, `old` when the file is, `not known` without a figure that still counts:

```sh
node -p 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")), now = Date.now();
  const late = (s.rhythm?.readLateSeconds ?? 3600) * 1000, age = now - Date.parse(s.generatedAt);
  const week = s.limits?.windows.find((w) => w.window === "seven_day" && Date.parse(w.resetsAt) > now);
  s.schema !== "corlecti-meter/status@1" ? "not known" : age <= late && age >= -600000 ? (week ? week.utilization + "%" : "not known") : "old"' \
  ~/Library/"Application Support"/corlecti-meter/status.json
```
