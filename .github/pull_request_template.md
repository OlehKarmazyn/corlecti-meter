## What and why

<!-- One or two sentences: what changes for a user, and why. -->

## How I tested it

<!-- What you ran or looked at yourself, beside the checks below. -->

## Checklist

- [ ] `npm run gate`, `scripts/check-docs.sh`, `scripts/pack-smoke.sh` and `scripts/privacy-check.sh` pass locally
- [ ] Docs updated (README, `docs/README.md` for a command, `docs/`, a claim row in `docs/security.md` for a new privacy sentence)
- [ ] A line under `## [Unreleased]` in `CHANGELOG.md` for a user-visible change
- [ ] No private data: no keys, tokens, home-directory paths, real project names or board ids in code, tests or fixtures
