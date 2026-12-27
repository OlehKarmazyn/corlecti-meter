# Contract `corlecti-meter/period@1`

The shape of one usage period, as the meter builds it for `meter query --json`, `meter status` and the dashboard. A Map board does not hold this record as JSON: its history is in the data tables `Usage by day` and `Activity by day` and its text blocks hold figures and tables, no JSON. The types are in `src/contract/period.ts` and the JSON schema in `src/contract/period.v1.schema.json` is the source of truth for readers. How to read a record to answer questions is in [how-agents-read-the-map.md](how-agents-read-the-map.md); this page is the field reference for people who write code against it.

## Rules for a reader

1. Check `schema`. The only value you may read is `"corlecti-meter/period@1"` (`PERIOD_SCHEMA`); refuse any other, it is a newer contract.
2. Ignore fields you do not know. Evolution is additive: a new field is optional for readers.
3. A `null` cost is unknown, never zero.
4. Do not sum the fields named in `non_additive`.

## Kinds and the `period` string

| `kind` | `period` | Covers |
|---|---|---|
| `month` | `YYYY-MM` | one local calendar month |
| `day` | `YYYY-MM-DD` | one local day |
| `today` | `YYYY-MM-DD` of today | today so far |
| `last7` | `YYYY-MM-DD` of the first day | the 7 local days ending today |
| `last30` | `YYYY-MM-DD` of the first day | the 30 local days ending today |
| `activity` | `YYYY-MM` of the first month with a prompt | prompts and requests per day for the whole history; a smaller shape, see the end of this page |

Every day and hour is in the zone `tz` (an IANA name). `periodWindow` in `src/rollup/time.ts` makes the windows; a day start is verified against the zone's rules, so a zone that jumps at local midnight still gets whole days.

