#!/bin/bash
# privacy-check.sh [--private <path>]... [--private-word <word>]... [<dir>] - refuses a tracked file that would leak the
# maintainer's machine or notes.
#
#   <dir>                 a git work tree (default: .); every tracked file is read (`git ls-files`; untracked files are
#                         not): a text file line by line, a symbolic link as its target (git stores that as its content),
#                         a binary file (a NUL byte in its first 8000) as bytes, without the Cyrillic check; and every
#                         tracked path itself (`<path>:0: <kind> in the file name`)
#   --private <path>      a file or folder (read recursively) whose UUIDs and e-mail addresses no tracked file may hold
#                         such a folder may also hold `private-words.txt`: one private word a line (`#` starts a comment line)
#   --private-word <w>    a word no tracked file may hold (case ignored), e.g. this machine's user name
#   exit                  0 clean; 1 hit(s), one line each on stdout `file:line: <kind>`; 2 cannot run
#
# Generic half (always), kind `home path`: `/Users/<name>` in any case, also JSON-escaped (`\/Users\/<name>`); a Windows
# `C:\Users\<name>` (one or two backslashes); a Claude project folder `-Users-<name>` in any case; a macOS temp folder
# under `/var` (`fold` + `ers/`); `/home/<name>`. `you` is the placeholder name and passes everywhere, and so does a bare `/Users/`; under
# `/home/` the synthetic names the tests use for a remote machine pass too (you, test, x, alice, bob, each also with a
# trailing x). Also: Cyrillic outside the two test files that hold it on purpose; an internal step id (METER or MAIN, a
# dash and a digit); a repository of the maintainer's GitHub account other than this one; a workspace path (and, in
# CLAUDE.md, the bare workspace word); a Map key that is not a `test_` fake. The patterns
# below are spelled so this file does not match itself.
#
# Private half: every UUID (but the synthetic 00000000-...; each is also looked for without its dashes) and every e-mail
# address (but the export's commit address, the public contact address of CODE_OF_CONDUCT.md and the reserved example domains) found in
# `$HOME/.config/corlecti-meter/config.json` and in each `--private` path, every `--private-word` and every word of a `private-words.txt` is a literal no
# tracked file may hold. A hit says `private id` and never prints the value.
#
# Known limits: a path split across code (`join("/Users", name)`) or a UUID cut into pieces or URL-encoded past its
# dashes is not found; neither is a private value that is not a UUID, an e-mail or a given word.
#
# bash 3.2 safe; perl and grep, not rg. Writes nothing but a temp folder it removes.
set -euo pipefail

PRIVATE=()
WORDS=()
DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --private)
      [ $# -ge 2 ] || { echo "privacy-check: --private needs a path" >&2; exit 2; }
      PRIVATE+=("$2")
      shift 2
      ;;
    --private-word)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "privacy-check: --private-word needs a word" >&2; exit 2; }
      WORDS+=("$2")
      shift 2
      ;;
    -*)
      echo "privacy-check: unknown option $1" >&2
      exit 2
      ;;
    *)
      [ -z "$DIR" ] || { echo "privacy-check: one folder only" >&2; exit 2; }
      DIR="$1"
      shift
      ;;
  esac
done
DIR="${DIR:-.}"

if ! git -C "$DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "privacy-check: $DIR is not a git work tree" >&2
  exit 2
fi
command -v perl >/dev/null || { echo "privacy-check: perl is not on PATH" >&2; exit 2; }

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
: >"$T/sources"

CONFIG="${HOME:-}/.config/corlecti-meter/config.json"
[ -n "${HOME:-}" ] && [ -f "$CONFIG" ] && printf '%s\n' "$CONFIG" >>"$T/sources"
for path in ${PRIVATE[@]+"${PRIVATE[@]}"}; do
  if [ -e "$path" ]; then
    printf '%s\n' "$path" >>"$T/sources"
  else
    echo "privacy-check: note: --private $path is not there"
  fi
done

{
  for word in ${WORDS[@]+"${WORDS[@]}"}; do printf '%s\n' "$word"; done
  for path in ${PRIVATE[@]+"${PRIVATE[@]}"}; do
    if [ -f "$path/private-words.txt" ]; then
      perl -ne 's/^\s+|\s+$//g; print "$_\n" if length && !/^#/' "$path/private-words.txt"
    fi
  done
} | tr 'A-Z' 'a-z' >"$T/words"
if [ -s "$T/sources" ] || [ -s "$T/words" ]; then
  # one literal per line, lower case; folders are walked, binary files skipped (grep -I)
  while IFS= read -r source; do
    grep -rhoIE '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}' "$source" || true
    grep -rhoIE '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}' "$source" || true
  done <"$T/sources" |
    tr 'A-Z' 'a-z' |
    grep -vE '^00000000-' |
    grep -vxiF '71514991+OlehKarmazyn@users.noreply.github.com' |
    grep -vxiF 'hello@corlecti.com' |
    grep -vE '@(.+\.)?example\.(com|org|net)$|\.(test|example|invalid|localhost)$' |
    perl -ne 'print; print "$1$2$3$4$5\n" if /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/' |
    cat - "$T/words" |
    sort -u >"$T/literals" || true
