#!/bin/bash
# <xbar.title>Corlecti Meter</xbar.title>
# <xbar.desc>API-equivalent cost of your AI coding sessions, read from the meter's status.json</xbar.desc>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideLastUpdated>true</swiftbar.hideLastUpdated>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
# <swiftbar.hideSwiftBar>true</swiftbar.hideSwiftBar>
#
# The menu bar plugin of Corlecti Meter. `meter install` copies this file to the SwiftBar plugin folder, puts the menu's
# program in its place below and fills in the eight placeholders (the file name sets the refresh: every minute).
#
# It only READS status.json: one call of the system JavaScript runner turns that file into the menu; nothing of the
# meter's own runtime starts on a refresh. The placeholder for that runtime appears only on the click lines (`bash=`), which
# SwiftBar runs when the owner clicks a project, never on a refresh. A click is `sh -c '<fixed text>'` with the target, the verb
# and the project name as separate parameters, so a name is data and never part of a shell string.
#
# For tests: METER_STATUS_FILE replaces the status path, METER_SPOOL_FILE the status line's last.json, METER_LOCK_FILE the
# instance lock, METER_NOW (an ISO time) the clock.

STATUS="${METER_STATUS_FILE:-__STATUS__}"
# the status line's newest readings (last.json in the spool beside the store): fresher limit figures between two syncs
SPOOL="${METER_SPOOL_FILE:-__SPOOL__}"
LABEL="__LABEL__"
# seconds after which a status.json nobody rewrites any more counts as stale (three times the job's interval, never under an hour), unless the
# file itself names its rhythm
STALE_AFTER="__STALE_AFTER__"
# the job's error log, named by the menu when the status is stale
LOG="__LOG__"

# the program the job runs and its app copy are looked for with shell tests only: nothing is started
NODE_OK=0
CLI_OK=0
if [ -f "__NODE__" ] && [ -x "__NODE__" ]; then NODE_OK=1; fi
if [ -f "__CLI__" ]; then CLI_OK=1; fi

JSON=""
if [ -r "$STATUS" ]; then JSON="$(/bin/cat "$STATUS" 2>/dev/null)"; fi
SPOOL_JSON=""
if [ -r "$SPOOL" ]; then SPOOL_JSON="$(/bin/cat "$SPOOL" 2>/dev/null)"; fi
# a sync in progress: the instance lock names a live process of this boot ("<pid> <boot minute>", the rule of
# src/store/lock.ts; nothing of the meter is started); the lock file's time is when that run began
LOCK="${METER_LOCK_FILE:-__LOCK__}"
SYNCING_SINCE=""
if [ -r "$LOCK" ]; then
  LOCK_PID=""
  LOCK_BOOT=""
  read -r LOCK_PID LOCK_BOOT _ < "$LOCK" 2>/dev/null
  LOCK_LIVE=0
  case "$LOCK_PID" in
    ''|*[!0-9]*) ;;
    *) if kill -0 "$LOCK_PID" 2>/dev/null; then LOCK_LIVE=1; fi ;;
  esac
  # a boot minute two minutes away from this boot's: a lock from before a restart, whose pid now belongs to another process
  case "$LOCK_BOOT" in
    ''|*[!0-9]*) ;;
    *)
      if [[ "$(/usr/sbin/sysctl -n kern.boottime 2>/dev/null)" =~ sec\ =\ ([0-9]+) ]]; then
        BOOT_DIFF=$(( (BASH_REMATCH[1] + 30) / 60 - LOCK_BOOT ))
        if [ "$BOOT_DIFF" -gt 2 ] || [ "$BOOT_DIFF" -lt -2 ]; then LOCK_LIVE=0; fi
      fi
      ;;
  esac
  if [ "$LOCK_LIVE" = 1 ]; then SYNCING_SINCE="$(/usr/bin/stat -f %m "$LOCK" 2>/dev/null)"; fi
fi

# the menu's program (`src/menu/` and the rules it takes from `src/rules/`, compiled and joined by install); `read` rather than a
# heredoc inside $( ) because the macOS bash 3.2 mis-parses quotes there
IFS= read -r -d '' PROGRAM <<'JS'
__PROGRAM__
JS

# `printf` is the shell's own, so what it writes is in the arguments of no program ($1: the line of the job log, $2: its time)
draw() {
  printf '%s\0%s\0%s' "$JSON" "$SPOOL_JSON" "$1" |
    /usr/bin/osascript -l JavaScript -e "$PROGRAM" "${METER_NOW:-}" "$(/usr/bin/id -u)" "$LABEL" "$STALE_AFTER" "$NODE_OK" "$CLI_OK" "$LOG" "$2" "$SYNCING_SINCE" 2>/dev/null
}

if ! OUT="$(draw "" "")" || [ -z "$OUT" ]; then
  echo "≈ n/a API today | color=#C0473D,#E08C82"
  exit 0
fi
# A stale menu (its headline starts a line) looks at the last non-empty line of the job log, to name a refused config.json.
# A healthy menu never reads the log.
case "$OUT" in
  "Out of date "*|*$'\n'"Out of date "*)
    if [ -r "$LOG" ]; then
      LOG_MTIME="$(/usr/bin/stat -L -f %m "$LOG" 2>/dev/null)"
      LOG_LINE="$(/usr/bin/tail -c 65536 "$LOG" 2>/dev/null | /usr/bin/tail -n 20 | /usr/bin/awk 'NF { last = $0 } END { print last }')"
      if [ -n "$LOG_LINE" ]; then
        AGAIN="$(draw "$LOG_LINE" "$LOG_MTIME")" && [ -n "$AGAIN" ] && OUT="$AGAIN"
      fi
    fi
    ;;
esac
# SwiftBar draws a line again only when its text changes. A pair "light,dark" never does, so after the system changes its theme
# the lines would keep the colours of the other one. SwiftBar says which theme it is: each line then names that colour alone.
case "${OS_APPEARANCE:-}" in
  Light) printf '%s\n' "$OUT" | LC_ALL=C /usr/bin/sed -E 's/( \| color=#[0-9A-F]{6}),#[0-9A-F]{6}/\1/' ;;
  Dark) printf '%s\n' "$OUT" | LC_ALL=C /usr/bin/sed -E 's/( \| color=)#[0-9A-F]{6},(#[0-9A-F]{6})/\1\2/' ;;
  *) printf '%s\n' "$OUT" ;;
esac
