#!/bin/bash
# pack-smoke.sh - packs the npm package, checks what the tarball holds, installs it into a temp prefix and runs it there.
#
#   exit 0 the package is complete and starts; 1 a check failed (one line on stderr says which); 2 cannot run.
#
# The tarball must hold the two entry points, the menu-bar plugin, the price table, the three skills, LICENSE, THIRD_PARTY_NOTICES and README.md, and nothing of the
# sources, the tests, the docs and their pictures, or the repository's private folders. The installed commands `corlecti-meter` and `meter` run with a
# fresh HOME, so nothing of this machine's store, config or Keychain is read. Needs a built `dist/` (`npm run build`).
# bash 3.2 safe; grep, not rg.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
cd "$REPO"

if [ ! -f dist/cli.js ]; then
  echo "pack-smoke: dist/cli.js is missing; run npm run build first" >&2
  exit 2
fi

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

fail() {
  echo "pack-smoke: $1" >&2
  exit 1
}

# --ignore-scripts: prepublishOnly is not run by pack, and prepare/prepack are none of ours to run here
npm pack --silent --ignore-scripts --pack-destination "$T" >"$T/pack.out"
TGZ="$(ls "$T"/*.tgz)"
tar -tzf "$TGZ" | sort >"$T/list"

for entry in package/dist/cli.js package/dist/statusline.js package/dist/hook.js package/dist/hook/run.js package/swiftbar/corlecti-meter.1m.sh package/dist/menu/menu.js package/dist/rules/reset.js \
  package/pricing/anthropic.json package/skills/setup/SKILL.md package/skills/setup/board.md package/skills/doctor/SKILL.md \
  package/skills/ask/SKILL.md package/skills/ask/page.html package/skills/ask/fill.mjs package/skills/.claude-plugin/plugin.json package/LICENSE package/THIRD_PARTY_NOTICES package/README.md package/package.json; do
  grep -qxF "$entry" "$T/list" || fail "the tarball has no $entry"
done
if grep -E '^package/(src|tests|tasks|design|plans|\.claude|\.github|scripts|build|docs)/' "$T/list" >"$T/bad"; then
  fail "the tarball holds files it must not: $(tr '\n' ' ' <"$T/bad")"
fi

mkdir -p "$T/prefix" "$T/home"
npm install --silent --global --no-audit --no-fund --prefix "$T/prefix" "$TGZ" >/dev/null
for bin in corlecti-meter meter; do
  [ -x "$T/prefix/bin/$bin" ] || fail "the install made no $bin command"
done

run() {
  # a clean environment: no CLAUDE_CONFIG_DIR, METER_* or key variable of the caller reaches the run
  env -i PATH="$PATH" HOME="$T/home" TMPDIR="$T" "$T/prefix/bin/$1" "${@:2}" >"$T/run.out" 2>&1 ||
    fail "\`$*\` exited non-zero: $(head -c 400 "$T/run.out")"
}
run corlecti-meter --help
run meter --help
run corlecti-meter --version
grep -qxF "$(node -p 'require("./package.json").version')" "$T/run.out" || fail "--version printed $(head -c 100 "$T/run.out")"
# --dry-run: doctor asks launchd and SwiftBar about this Mac otherwise, whatever HOME says
run corlecti-meter doctor --dry-run

echo "pack-smoke: ok ($(wc -l <"$T/list" | tr -d ' ') files, $(du -k "$TGZ" | cut -f1) KB packed)"
