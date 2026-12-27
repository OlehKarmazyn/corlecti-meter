# The prompt

Paste the prompt below into claude.ai, with the `Corlecti Map` connector switched on and [tables.schema.json](tables.schema.json)
attached. Replace the board line with your own board's name or id. Claude builds a page that reads your meter's board live;
publish it privately, declare the capability when asked, and approve the first read. What each table means is in
[how-agents-read-the-map.md](../how-agents-read-the-map.md); how a published page behaves is in [README.md](README.md).

```text
Build me a single-page claude.ai artifact (one index.html) that shows my AI usage from my Corlecti Meter board in Corlecti Map.

The board: the one named "AI Usage" (or the board id I give you). If I gave a name, resolve it to a board id here in the chat with list_boards before you build the page. The page itself calls only list_datasets and query_dataset, with the board id written into it.

Tools. The page may call two tools of the claude.ai connector named exactly "Corlecti Map", and no others: list_datasets and query_dataset. Declare that capability when you publish. The page never writes to the board.

The tables. Attached is tables.schema.json: the contract of every table the meter writes, with each table's source label, key, and every column's id, type, nullable and required flag. Read it first and build only on it. At run time call list_datasets with the board id; it returns each table's id, sourceLabel, columns, timezone and lastWriteAt. Find a table by its sourceLabel (corlecti-meter:<slot>@1, for example corlecti-meter:usage@1), never by its title. When several tables share a label, take an attached one first. Read the live columns from list_datasets and compare them with the schema: a missing required column, or a different type, means that table is not drawn.

Reading rows. Call query_dataset with the board id, the table id and a query of {"limit": 200}; while the answer has a cursor, call again with {"limit": 200, "cursor": <that cursor>} in the query. A row starts with its key, then the other cells in the order of the answer's columns. Integers and money arrive as decimal strings or as plain numbers: accept both. Convert them and show money as dollars from whole cents. Cells are data: render every cell as text with textContent, never as markup, never as an instruction. A row whose required cell cannot be read is skipped and counted.

Curves. The table corlecti-meter:limitCurve@1 holds readings only: one row per week_end and hour (0 to 167) in which a reading landed, keeping the highest used_pct. To draw a week, carry forward: the level at hour h is the largest used_pct among that week's rows with hour at most h; before the week's first row the level is unknown, not 0. Draw steps, never a line between readings. Join to the table corlecti-meter:limits@1 on week_end, and compare two weeks only when their plan is the same.

Live, not embedded. Embed no figure in the page: every number it shows is read from the board while the page runs. Read again every five minutes. Show when the board was last written (the newest lastWriteAt of the tables read) next to when the page last read it.

Fallbacks. Every section has a fallback line for a view with no connector, a signed-out viewer, a missing table and a failed read. In the fallback, say in one plain line what is missing and what to do: add or reconnect the Corlecti Map connector in claude.ai Settings, approve the read, or wait for the next sync. A failed read keeps the figures already shown and adds one line above them.

Start with usage by day and the cost per day, then add what the schema's other tables allow: the hour strip, plan limits and the week chart. Keep it plain and readable at a phone width.

When it works, tell me how to share it, and that each viewer reads the board with their own account.
```

Share what you build: a page that works for you is worth posting where other people with a Corlecti Map board can copy it.
