import type { Plan } from "./limits.js";
import { NOTIFY_TEST, noticeRow, openConfig, switchRow } from "./rows.js";
import { boardless } from "./targets.js";
import { GREY, hasWord, type Loose, positive, shownName, TEXT1, TEXT3, text } from "./text.js";

// The Settings submenu: per target a submenu with its `Publish to this board` switch (`meter config set publish.<name>.enabled
// <true|false>`) and one row per table switch of status.json's `items`, each running `meter config set <key> <value>` then
// `meter status`; the switches of the plan limits and of the notices; the limits line is read-only; setup runs in a Terminal (it
// asks questions). A key goes into a parameter only when it is one of the table switches of a target or a key this program names
// itself; any other key is a grey row with no click.

const SOURCE_WORDS: Record<string, string> = {
  statusline: "status line",
  manual: "typed",
  oauth: "usage endpoint",
};
const ORIGIN_WORDS: Record<string, string> = { claude_code: "from Claude Code", user: "set by you" };
const SWITCH_KEY =
  /^publish\.[a-z0-9][a-z0-9-]*\.(byHour|tables\.(prompts|hours|limits|limitsNow|limitCurve))$/;
const ASLEEP_MINUTES = 45;

// "15 minutes", "hour", "2 hours": a rhythm of status.json, said after "every"
function rhythmWords(seconds: number): string {
  const hours = seconds / 3600;
  if (hours === Math.floor(hours)) return hours === 1 ? "hour" : `${hours} hours`;
  const minutes = Math.round(seconds / 60);
  return seconds < 60 ? `${seconds} seconds` : minutes + (minutes === 1 ? " minute" : " minutes");
}

// how often the job reads new logs: four choices, and a value of the file's own shown as a checked row without a click
function rhythmMenu(out: string[], rhythm: Loose, publishes: boolean, programThere: boolean): void {
  if (rhythm === null || typeof rhythm !== "object" || !positive(rhythm.readSeconds)) return;
  const choices = [300, 900, 1800, 3600];
  out.push(`--Read new logs: every ${rhythmWords(rhythm.readSeconds)} ›${TEXT1}`);
  if (choices.indexOf(rhythm.readSeconds) < 0)
    out.push(`----Every ${rhythmWords(rhythm.readSeconds)} (config.json)${GREY} checked=true`);
  choices.forEach((seconds) => {
    out.push(
      switchRow(
        `----Every ${rhythmWords(seconds)}`,
        rhythm.readSeconds === seconds,
        "service.intervalSeconds",
        String(seconds),
        programThere,
      ),
    );
  });
  if (publishes && positive(rhythm.publishSeconds)) {
    out.push(
      `----Boards get them every ${rhythmWords(Math.max(rhythm.publishSeconds, rhythm.readSeconds))}${GREY}`,
    );
  }
}

// the notices of a session: done and waiting come through a hook of Claude Code (its state is `hooks`), so without it they are
// one row that says what to do; a cache that expires needs none. A status.json of an older build has neither
function sessionSwitches(rows: string[], sessions: Loose, programThere: boolean): void {
  if (sessions === null || typeof sessions !== "object") return;
  const { sessionDone, sessionAsks, cacheExpires, hooks } = sessions;
  if (typeof sessionDone === "boolean" && typeof sessionAsks === "boolean" && typeof hooks === "string") {
    if (hooks === "installed" || hooks === "by hand") {
      rows.push(noticeRow("----When a session is done", sessionDone, "notify.sessionDone", programThere));
      rows.push(
        noticeRow("----When a session waits for you", sessionAsks, "notify.sessionAsks", programThere),
      );
    } else {
      const what =
        hooks === "switched off"
          ? "the hooks of Claude Code are switched off (disableAllHooks)"
          : "in a terminal, meter hooks install";
      rows.push(`----Session done or waiting: ${what}${GREY}`);
    }
  }
  if (typeof cacheExpires === "boolean") {
    rows.push(
      noticeRow("----When the cache of a session expires", cacheExpires, "notify.cacheExpires", programThere),
    );
  }
}

// the notices: of the plan limits (only while they are read), of sessions, and about an agent that has waited for long
function noticeSwitches(out: string[], notify: Loose, asleep: Loose, programThere: boolean): void {
  const rows: string[] = [];
  if (
    notify !== null &&
    typeof notify === "object" &&
    typeof notify.fiveHour === "boolean" &&
    typeof notify.week === "boolean"
  ) {
    rows.push(
      noticeRow("----Before the 5-hour limit ends", notify.fiveHour, "limits.notify.fiveHour", programThere),
    );
    rows.push(noticeRow("----Before the weekly limit ends", notify.week, "limits.notify.week", programThere));
    // a status.json of an older build has no `speed`
    if (typeof notify.speed === "boolean") {
      rows.push(
        noticeRow("----When the 5-hour limit burns fast", notify.speed, "limits.notify.speed", programThere),
      );
    }
    if (typeof notify.back === "boolean") {
      rows.push(
        noticeRow("----When a used-up limit is back", notify.back, "limits.notify.back", programThere),
      );
    }
  }
  sessionSwitches(rows, asleep, programThere);
  // nor has it `notify`; the switch is a number of minutes, null while it is off
  const minutes = asleep !== null && typeof asleep === "object" ? asleep.asleepMinutes : undefined;
  if (minutes === null || positive(minutes)) {
    rows.push(
      noticeRow(
        `----When an agent has waited for ${minutes === null ? ASLEEP_MINUTES : minutes} min`,
        minutes !== null,
        "notify.asleepMinutes",
        programThere,
        [ASLEEP_MINUTES, "null"],
      ),
    );
  }
  if (rows.length === 0) return;
  out.push(`--Notifications ›${TEXT1}`);
  Array.prototype.push.apply(out, rows);
  out.push(`----Send a test${programThere ? ` | ${NOTIFY_TEST}` : GREY}`);
}

