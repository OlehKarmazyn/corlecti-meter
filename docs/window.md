# Where the 5-hour limit went

`meter window` answers one question: the 5-hour limit is used up, what used it? It reads the store on your Mac, changes nothing and sends nothing.

```sh
meter window                      # the running window, or the newest one there is a reading of
meter window --at 14:30           # the window that held 14:30 (its latest passing)
meter window --at "2026-11-12 14:30"
meter window --list               # the newest 20 windows, each with its heaviest session
meter window --json               # the same as an object, for a script or your agent
```

It needs readings of the plan limits: the status line of Claude Code brings them (`meter statusline install`), see [configuration.md § Plan limits](configuration.md#plan-limits). With the limits off (`limits.enabled`) no new reading comes, and the command says so.

## How to read it

The first table is **when**: how many points of the limit were used between two readings, what the work cost, and the session that took most of it. A row runs from one reading to the next: about ten minutes when readings are dense, hours when there were none in between. Nothing is known about the time inside a row but its cost.

The second table is **who**, the ones that took the most of the limit first:

| Column | What it says |
|---|---|
| `limit` | the part of the 5-hour limit this session took, an estimate |
| `cost` | its API-equivalent cost inside the window |
| `sub-agents` | the part of that cost its sub-agents took |
| `runs` | how many sessions it started from a program (`claude -p`), at every level; their use is counted with it |
| `project`, `began`, `session` | the project, when the session began, the first 8 characters of its id (`claude --resume` takes the whole id, which `--json` has) |
| `name` | the name you or Claude Code gave the session. It is read from the transcript at that moment and stored nowhere |

A session opened in a window of its own by another one is counted by itself: you see it, and can close it.

## On the page

`meter dashboard` has the same answer under the limits, in the block "Where the 5-hour limit went": one sentence about the running window, or the newest one there is a reading of. Pick another of the newest 20 beside the title. Behind "By time and session" are the curve, the sessions and the notes.

- **The curve** has a dot per reading. Readings up to 20 minutes apart are joined by a solid line; a dashed one says that there was no reading in between. Nothing is drawn after the newest reading. Point at a step, or walk with the arrow keys, to see what it used, what it cost and who took most of it.
- **The sessions** are the 8 that took the most, the others in one line. A number under `Runs` opens the session itself and its heaviest runs, 10 rows at most.
- **The rows add up to the total.** What was used while Meter saw no work has a row of its own above it, and so has what was used since the logs were last read, and what is left for models without a price.
- **With a model without a price in the window** the sentence names no percent of a session: that model may have used the most.
- **`Copy command`**, under `Open again`, copies `claude --resume` with the whole id; it works from any folder. A session of another computer has no such button.

While the newest window is on show and an earlier one was used up, the button `Last used up` leads to that one; `meter window` prints the command for it.

The page has no names of sessions, only their ids. All of it stays on your Mac: the page on claude.ai and the tables of a board do not have it. <!-- claim: window-stays-here -->

## How sure it is

- **The points are shared out by cost.** Anthropic says how much of the limit is used, not by what. Meter splits the points by the API-equivalent cost of each session inside this window. On the days it was tried on, the cost explained the growth of the limit well, but a point of the limit has no fixed price.
- **Other use is not seen.** claude.ai and computers Meter does not read use the same limit, so a session's part may be smaller than the table says. What was used while Meter saw no work at all is named in a line of its own, and no session gets it.
- **Points given back** count as used, so a window can say more than 100%, and a line names them. Only the usage endpoint or a typed reading can say so: in the status line a lower figure is nearly always an idle session's old one. With the status line alone, points given back are therefore not seen, nor what is used after them until it passes the old level; an endpoint that was not asked for a long time before them can miss them too. A reading you type, `meter limits record 24 --window five_hour`, sets it right.
- **A limit reset before its time** ends its window there, so a window can be shorter than five hours, and the work after it is in the next one alone. What was used between the last reading and the reset is not known: readings come about every ten minutes.
- **Use since the logs were last read is not known yet.** Readings of the limit come every few minutes, the logs are read less often. What was used in between belongs to no session until they are read again: a line gives its percent and the time of that read, and its rows of the first table say `not read yet`. `meter ingest` reads the logs. The time is of the last read of this Mac that left no file out. A computer added as a remote is read in the same run; when its logs could not be fetched, its use counts as not seen. A reading up to two minutes after the read began counts as explained, since a run reads the logs first and the limits right after.
- **After an update** that reads more from the logs, a line says that the runs of a session are not joined to it yet, until all logs are read once more.
- **After the newest reading** there is cost and no percent yet. Work done at 100% (extra usage) moves no percent. A session with only such work says `n/a`; `≈0.0%` is a part that was measured and is small.
- **A model without a price** has its tokens named and no cost (`n/a`, never $0). What it used of the limit is then in the percents of the other sessions, so those are too high. When no other session has a percent, it is in none.

## The object

`meter window --json` prints `corlecti-meter/window@1`; its schema is `src/contract/window.v1.schema.json`. New fields may be added: ignore what you do not know. Times are ISO in UTC, `timezone` is yours.

- `window`: `starts_at`, `resets_at`, `running`, `used_points`, `given_back_points`, `unseen_points` (used while Meter saw no work), `logs_read_at` (when the logs of this Mac were last read, or null), `not_read_points` (used after that, in no session and not in `unseen_points`), `not_read_from` (the newest reading that the logs explain when there is a newer one, else null), `read_at` (the newest reading that counts), `full_at` (when 100% was reached, or null).
- `totals`: `cost_usd`, `cost_without_points_usd` (after the newest reading that the logs explain, or at 100%), `requests`, `sessions`, `unpriced_tokens`.
- `steps`: `from`, `to`, `points`, `cost_usd`, `top_session_id`. A step runs from one reading to the next, about ten minutes when readings are dense. The points of all steps add up to `used_points`. From `not_read_from` on `cost_usd` is null.
- `families`: a session with everything it started. `session_id`, `project`, `host` (null: this Mac), `started_at`, `started_by` (`session_id` and `via`, or null), and its use: `points`, `share_pct`, `cost_usd`, `subagent_cost_usd`, `requests`, `cache_write_5m`, `cache_write_1h`, `unpriced_tokens`, `first_at`, `last_at`. Under `sessions` the same for each session of it, the root included when it worked in the window. The points of the families, `unseen_points` and `not_read_points` add up to `used_points` (when nothing of the work lacks a price), and the costs to the total: to a tenth of a point and to the cent (`subagent_cost_usd` is rounded by itself). A cost is null where there was work and nothing of it has a price. `points` and `share_pct` are null there too, and where all the work with a price came after the newest reading that the logs explain, or at 100%; a small measured part is 0.
- `title` is there only with `--titles`. It can hold your words, so think before you paste it somewhere.

`meter window --list --json` prints `corlecti-meter/windows@1`: `windows`, each with the fields of `window`, its `cost_usd` and `top` (the heaviest session, or null).

A question it cannot answer ends with exit code 2 and one sentence that says why: no reading yet, or no window at that time.

What one of these sessions did, call by call: `meter session <id>` ([session.md](session.md)).

A page of one window to look at or to show is made by the skill `ask`: [two pages](artifact/README.md#two-pages).

The sessions of a day, a month or any other period, over all its windows, are in `meter query --by session`: the same rows with their cost, their part of the 5-hour limit (100% is one whole window, so a day can have more) and their names.
