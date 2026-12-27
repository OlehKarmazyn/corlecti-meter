#!/bin/bash
# export-public.sh [--dry-run] [--out <dir>] [--onto <clone> [--carried]] [--no-gate] [--npm-ci] - stages the public tree of this
# repository as one commit, refusing anything private.
#
#   --dry-run        prints every file that would go and every tracked path left out, with counts; writes nothing
#   --out <dir>      where the tree is staged (default: <repo>/.runs/public-tree). An existing folder is replaced only when
#                    it is empty or a git repository whose every commit is by the export's author; anything else is left
#                    as it is (exit 2)
#   --onto <clone>   a local clone of the public repository: the staged tree is a clone of it with every file replaced,
#                    and the export is one new commit on top of its history (no network: the path is local). Without it
#                    the tree is a new repository with one commit (the first export). Refuses (exit 2) when the clone holds
#                    commits newer than its last export: a merged pull request that this repository lacks would be undone
#   --carried        those commits are in this repository already: go on
#   --no-gate        skips the gate inside the staged tree (tests only); prints `gate: SKIPPED`
#   --npm-ci         runs `npm ci` inside the staged tree instead of linking this repository's node_modules
#   exit             0 staged (and the gate green); 1 the privacy check or the gate refused; 2 cannot run, nothing staged
#
# What goes: the paths of ALLOW below (and of OPTIONAL when HEAD has them), as committed in HEAD (`git archive`; the working tree is never read, and an
# uncommitted change under them refuses). What stays: the paths of PRIVATE. Every tracked path is in one of the two lists
# (PRIVATE wins where they overlap), else the export refuses and names it: a new top-level file is never shipped or dropped
# without a decision. One transform: `private` is deleted from package.json (key order and 2-space JSON kept).
#
# Then `scripts/privacy-check.sh` reads the staged tree with the private sources (the folders of PRIVATE and the
# addresses of this repository's commits, and this machine's user name) and, when clean, the tree is committed: author and committer
# `Oleh Karmazyn <71514991+OlehKarmazyn@users.noreply.github.com>`, dated at the source commit's committer time in +0000 (the same source gives the
# same commit), message `Corlecti Meter <version>`, with no global git config, signing or hook. Then the gate runs inside
# the staged tree with a fresh HOME: `npm run gate && scripts/check-docs.sh && scripts/pack-smoke.sh`. It tags, pushes and
# publishes nothing: the source sha is printed for the tag `public-<version>`.
#
# bash 3.2 safe; grep and perl, not rg.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"

ALLOW="src tests swiftbar pricing fonts scripts docs skills .claude-plugin .github .githooks .claude/skills/meter-dev
README.md SECURITY.md CONTRIBUTING.md CHANGELOG.md LICENSE THIRD_PARTY_NOTICES CLAUDE.md AGENTS.md
package.json package-lock.json biome.json tsconfig.json .gitignore"
# public when present, not required: a file the owner may add later
OPTIONAL="CODE_OF_CONDUCT.md"
PRIVATE="tasks design plans .claude/skills/corlecti-meter docs/history.md scripts/compare-builds.mjs"
NAME="Oleh Karmazyn"
EMAIL="71514991+OlehKarmazyn@users.noreply.github.com"

die() {
  echo "export: $1" >&2
  exit 2
}

DRY=0
GATE=1
NPM_CI=0
OUT=""
ONTO=""
CARRIED=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --no-gate) GATE=0; shift ;;
    --npm-ci) NPM_CI=1; shift ;;
    --carried) CARRIED=1; shift ;;
    --out) [ $# -ge 2 ] || die "--out needs a folder"; OUT="$2"; shift 2 ;;
    --onto) [ $# -ge 2 ] || die "--onto needs a local clone"; ONTO="$2"; shift 2 ;;
    *) die "unknown argument $1" ;;
  esac
