# Codex source (stub)

Not implemented. This folder is where a Codex source will live. Only the source interface is general today: plan
limits and prompts are Claude Code only, and the rollup writes `claude_code` into every record.

A source is an object that implements `Source` from `../types.ts` and nothing else:

- `name` - the tool name stored in the `tool` column of every row it produces (`claude_code` today).
- `discover(root)` - the files under `root` worth reading, each as `{path, size, mtime}` (`mtime` in whole
  milliseconds). The ingest step compares size and mtime with the store's `files` table and skips unchanged files.
- `parse(file)` - everything one file yields: `{requests, events, prompts, sessions, skippedLines}`, using the
  input types the store exports (`RequestInput`, `EventInput`, `PromptInput`, `SessionInput`). A line it cannot
  read is skipped and counted in `skippedLines`; it never throws for a bad line.

A source never imports a sink and never writes SQL. It stores counts, model ids and project identity only: no
prompt text, no file contents. A second source is registered in the ingest command; telling its figures apart from
Claude Code's also needs changes in the rollup.