// reading the plan limits, and the notices. The usage endpoint needs a yes of its own in a terminal: a row that says how,
// never a click
function limitSwitches(out: string[], limits: Loose, asleep: Loose, programThere: boolean): void {
  const on = limits !== null && typeof limits === "object" && !Array.isArray(limits);
  out.push(switchRow("--Read plan limits", on, "limits.enabled", on ? "false" : "true", programThere));
  noticeSwitches(out, on ? limits.notify : null, asleep, programThere);
  if (!on) return;
  out.push(
    limits.breakdown !== null && typeof limits.breakdown === "object"
      ? `--Usage by product: on${GREY}`
      : `--Usage by product: in a terminal, meter config set limits.oauthUsage true${GREY}`,
  );
}

export function settingsMenu(
  targets: Loose[] | null,
  plan: Plan | null,
  limits: Loose,
  asleep: Loose,
  rhythm: Loose,
  configPath: Loose,
  programThere: boolean,
): string[] {
  const out = [`Settings ›${TEXT1}`];
  // a target without a board publishes nothing: no switch that would look like it does
  const noBoard = targets !== null && targets.length > 0 && targets.every(boardless);
  rhythmMenu(
    out,
    rhythm === undefined ? null : rhythm,
    (targets || []).some(
      (target) =>
        target !== null && typeof target === "object" && !boardless(target) && target.enabled !== false,
    ),
    programThere,
  );
  limitSwitches(out, limits === undefined ? null : limits, asleep, programThere);
  if (noBoard) out.push(`--No board configured: the figures stay on this Mac${GREY}`);
  (targets || []).forEach((target) => {
    if (target === null || typeof target !== "object" || typeof target.name !== "string" || boardless(target))
      return;
    const on = target.enabled !== false;
    const nameOk = /^[a-z0-9][a-z0-9-]*$/.test(target.name);
    out.push(`--${shownName(target.name)} ›${TEXT1}`);
    out.push(
      switchRow(
        target.kind === "file" ? "----Write to this folder" : "----Publish to this board",
        on,
        nameOk ? `publish.${target.name}.enabled` : null,
        on ? "false" : "true",
        programThere,
      ),
    );
    (Array.isArray(target.items) ? target.items : []).forEach((item: Loose) => {
      if (
        item === null ||
        typeof item !== "object" ||
        typeof item.label !== "string" ||
        typeof item.on !== "boolean"
      )
        return;
      const trusted =
        nameOk &&
        typeof item.key === "string" &&
        SWITCH_KEY.test(item.key) &&
        item.key.indexOf(`publish.${target.name}.`) === 0;
      out.push(
        switchRow(
          `----${shownName(item.label)}${item.on && item.sent === false ? " (not sent)" : ""}`,
          item.on,
          trusted ? item.key : null,
          item.on ? "false" : "true",
          programThere,
        ),
      );
    });
  });
  if (!noBoard && limits !== null && typeof limits === "object" && typeof limits.publish === "boolean") {
    out.push(
      switchRow(
        "--Send plan limits to boards",
        limits.publish,
        "limits.publish",
        limits.publish ? "false" : "true",
        programThere,
      ),
    );
  }
  if (plan === null) {
    out.push(`--Limits: off${TEXT3}`);
  } else {
    const parts: string[] = [];
    let newest: Loose = null;
    plan.windows.forEach((w) => {
      if (newest === null || w.window === "seven_day") newest = w;
    });
    if (newest === null) parts.push("no current reading");
    else if (hasWord(SOURCE_WORDS, newest.source)) parts.push(SOURCE_WORDS[newest.source] as string);
    if (typeof limits.plan === "string" && limits.plan !== "") {
      parts.push(
        "plan " +
          text(limits.plan) +
          (hasWord(ORIGIN_WORDS, limits.planOrigin) ? ` (${ORIGIN_WORDS[limits.planOrigin]})` : ""),
      );
    }
    out.push(`--Limits: ${parts.length > 0 ? parts.join(" · ") : "on"}${TEXT3}`);
  }
  out.push(
    programThere
      ? '--Run setup… | bash=/bin/sh param1=-c param2=\'"$0" "$1" setup\' param3="__NODE__" param4="__CLI__" terminal=true'
      : `--Run setup…${GREY}`,
  );
  return out.concat(openConfig(configPath));
}