done
absolute() { case "$1" in /*) printf '%s\n' "$1" ;; *) printf '%s\n' "$PWD/$1" ;; esac; }
OUT="$(absolute "${OUT:-$REPO/.runs/public-tree}")"
[ -z "$ONTO" ] || ONTO="$(absolute "$ONTO")"

cd "$REPO"
SOURCE="$(git rev-parse --verify HEAD)" || die "$REPO has no commit"

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

# --- what goes, what stays -------------------------------------------------------------------------------------------
for path in $ALLOW; do
  git cat-file -e "HEAD:$path" 2>/dev/null || die "$path is on the allowlist but not in HEAD"
done

in_list() {
  local path="$1" entry
  for entry in $2; do
    case "$path" in "$entry" | "$entry"/*) return 0 ;; esac
  done
  return 1
}
: >"$T/go"
: >"$T/excluded"
: >"$T/unlisted"
while IFS= read -r -d '' path; do
  if in_list "$path" "$PRIVATE"; then
    printf '%s\n' "$path" >>"$T/excluded"
  elif in_list "$path" "$ALLOW $OPTIONAL"; then
    printf '%s\n' "$path" >>"$T/go"
  else
    printf '%s\n' "$path" >>"$T/unlisted"
  fi
done < <(git ls-tree -r -z --name-only HEAD)
if [ -s "$T/unlisted" ]; then
  die "tracked paths on neither list (add each to ALLOW or PRIVATE in scripts/export-public.sh): $(tr '\n' ' ' <"$T/unlisted")"
fi

# shellcheck disable=SC2086 # the lists are words
git status --porcelain --untracked-files=all -- $ALLOW >"$T/dirty"
if [ -s "$T/dirty" ]; then
  die "uncommitted changes under the allowlist (the export reads HEAD only; commit or drop them): $(cut -c4- "$T/dirty" | tr '\n' ' ')"
fi

GO_COUNT="$(wc -l <"$T/go" | tr -d ' ')"
EXCLUDED_COUNT="$(wc -l <"$T/excluded" | tr -d ' ')"
if [ "$DRY" = 1 ]; then
  sed 's/^/would export: /' "$T/go"
  sed 's/^/excluded: /' "$T/excluded"
  echo "source: $SOURCE"
  echo "dry run: $GO_COUNT files would go, $EXCLUDED_COUNT tracked paths excluded; nothing written"
  exit 0
fi

# --- the staged tree -------------------------------------------------------------------------------------------------
CT="$(git log -1 --format=%ct HEAD)"
DATE="$CT +0000"
git_out() {
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GIT_AUTHOR_NAME="$NAME" GIT_AUTHOR_EMAIL="$EMAIL" GIT_AUTHOR_DATE="$DATE" \
    GIT_COMMITTER_NAME="$NAME" GIT_COMMITTER_EMAIL="$EMAIL" GIT_COMMITTER_DATE="$DATE" \
    git -c commit.gpgsign=false -c core.hooksPath=/dev/null -C "$OUT" "$@"
}

# what was merged in the public repository since the last export: the new tree replaces every file, so it has to be here first
if [ -n "$ONTO" ]; then
  [ -d "$ONTO/.git" ] || die "--onto $ONTO is not a local clone (no .git folder)"
  LAST="$(git -C "$ONTO" log --format='%H %ae %ce %s' HEAD | awk -v me="$EMAIL" '$2 == me && $3 == me && $4 " " $5 == "Corlecti Meter" && NF == 6 { print $1; exit }')"
  git -C "$ONTO" log --format='%h %an: %s' ${LAST:+"$LAST.."}HEAD >"$T/merged"
  if [ -s "$T/merged" ] && [ "$CARRIED" = 0 ]; then
    echo "export: $ONTO holds commits that are newer than its last export, and this export would undo them:" >&2
    sed 's/^/  /' "$T/merged" >&2
    die "carry each into this repository, then run again with --carried"
  fi
fi

# an earlier export is replaced; anything else is never touched
if [ -L "$OUT" ]; then
  die "$OUT is a symbolic link; it is left as it is"
elif [ -d "$OUT" ] && [ -z "$(ls -A "$OUT")" ]; then
  rmdir "$OUT"
elif [ -d "$OUT/.git" ]; then
  git_out log --all --format='%ae%n%ce' >"$T/out-authors" 2>/dev/null || : >"$T/out-authors"
  if git_out rev-parse -q --verify HEAD >/dev/null 2>&1 && [ ! -s "$T/out-authors" ]; then
    die "$OUT is a git repository whose history cannot be read; it is left as it is"
  fi
  if grep -qvxF "$EMAIL" "$T/out-authors"; then
    die "$OUT holds commits by somebody other than $EMAIL; it is left as it is"
  fi
  rm -rf "$OUT"
elif [ -e "$OUT" ]; then
  die "$OUT exists and is not an earlier export; it is left as it is"
fi

mkdir -p "$(dirname "$OUT")"
if [ -n "$ONTO" ]; then
  git clone -q --no-hardlinks "$ONTO" "$OUT"
  find "$OUT" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
else
  mkdir "$OUT"
  git_out init -q -b main
fi

# shellcheck disable=SC2086
git archive --format=tar HEAD -- $ALLOW $(for path in $OPTIONAL; do git cat-file -e "HEAD:$path" 2>/dev/null && echo "$path"; done) |
  tar -x -C "$OUT"
while IFS= read -r path; do
  if in_list "$path" "$ALLOW"; then rm -f "$OUT/$path"; fi
done <"$T/excluded"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const pkg = JSON.parse(fs.readFileSync(path, "utf8"));
delete pkg.private;
fs.writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
' "$OUT/package.json"
git_out add --all
git_out ls-files >"$T/staged"
if ! cmp -s <(sort "$T/go") <(sort "$T/staged"); then
  die "the staged files differ from the allowlist of HEAD (a .gitignore rule?): $(comm -3 <(sort "$T/go") <(sort "$T/staged") | tr -d '\t' | tr '\n' ' ')"
fi
echo "staged: $GO_COUNT files in $OUT ($EXCLUDED_COUNT tracked paths excluded)"

# --- privacy -----------------------------------------------------------------------------------------------------------
git log --format='%ae%n%ce' | sort -u | grep -vxF "$EMAIL" >"$T/authors" || true
# this machine's user name (a short or generic one would match everywhere and is left out)
USER_WORD=()
me="$(id -un 2>/dev/null || true)"
case "$me" in "" | you | root | runner | user | test) ;; *) [ "${#me}" -lt 4 ] || USER_WORD=(--private-word "$me") ;; esac
set +e
"$HERE/privacy-check.sh" --private "$REPO/tasks" --private "$REPO/design" --private "$REPO/plans" \
  --private "$REPO/.claude/skills/corlecti-meter" --private "$T/authors" ${USER_WORD[@]+"${USER_WORD[@]}"} \
  "$OUT" >"$T/privacy" 2>&1
privacy=$?
set -e
cat "$T/privacy"
if [ "$privacy" = 1 ]; then
  echo "export: refused: the privacy check found the lines above; $OUT is staged with no commit" >&2
  exit 1
elif [ "$privacy" != 0 ]; then
  die "the privacy check could not run"
fi
LITERALS="$(sed -n 's/^privacy-check: ok, [0-9]* files, \([0-9]*\) private literals$/\1/p' "$T/privacy")"

# --- the commit --------------------------------------------------------------------------------------------------------
VERSION="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$OUT/package.json")"
if [ -n "$ONTO" ] && git_out diff --cached --quiet; then
  echo "export: the tree equals the HEAD of $ONTO: no commit made"
  exit 0
fi
git_out commit -q -m "Corlecti Meter $VERSION"
COMMIT="$(git_out rev-parse HEAD)"
AT="$(node -p 'new Date(Number(process.argv[1]) * 1000).toISOString().replace(".000Z", "Z")' "$CT")"
echo "source: $SOURCE (tag it here once pushed: git tag public-$VERSION $SOURCE)"

# --- the gate inside the staged tree ---------------------------------------------------------------------------------
if [ "$GATE" = 1 ]; then
  mkdir -p "$T/home"
  started=$SECONDS
  if [ "$NPM_CI" = 1 ]; then
    (cd "$OUT" && env -i PATH="$PATH" HOME="$T/home" TMPDIR="$T" npm ci --no-audit --no-fund) >"$T/gate.log" 2>&1 ||
      { tail -n 40 "$T/gate.log" >&2; echo "export: npm ci failed inside $OUT: do not push it" >&2; exit 1; }
  else
    [ -d "$REPO/node_modules" ] || die "$REPO has no node_modules: run npm ci there, or pass --npm-ci"
    ln -s "$REPO/node_modules" "$OUT/node_modules"
  fi
  if ! (cd "$OUT" && env -i PATH="$PATH" HOME="$T/home" TMPDIR="$T" \
    bash -c 'npm run gate && scripts/check-docs.sh && scripts/pack-smoke.sh') >>"$T/gate.log" 2>&1; then
    [ -L "$OUT/node_modules" ] && rm "$OUT/node_modules"
    tail -n 40 "$T/gate.log" >&2
    echo "export: the gate failed inside $OUT: the commit is there, do not push it" >&2
    exit 1
  fi
  [ -L "$OUT/node_modules" ] && rm "$OUT/node_modules"
  GATE_SECONDS=$((SECONDS - started))
  grep -E '^# (pass|fail) |^check-docs: |^pack-smoke: ' "$T/gate.log" || true
  git_out clean -fdXq
  if [ -n "$(git_out status --porcelain)" ]; then
    git_out status --porcelain >&2
    echo "export: the gate changed the staged tree (above): do not push it" >&2
    exit 1
  fi
  echo "gate: ok in ${GATE_SECONDS} s"
  GATE_WORD="ok"
else
  echo "gate: SKIPPED"
  GATE_WORD="SKIPPED"
fi

KB="$(git_out ls-tree -r -l HEAD | awk '{ bytes += $4 } END { printf "%d", (bytes + 1023) / 1024 }')"
FILES="$(git_out ls-files | wc -l | tr -d ' ')"
echo "export: $FILES files, $KB KB, commit $COMMIT by $NAME <$EMAIL> at $AT, source $SOURCE, private literals checked ${LITERALS:-0}, gate $GATE_WORD"