else
  : >"$T/literals"
  echo "privacy-check: private half skipped (no owner config, no --private path)"
fi

git -C "$DIR" ls-files -z >"$T/files"

# the checks; the file list comes NUL-separated on stdin, the literals from a file
set +e
(cd "$DIR" && perl -e '
use strict;
use warnings;
use Encode qw(decode FB_DEFAULT);

my ($literals_file) = @ARGV;
open(my $lf, "<", $literals_file) or die "privacy-check: $literals_file: $!\n";
my @literals = grep { length } map { chomp; $_ } <$lf>;
close $lf;

my %cyrillic_ok = map { $_ => 1 } ("tests/service/plugin-click.test.ts", "tests/sinks/datasets-client.test.ts");
my $users = "Users";
# of the account of the maintainer only the public repository may be named, spelled exactly
my $owner = "Oleh" . "Karm" . "azyn/";
my $other_repo = qr{(?i:\Q$owner\E)(?!corlecti-meter(?![A-Za-z0-9_-]|\.(?!git\b)[A-Za-z0-9_-]))};
my $ws = "_work" . "space";
my $key = "mmap" . "_";

my $home = qr{
    (?i:\\?/users\\?/)(?!you(?![A-Za-z0-9._-]))[A-Za-z0-9._-]
  | (?i:[A-Za-z]:\\{1,2}users\\{1,2})(?!you(?![A-Za-z0-9._-]))[A-Za-z0-9._-]
  | (?i:-users-)(?!you(?![A-Za-z0-9._]))[A-Za-z0-9._]
  | /var/fold[e]rs/
}x;
my $placeholder = qr{^(?:you|test|x|alice|bob)x?$};

sub home_path {
  my ($line) = @_;
  return 1 if $line =~ $home;
  while ($line =~ m{/home/([A-Za-z0-9._-]+)}g) { return 1 if $1 !~ $placeholder; }
  return 0;
}

# the kinds of one line (text, or raw bytes when $binary)
sub kinds {
  my ($file, $line, $binary) = @_;
  my @kinds;
  my $lower = lc $line;
  push @kinds, "home path" if home_path($line);
  push @kinds, "Cyrillic" if !$binary && !$cyrillic_ok{$file} && $line =~ /\p{Cyrillic}/;
  push @kinds, "internal id" if $line =~ /\b(?:METER|MAIN)-[0-9]/;
  push @kinds, "private repository" if $line =~ $other_repo;
  push @kinds, "workspace path"
    if index($line, "$ws/") >= 0 || ($file eq "CLAUDE.md" && index($line, $ws) >= 0);
  push @kinds, "Map key" if $line =~ /\Q$key\E(?!test_)[A-Za-z0-9_-]/;
  for my $literal (@literals) {
    if (index($lower, $literal) >= 0) { push @kinds, "private id"; last; }
  }
  return @kinds;
}

local $/ = "\0";
my @files = map { chomp; $_ } <STDIN>;
my ($hits, $read) = (0, 0);
for my $file (@files) {
  my $name = decode("UTF-8", $file, FB_DEFAULT);
  for my $kind (kinds("", $name, 0)) { print "$file:0: $kind in the file name\n"; $hits++; }
  my ($bytes, $binary);
  if (-l $file) {
    $bytes = readlink($file) // die "privacy-check: $file: $!\n";
  } elsif (-f $file) {
    open(my $fh, "<:raw", $file) or die "privacy-check: $file: $!\n";
    local $/;
    $bytes = <$fh> // "";
    close $fh;
    $binary = index(substr($bytes, 0, 8000), "\0") >= 0;
  } else {
    next;    # deleted in the work tree: nothing to read
  }
  $read++;
  my $text = $binary ? $bytes : decode("UTF-8", $bytes, FB_DEFAULT);
  my $n = 0;
  for my $line (split /\n/, $text, -1) {
    $n++;
    for my $kind (kinds($file, $line, $binary)) { print "$file:$n: $kind\n"; $hits++; }
  }
}
my $count = scalar @literals;
if ($hits) { print "privacy-check: $hits hit(s) in $read files\n"; exit 1; }
print "privacy-check: ok, $read files, $count private literals\n";
exit 0;
' "$T/literals" <"$T/files")
status=$?
set -e
[ "$status" -le 1 ] || exit 2
exit "$status"
