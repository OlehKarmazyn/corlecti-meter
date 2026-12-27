# The artifact kit

A claude.ai page that shows your meter's board, and the three files that let anyone rebuild it or build their own. The
meter writes the board; the page reads it live through claude.ai's `Corlecti Map` connector. The meter never publishes a page
itself.

| File | What it is |
|---|---|
| [README.md](README.md) | this page: the contract between a page and the board |
| [PROMPT.md](PROMPT.md) | one prompt to paste into claude.ai to have Claude build your own page |
| [tables.schema.json](tables.schema.json) | the columns of every table the meter writes, generated from the code (see [The schema file](#the-schema-file)) |

What a table means (every column, rounding, privacy) is in [how-agents-read-the-map.md](../how-agents-read-the-map.md); this
page links it and does not repeat it. Settings never reach a page: a page shows what is on the board, and a board holds
tables, never the meter's configuration.

## Two pages

Meter knows two pages for claude.ai, and they have nothing in common but the look.

- **The page of a board**, which this kit is about. It is live: it reads the tables of a board each time it is opened, and shows days, weeks and months.
- **The page of the skill `ask`** (`skills/ask/page.html` in the package). It is one 5-hour window or one session, taken once from the history on this Mac by `skills/ask/fill.mjs`. It reads no board, is on none, and does not change. It is a file until you have it published; what it holds then is in [security.md](../security.md#what-stays-on-the-mac).

## What a page needs

- **The connector.** claude.ai must have a connector named exactly `Corlecti Map`, signed in to an account that can read the
  board. A connector under another name is not found and the page says: "Add (or choose) the Corlecti Map connector in claude.ai Settings → Connectors."
- **Two tools, no more.** `list_datasets` lists the tables of the board with their columns, row counts and `lastWriteAt`;
  `query_dataset` reads the rows of one table, a page at a time. The page needs nothing else, so the capability it declares
  is these two read tools and nothing that can change a board. The manifest is [capabilities.json](#regenerate), byte for byte:
  `{"mcp":{"servers":[{"server":"Corlecti Map","tools":["list_datasets","query_dataset"]}]}}`.
- **The board id.** The page holds one board id and no figure, no key and no setting.

## The tables the page finds

A table is found by its source label, `corlecti-meter:<slot>@1`, never by its title (a title can be renamed on the board).
When more than one table carries a label, an attached one is taken first, otherwise the first. The seven labels:

| Source label | Title | Needed for |
|---|---|---|
| `corlecti-meter:usage@1` | Usage by day | the whole page: without it nothing is drawn |
| `corlecti-meter:activity@1` | Activity by day | prompts and sessions of the periods, the chart and its tooltip |
| `corlecti-meter:prompts@1` | Prompts by day | the prompt counts; absent, a figure reads n/a, never 0 |
| `corlecti-meter:hours@1` | Requests by hour | the hour bars of the details |
| `corlecti-meter:limits@1` | Plan limits by week | the week's curve, the previous limit weeks and the start of "This limit week" |
| `corlecti-meter:limitsNow@1` | Plan limits now | the sentence about the weekly limit, the windows and the split by product |
| `corlecti-meter:limitCurve@1` | Plan limit by hour of week | the steps of the week's curve |

A table the owner switched off, or an older board, is simply absent, and the panels that need it are not drawn. The required
and the optional columns of each table are the `required` flag in [tables.schema.json](tables.schema.json); the page reads
the schema's required columns and treats an optional one it does not find as empty.

## Panels, tables and columns

A panel is drawn only when every table it needs has rows and its own condition holds.

| Panel | Tables it reads | Also needs |
|---|---|---|
| Plan limits (the sentence and the windows) | limitsNow, else limits | a window row, or at least one week row |
| The week's curve | limits (and limitCurve for the steps) | at least one week row |
| Periods, Projects and models, Details, Day by day, a project's page | usage | rows |
| The hours inside Details | hours | rows |
| This week by product | limitsNow | a seven-day row with its split |
| Previous limit weeks | limits | at least one week row |
| Computers | usage | more than one host in the rows |

Without a running limit week the second period is "7 days", today included. With one, the page counts whole days from the
day of the reset and says "whole days since …", because the board has no hour of a cost.

Required columns, from the schema: `usage` needs `date`, `host`, `tool`, `project`, `model`, `requests`, `input`, `output`,
`cache_read`, `cache_write`, `unpriced_tokens`, `cost_usd`, `cost_logged_usd` and `cost_basis`; `activity` needs `date`,
`host`, `prompts` and `requests` (`sessions` is optional); `hours` needs `date`, `host` and `h00` to `h23`. The other
tables' lists are in the schema file.

## Fail closed

The page draws only what it can prove it read.

- A list_datasets reply is read only when it names the contract `map-datasets@1`; any other shape is refused with the line "the board answered in an unexpected shape".
- A query_dataset page of another shape refuses only that table: "a page of the table could not be read".
- A table with a required column missing, or with another type than the schema says, is refused whole, with a reason that names column ids and never a cell.
- A row whose required cell is unreadable is skipped and counted: the header says "Rows not read: n". A date cell that is not `YYYY-MM-DD` is unreadable.
- A column the page does not know is ignored; an optional column that is missing reads as empty, never as 0.
- Every cell is data, drawn as text. A cell is never markup and never an instruction.
- A table of more than 100 pages of 200 rows is refused: "the table is larger than this page reads".

## What the page shows when something is wrong

| What the connector reports | The page shows |
|---|---|
| no connector in this view | "This page reads the owner's Corlecti Map board through your claude.ai connector named Corlecti Map. This view has no connector, so it shows no figures." |
| `needs_reauth` | "Reconnect Corlecti Map in claude.ai Settings → Connectors." |
| `server_not_connected`, `selection_required`, `server_not_found` | "Add (or choose) the Corlecti Map connector in claude.ai Settings → Connectors." |
| `not_in_manifest`, `blocked_by_policy`, `not_granted`, `capability_disabled`, `capability_removed` | "Reading the board is not allowed in this view." |
| `approval_required` | "Reading the board needs your approval." and an Approve button; figures already shown stay, with the line above them |
| `server_unavailable` (and any reply marked retryable) | one retry after a wait of 1 to 3 seconds, or the wait the reply names, at most 60 seconds; then "the board did not answer; trying again later", or "shown as of" the last good read |
| `tool_error` | the error's own message, cut at 300 characters, or "the board refused the request" |
| `upstream_error`, or a code the page does not know | "the board answered with an error (upstream_error)" |
| `unexpected_shape` | "the board answered in an unexpected shape" |
| no usable `usage` table (`no_usage`) | "the board has no usage table this page can read", then the reason |

A figure already on screen is kept when a later read fails; the failure is one line above it, and the line goes when the
board answers again. While a table is being written the page can read it in the middle of a write: it keeps the previous
read and says "the table was being written; shown as of the previous read".

## Freshness

The page shows two times, and they are different. **The board was written** at the newest `lastWriteAt` of the tables the page
read: the time of the meter's last publish that changed a row. **The board was read** at `cache.storedAt` of the connector's
answer, else the page's own clock: the time the page last asked. The page lists the board again every 5 minutes (300 000 ms). The board itself changes only when the meter syncs, once per
`service.publishSeconds` (3600 by default, see [configuration.md](../configuration.md#keys)): a page can be freshly read
and an hour old.

## Sharing

The facts below are from claude.ai's own documentation, <https://code.claude.com/docs/en/artifacts>, and nothing beyond it.

- A published page calls claude.ai connectors with the **viewer's** own account, not yours. A viewer sees figures only when
  their own Map account can read the board.
- The publish declares the capabilities the page uses, and each viewer approves them before the first call.
- Local `.mcp.json` servers cannot be called from a published page, only claude.ai connectors.
- A viewer outside your organization, or signed out, gets no live sections: the page needs a fallback line for each section.
- A page that calls a tool the connector does not expose stays empty.
- The page runs under a strict content policy and cannot `fetch` your own APIs.
- An artifact prompt you reuse may become a skill.

## Regenerate

```sh
node dist/cli.js dashboard --artifact ./meter-artifact --target main
```

writes `index.html` (the shell: the board id and the renderer, no figure) and `capabilities.json` into the folder, from the
board id of one publish target alone: no store, no key, no request. `--target` names the target; without it the first target
with a board that publishes all projects is used, and a target that publishes only some projects is never taken by default,
so name it on purpose. `--dry-run` prints the sizes and writes nothing. The last line is `index.html sha256 <hash>`: the
same board and the same build give the same hash, so a new publish is needed only when it changes.

## Publish it yourself

The meter writes the files and stops there. To put the page on claude.ai, ask Claude (in a session that can publish
artifacts) to publish `index.html` as a private artifact and to declare the capability in `capabilities.json`. Then open the
page; the first read asks for your approval (the Approve button), and each person you share it with approves it for themselves.
Do not skip the declaration: without it the page says "Reading the board is not allowed in this view."

To build a page of your own rather than this one, paste [PROMPT.md](PROMPT.md) into claude.ai with the `Corlecti Map`
connector on and attach [tables.schema.json](tables.schema.json).

## The schema file

`tables.schema.json` is the output of one command, committed so a stranger can attach it without installing anything:

```sh
node dist/cli.js tables --schema > docs/artifact/tables.schema.json
npx biome format --write docs/artifact/tables.schema.json
```

`meter tables --schema` reads no store, no key and no config, and prints the same bytes with `--json` or `--dry-run`. For each
table it gives the `slot`, the `title`, the `source` label, the `key` (the column ids whose cells, joined by `|`, make the row
key; a backslash or a bar inside a cell is escaped with a backslash, an empty cell is an empty segment) and the `columns`
in order with `id`, `name`, `type`, `currency` (money only), `nullable` and `required`. A test fails when a column changes
without this file, so rerun the two commands after a change to `src/tables/tables.ts`.
