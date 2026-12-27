# Add a source

A source reads the local logs of one AI tool and hands the store its rows. Claude Code is the only source today (`src/sources/claude-code/`); `src/sources/codex/` is a stub folder with a README. This page is the recipe for the next one.

Only the source interface is general today. Plan limits and prompts are Claude Code only: the limits are read outside `Source` (`src/sources/limits/`), prompt counts are not split by tool, and the rollup writes `claude_code` into every record (`TOOL` in `src/rollup/rollup.ts`). A second source therefore needs changes beyond this interface before its figures are told apart.

## The interface

`Source` in `src/sources/types.ts`:

| Member | Contract |
|---|---|
| `name` | the tool name stored in the `tool` column of every row it produces (`claude_code` today, `TOOL` in `src/sources/claude-code/parse.ts`); it also appears as `sources[].tool` and `rows[].tool` of the published record |
| `discover(root, unread)` | the files under `root` worth reading, each as `SourceFile` `{path, size, mtime}` with `mtime` in whole milliseconds. `unread(path)` is called for a file or folder that is there and cannot be looked into; only "not there" is empty |
| `parse(file)` | everything one file yields, as `ParsedFile` `{requests, events, prompts, sessions, skippedLines}`, and `notUnderstood` when there were records of an unknown format |

The row types are `RequestInput`, `EventInput`, `PromptInput` and `SessionInput` in `src/store/index.ts`; a source returns them and never writes SQL. A source imports `src/store/` and nothing from `src/sinks/`, `src/rollup/` or `src/cli/`.

## What the ingest does with it

`runIngest` in `src/sources/ingest.ts` is the loop. For every discovered file it compares `(size, mtime)` with the `files` table and skips an unchanged file, calls `parse`, writes the rows, and records the file **last**, so a crash leaves it to be read again. A file or folder that cannot be read is listed as unreadable, is not recorded and makes the command exit 1. A `parse` that throws `BlockedPathError` (`src/sources/types.ts`: the file names a folder that exists but may not be read) leaves the file out of the skip-list the same way, stores nothing of it and counts it in `blocked`; the run prints one warning for all of them and exits 1. A bad row (an invalid timestamp, an empty `message_id` or `request_key`) is dropped and counted in `skippedLines`; one bad line never costs the file. `reconcileCopies` in `src/store/sources.ts` runs at the end of every writing ingest.

## Rules for the rows

1. `tsUtc` is `YYYY-MM-DDTHH:mm:ss.sssZ`: normalise with `new Date(x).toISOString()`. The store refuses any other shape.
2. `messageId` and `requestKey` are non-empty; together they are the identity of a response. Emit every copy you see of the same response: the store merges copies to the maximum of each token field (`upsertRequests` in `src/store/index.ts`), in any order.
3. Normalise model ids so that one model has one key (`normaliseModel` in `src/sources/claude-code/model.ts` strips a `[1m]` suffix and a `-YYYYMMDD` date). A model without a price in `pricing/anthropic.json` is reported as `unpriced_tokens`, never as zero cost.
4. Resolve the project at ingest: `projectRoot` is the git common directory of the working directory (`createProjectResolver` in `src/sources/claude-code/project.ts`), with the transcript slug as fallback. That folder is a stranger's: read a file in it only through `readSmall` (`src/sources/claude-code/plain-file.ts`), and start git with `gitEnv` (`src/sources/git-tools.ts`). Keep the raw `cwd` too.
5. Store counts, model ids and project identity. A prompt becomes `chars` and `isSlashCommand`; its text stays in the log. Strip credentials from a git remote before it is stored.
6. A parse error in one line skips that line and counts it in `skippedLines`; `parse` throws only for a file it cannot read at all. A record that is whole and lacks a field you need (a token count above all) is no zero: skip it, count it in `skippedLines` and in `notUnderstood` with the version of the tool, and `meter doctor`, `status.json` and the menu say that the logs were read only in part. Raise `parserVersion` with the change that understands such records: every file is then read again, and the warning goes.
7. Sessions: when the tool writes its own cost figure for a session, put it in `SessionInput.ccCostUsd`; the store keeps the greatest figure per session. Without one the rollup prices the session at list price times the calibration factor.

## Steps

1. Create `src/sources/<tool>/` next to `claude-code/` with an `index.ts` that exports a factory returning a `Source` (one object per run: it owns its caches, as `createClaudeCodeSource` owns the git cache).
2. Write `parse` against synthetic fixtures under `tests/fixtures/<tool>/`; a fixture copied from a real log is stripped of every text field first. Tests never read `~/.claude` or any real log folder.
3. Add the tool's models to `pricing/anthropic.json` (a price change is its own pull request, with the source of each price) and run `node scripts/embed-pricing.mjs`.
4. Register the source. The Claude Code source is created in five places, and a second one belongs in each of them:
   - `src/cli/ingest.ts` (`meter ingest`) and `src/cli/sync.ts` (the ingest stage of `meter sync`) read its logs;
   - `src/cli/remotes.ts` reads the copies of other computers;
   - `src/cli/facts.ts` counts the chats for `meter doctor` and `meter setup`, and `src/cli/logs.ts` decides whether there are logs at all: without these two, someone who uses only the new tool is told that there are none.

   A new root needs a config key in `src/config/schema.ts`, so open an issue first. The figures are not told apart yet: `src/rollup/rollup.ts` writes the tool `claude_code` into every row (the constant `TOOL`), whatever source it came from, until that is changed.
5. Run `npm run gate` and a dry run over a real log folder: `meter ingest --dry-run --root <dir>` prints `files read`, `requests inserted` and `lines skipped` without touching the store.
6. Update this page, [architecture.md](architecture.md) and [data-model.md](data-model.md) in the same change, then run `scripts/check-docs.sh`.

## The Codex stub

`src/sources/codex/README.md` states the same contract and holds no code. It is the place a Codex source will live.
