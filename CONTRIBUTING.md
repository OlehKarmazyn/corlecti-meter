# Contributing to Corlecti Meter

Thanks for looking. Corlecti Meter has one maintainer, so a small, focused pull request with its reason in the description is the fastest way in. For anything larger than a fix, open an issue first and wait for a yes: a new source or destination is also something to look after for years. An answer can take a week or two.

## Set up

You need macOS, Node 22.15 or later and git.

```sh
git clone https://github.com/OlehKarmazyn/corlecti-meter corlecti-meter && cd corlecti-meter
npm ci
npm run build
node dist/cli.js --help
```

The program has zero runtime dependencies; the dev tools are TypeScript, Biome and `@types/node`. A new dependency of either kind needs an issue first.

Run the CLI against a scratch store and config (`--db`, `--config`) while you work, so your real store and boards stay out of it. `node dist/cli.js setup --dry-run` shows what a setup would change, and changes nothing. To use your build instead of the npm package, run `node dist/cli.js setup`: it copies the build to where the background job runs it.

## The checks a change passes

```sh
npm run gate               # build (tsc), lint (biome) and every test (node:test)
scripts/check-docs.sh      # every link, path, command, flag and privacy statement in the docs, against the tree
scripts/pack-smoke.sh      # npm pack, install into a temp prefix, run corlecti-meter there
scripts/privacy-check.sh   # no tracked line holds a home path, a private id or an internal note
```

CI runs the first three on macOS and the privacy check on Linux for every pull request. `git config core.hooksPath .githooks` runs the privacy check before each of your commits. `npx --no-install biome check --write <files>` fixes formatting.

## Tests

Tests are DAMP, not DRY: literals inline, one behaviour per test, readable top to bottom. Write the failing test first. Tests use temp folders and injected seams (`fetch`, the key reader, the process runner): they read your `~/.claude`, the network, the Keychain and launchd in no case, and every fixture is synthetic. A test key looks like `mmap_test_fake`; a home path in a test is `/Users/you/…`.

## The demo store

For screenshots and browser checks, build a synthetic store instead of using yours:

```sh
npm run build && node scripts/demo-store.mjs /tmp/meter-demo
```

It prints the `node dist/cli.js dashboard` line that renders the demo page. `node scripts/demo-store.mjs --rich /tmp/meter-year` writes a year of made-up work instead.

## The pictures

The five moving pictures of the README (and the mark above its name) are drawings of the page and of the notifications, with made-up figures. They are SVG files, made by one command that needs nothing but Node and the build:

```sh
npm run build && node scripts/clips.mjs
```

Their cards show what the page shows, in its words, so change `scripts/clips.mjs` together with that part of the page or with the words of a notification. To compare, draw the page itself into another folder: `npm run build && node scripts/media.mjs --out <dir> page day` (Google Chrome, and python3 with Pillow). The clip of the setup comes from `node scripts/media.mjs setup`. The maintainer makes it before a release: leave it out of a pull request.

## Docs

The docs are checked like code. A sentence in `README.md`, `SECURITY.md` or `docs/security.md` that says never, no, only or without carries a `<!-- claim: id -->` tag whose row in [docs/security.md § Claims](docs/security.md#claims) names the test that proves it. A user-visible change gets a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md).

## Agents

[CLAUDE.md](CLAUDE.md) is the project law (principles, structure, security, the gate) for people and coding agents alike; [.claude/skills/meter-dev/SKILL.md](.claude/skills/meter-dev/SKILL.md) has the recipes: add a source, a sink, a table column, a dashboard panel.

## Written with an AI agent

Welcome: much of Meter is written with one. You answer for the change: read it, run it, and explain it in your own words. Say in the pull request what you tested by hand. Issues and pull requests that nobody has read before sending are closed without a discussion.

## What happens to a merged pull request

Until further notice this repository is exported from the maintainer's source tree. The maintainer carries every merged pull request into that source, and the export refuses to run while one is missing, so your change stays; you need to do nothing for it. This ends when a second person contributes regularly.

## Sign-off and licence

There is no CLA and no DCO sign-off. By opening a pull request you confirm that you may contribute the change and agree that it is released under the [MIT licence](LICENSE) of the project.

## Releases

The maintainer releases: the version in `package.json` and the `CHANGELOG.md` heading move together, and a tag `vX.Y.Z` on `main` runs the release workflow, which checks the tag against the version, runs the checks above, stages `corlecti-meter` on npm, where the maintainer approves it, and drafts the GitHub release from the changelog. After the approval the maintainer runs the job `release-notes` of that workflow again: it publishes the draft, and only then do the people who watch the releases hear of it.

## Security

Report a vulnerability privately, as [SECURITY.md](SECURITY.md) describes, and keep it out of public issues.