## Fields of a usage record

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `corlecti-meter/period@1` |
| `period`, `kind`, `tz` | string | see above |
| `sources[]` | `{host, tool, coverage}` | who contributed; `host` is the host label, `tool` is `claude_code` today, `coverage` is `full`. This computer comes first and is always listed; a pulled remote (config `remotes`) follows, sorted by label, when it has rows in the period |
| `totals` | object | the whole period, below |
| `rows[]` | `PeriodRow` | one row per `host` x `tool` x `project` x `model`; for the additive fields the rows add up to `totals` |
| `days[]` | `PeriodDay` | one entry per local day of the period that has usage (a day without a request, a cost or a prompt is absent), below |
| `non_additive` | string[] | `["sessions", "projects"]`: distinct counts that double-count when summed |
| `pricing_version` | string | the date of the price table the costs were computed with |
| `calibration` | `{factor, window, by_model}` | informational, see [Calibration](#calibration) |
| `rate_limits` | `{hits, last_reset_at}` | HTTP 429 count in the period and the latest reset time announced (UTC instant or `null`) |
| `trend` | `{previous_period, cost_usd, requests, cost_change_pct}` | the previous period of equal length and the change against it |
| `generated_at` | string | UTC instant the record was built; left out of the change check, so it never causes a rewrite alone |
| `warnings` | string[] | present only when there is something to say (size, merged names, unpriced models, a cost figure that no period could hold) |
| `omitted` | string[] | parts the publisher left out: `days[].rows` (size) and `days[].by_hour` (a target with `byHour: false`), each independent of the other |
| `settings` | `{tz, host, projects}` | the settings the record was written under; records with equal `settings` line up day by day |

`totals`: `cost_usd`, `cost_logged_usd` (numbers or `null`), `cost_basis` (`cc_allocated`, `logged_calibrated`, `logged` or `mixed`), `requests`, `prompts`, `tokens` (`input`, `output`, `cache_read`, `cache_write`), `unpriced_tokens`, `sessions`, `projects`.

`PeriodRow`: `host`, `tool`, `project` (a display name, never a path), `model` (the id as logged; `unknown-model` when the id holds a slash or a backslash, starts with `.` or `~` or holds a control character), `requests`, `cost_usd`, `cost_logged_usd`, `input`, `output`, `cache_read`, `cache_write`, `unpriced_tokens`, and optionally `cost_basis` (one of the `totals.cost_basis` labels; only on the unfolded day rows written for data tables, absent in every map block).

`PeriodDay`: `date`, `cost_usd`, `cost_logged_usd`, `requests`, `prompts`, `by_hour` (24 integers: requests per local hour; a DST repeat is folded into one hour) and `rows` (the day's ten largest project x model rows by cost plus one `other` row, so that they add up to the day).

The schema makes `days[].by_hour` required unless `omitted` names `days[].by_hour`, and `days[].rows` required unless `omitted` names `days[].rows`. A usage record always has `sources`, `totals`, `rows`, `non_additive`, `pricing_version`, `calibration`, `rate_limits` and `trend`.

## Money

- `cost_usd` is API-equivalent dollars, rounded to cents. For a session that has Claude Code's own cost figure it is that figure spread over days and projects in proportion to list-price cost (`cc_allocated`). A session without a figure is priced at list price times a calibration factor (`logged_calibrated`), or at list price alone when no factor exists (`logged`). A figure below half of the list price of the session's own logged tokens counts as no figure (it covers only part of the session), so that session is priced the same way; so is a forked session, whose figure holds the cost of its source again. `cost_logged_usd` is always the list price of the logged tokens.
- Costs are rounded once, inside each local day, by largest remainder (`largestRemainder` in `src/rollup/cents.ts`). A longer period adds up the cents of its days, `trend.cost_usd` too, so rows, days and totals are three partitions of one total and reconcile to the cent, also with a sum of the `Usage by day` table over the same days.
- `cost_usd` is `null` when everything in that scope is unpriced: in `totals`, in a day, in `trend.cost_usd`; `trend.cost_change_pct` is `null` when either side is `null`, when either side has a request without a price (its cost is then only a part), and when the previous period starts before the store's first day with usage (so the comparison with a first, partly covered month is `null` too); `trend.cost_usd` and `trend.requests` still hold what was counted. A model without a published price is never guessed: its tokens go to `unpriced_tokens`.
- A row with `model: "unplaced"` carries the cost figure of a session that has no request rows. `project: "other"` with `model: "other"` is the remainder of a day beyond its ten largest rows.
- `output` is a lower bound: transcripts hold a placeholder for streamed output until the final copy, and the store keeps the largest value it saw per request.
- `today`, `last7` and `last30` count prompts from the first day with usage in the store: Claude Code keeps its list of prompts longer than the chats, and a prompt from before that day has no cost or request beside it. `day`, `month` and `activity` keep every prompt, so in a history younger than a rolling window the window can hold fewer than the sum of its `Activity by day` rows.
- The price table holds the standard price of each model, and for a price that changed the time the new one holds from: every token is priced at the price of its own time. Two dearer rates are not in it: Claude Haiku 5.5 on prompts over 100,000 tokens (5x) and fast mode (2x). A session with Claude Code's own figure is not affected, the figure already holds them; for a session without one the logged cost is a lower bound.

## Calibration

`calibration.factor` is Claude Code's own cost figure over the logged list-price cost, measured over the 30 days ending at the period's end (`calibration.window`), overall and per model (`by_model`). It is informational: it is not the factor any figure was computed with. Each day's `logged_calibrated` cost uses the factor of the 30 days ending at that session's last day (`rollupInputs` in `src/rollup/read.ts`), so one day costs the same in the month block, in `Today`, in `Last 7 days` and in `status.json`. Do not re-derive costs from `calibration`.

## `omitted`, `warnings` and `settings`

- A usage record whose JSON would be over 48 KB loses `days[].rows`, names it in `omitted` and says so in `warnings`; day totals and `by_hour` stay (see [change-the-map-layout.md](change-the-map-layout.md)).
- A target with `byHour: false` drops `days[].by_hour` and names it in `omitted`.
- `settings.projects` is the first 12 hex characters of a SHA-256 over the project list and the aliases (and `byHour: false` when the target publishes without hour counts); builds that still made month blocks wrote it into every month and Activity record; no block carries it now. A record without `settings` was written by an older build or edited by hand.

## Example

A small month record, as `meter query --json` prints it (rows and days shortened to one each):

```json
{
  "schema": "corlecti-meter/period@1",
  "period": "2026-10",
  "kind": "month",
  "tz": "Europe/Berlin",
  "sources": [{ "host": "macbook-pro", "tool": "claude_code", "coverage": "full" }],
  "totals": {
    "cost_usd": 12.34,
    "cost_logged_usd": 11.9,
    "cost_basis": "cc_allocated",
    "requests": 120,
    "prompts": 14,
    "tokens": { "input": 1000, "output": 2000, "cache_read": 50000, "cache_write": 3000 },
    "unpriced_tokens": 0,
    "sessions": 3,
    "projects": 1
  },
  "rows": [
    {
      "host": "macbook-pro", "tool": "claude_code", "project": "my-app", "model": "claude-opus-5-5",
      "requests": 120, "cost_usd": 12.34, "cost_logged_usd": 11.9,
      "input": 1000, "output": 2000, "cache_read": 50000, "cache_write": 3000, "unpriced_tokens": 0
    }
  ],
  "days": [
    {
      "date": "2026-10-01", "cost_usd": 12.34, "cost_logged_usd": 11.9, "requests": 120, "prompts": 14,
      "by_hour": [0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 30, 20, 10, 10, 10, 10, 0, 0, 0, 0, 0, 0, 0, 0],
      "rows": []
    }
  ],
  "non_additive": ["sessions", "projects"],
  "pricing_version": "2026-10-08",
  "calibration": { "factor": 1.2, "window": { "from": "2026-09-02T22:00:00.000Z", "to": "2026-10-02T22:00:00.000Z" }, "by_model": { "claude-opus-5-5": 1.2 } },
  "rate_limits": { "hits": 0, "last_reset_at": null },
  "trend": { "previous_period": "2026-09", "cost_usd": 10, "requests": 100, "cost_change_pct": 23.4 },
  "generated_at": "2026-10-02T10:00:00.000Z",
  "settings": { "tz": "Europe/Berlin", "host": "macbook-pro", "projects": "0123456789ab" }
}
```

## The activity record

`kind: "activity"` has only `schema`, `period`, `kind`, `tz`, `days[]` of `{date, prompts, requests}`, `generated_at` and `settings`: no `totals` and no `rows`. The schema forbids `totals` and `rows` on it.

## `status@1`

What of it a program of your own can rely on, and how to tell that it is old: [status-file.md](status-file.md).

`status.json` (`corlecti-meter/status@1`, `src/contract/status.v1.schema.json`, built by `buildStatus` in `src/contract/status.ts`) is what the menu bar reads: `generatedAt`, the windows `today`, `last7` and `last30` (`{cost_usd, requests, prompts, tokens}`, where `tokens` is the period's `totals.tokens` and `output` in it is a lower bound; `tokens` is absent in a file of an older build, and the menu bar then shows `output n/a`), `lastIngestAt`, `lastPublishAt`, `rateLimit`, `valueMultiple`, `mapUrl`, `timezone` (the configured IANA zone, optional: the menu bar dates the slots of its spark line in it), `targets[]` (name, `mapUrl`, `lastPublishAt`, `lastRun`, `projectsMode`, which is `all` for a target that publishes every project and `list` for one that names them (a file of an older build lacks it, and a reader treats that as `list`), and every project with its 30-day cost and whether the target publishes it; `items`, optional: each table switch of the target with its config value `on` and whether the target really receives it, `sent`; `limits.publish`, optional, is the config switch for plan-limit tables), `remotes` (optional: the enabled remotes whose last pull failed, each `{label, since}` with the time of the first failure since the last pull that worked; absent when none failed, so a config without remotes never has it), `limits` (optional: the plan limits; in it `forecast`, `{verdict, text, resetsAt}`, is what the page says of the running week, and `idle`, `{since, until}`, that the logs hold no use since the newest reading; how sure the sentence is: [forecast.md](forecast.md)) and `warnings`. Its top level is camelCase; the windows use the snake_case of the period contract.

`figures` (`at`, `of`) says when everything but `limits` was counted, and holds a hash of what it was counted from: the job reads it to tell whether writing the limits alone is enough. `unknownSettings` lists what the config holds that this copy of the meter does not know, one sentence each; it is there only then, and nothing is published meanwhile. Two fields are about sessions that wait. `notify` is `{asleepMinutes, sessionDone, sessionAsks, hooks}`: the minutes of the notification about one, null while it is off (absent only in a file of an older build); whether the notices that a session is done and that it waits for you are on; and what became of the hooks of Claude Code they come through (`installed`, `not installed`, `by hand`, `switched off`, or a sentence about what is gone). Its optional `problem`, `{reason, since}`, says that a notification is switched on and does not come. `waiting` is `{afterMinutes, sessions}`, looked up at `generatedAt`: the sessions of Claude Code on this Mac that had been silent for `afterMinutes` or longer, the ones that cannot go on by themselves first, then the longest. Each has `project` (display name; null: the history does not know the session), `kind` (`command`, `tool`, `background_command` or `wakeup`), `inSubAgent`, `openedAt`, `since`, `certainty` (`waits` or `runs`) and `until` (when a wake-up is due, else null), with the meanings of [`meter waiting --json`](waiting.md#the-object) and no session id. An empty list says that nobody waits; no `waiting` at all, that it could not be told, that the Claude Code source is off, or that an older build wrote the file.

Two optional flags are written only when they hold: `noLogs: true` (this Mac has no Claude Code log yet, so a missing ingest is no failure) and `targets[].board: false` (a Map target without a board id: nothing is published there).

Besides those four fields, every window may carry, all optional (a file of an older build lacks them, and a reader shows nothing for a missing one): `sessions` and `unpriced_tokens` (the period's totals); `top_projects` and `top_models` (at most 5 of `{name, cost_usd, requests}`, most expensive first, `cost_usd` null when everything of the entry is unpriced, never 0; built with `groupRows` over the period-level rows, so the day remainder `other` never appears). `last7` and `last30` also carry `trend` (`{previous_cost_usd, cost_change_pct}`, copied from the period's `trend`, nulls kept) and `daily` (`{date, cost_usd}` per day in date order; it is sparse like the period's `days[]`: a day with no usage is absent, so a missing date means no usage, not unknown, and a reader that draws a chart fills the gap itself). `today` instead carries `by_hour` (24 integers, requests per local hour, absent when the day has none) and no `trend`, because its previous period is the whole of yesterday and a percentage against it would mislead.
