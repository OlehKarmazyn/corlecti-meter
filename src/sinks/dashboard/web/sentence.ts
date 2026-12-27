import type { StatusLimits } from "../../../contract/status.js";
import { whenText } from "../../../rules/date-text.js";
import { localDay } from "../../../rules/day.js";
import { forecastWords } from "../../../rules/forecast.js";
import { forecastEnd, weekForecast, weekLastHour, weeklyNow } from "../../../rules/week.js";
import { between, esc, limitPercent, percentText } from "./format.js";
import type { WeekView } from "./model.js";

// The sentence at the top of the page: will the weekly limit last until the reset. Its verdict is the one of the week's curve, the
// menu and the notification (`forecastOf`), and there is none from an old reading, after the reset or in the first day of readings.
// Work after the newest reading makes it old; a day without work does not (`stands`). What it says changes with time while the page stays open, so every state is written ahead with the
// instants it holds between; the page's one clock (interact.ts) shows the right one, and without a script the one that held
// when the data was read is on show.

const HOUR = 3_600_000;
/** The share of the week when the figure was known is called the share now for this long. */
const FRESH_FOR = HOUR;

/** One state of the sentence: `text` and `more` are HTML; it holds from `after` until `before` (null: no end). */
interface Say {
  after: number | null;
  before: number | null;
  /** `hot`: the limit may not last, or is used up (red, and in words); `fine`: it lasts; "": close, or no verdict */
  tone: "hot" | "fine" | "";
  text: string;
  more: string;
}

type Words = Pick<Say, "tone" | "text" | "more">;

/** Where the pace leads, in tens: it is off by more than that for most of the week. Never less than what is used already. */
function aboutEnd(end: number, used: number): string {
  const tens = Math.max(Math.round(end / 10), Math.ceil(limitPercent(used) / 10)) * 10;
  return end < 5 ? "stay under 10%" : `reach about ${tens}%`;
}

/** The points given back this week, for a sentence with a pace: `weekLevels` counts them as used, so "78% used" is not all of it. */
function givenBack(week: WeekView): string {
  const points = Math.round((week.grantedPct ?? 0) * 10) / 10;
  if (points <= 0) return "";
  return ` ${points} ${points === 1 ? "point was" : "points were"} given back this week; the pace still counts ${points === 1 ? "it" : "them"} as used.`;
}

/** Why there is no forecast from the readings of this week, in words; `hour` is the hour of the week the figure stands to. */
function noForecast(
  week: WeekView | null,
  used: number,
  hour: number | null,
  when: (ms: number) => string,
  reset: string,
  /** when the reading was taken, only if newer ones failed: what it says is then about that time */
  behindSince: string | null,
): Words {
  if (used <= 0 && behindSince !== null) {
    return {
      tone: "",
      text: "<em>0%</em> was used at the last reading",
      more: `It is from ${behindSince}; newer figures could not be read. ${reset}`,
    };
  }
  if (used <= 0) {
    return {
      tone: "",
      text: "Nothing of the limit <em>is used yet</em>",
      more: `A forecast starts with the first use. ${reset}`,
    };
  }
  const percent = percentText(used);
  const first = percent.replace("u", "U");
  if (week === null || week.curve === null || week.firstReadingAt === null || hour === null) {
    return {
      tone: "",
      text: `<em>${first}</em> of the weekly limit is used`,
      more: `There are no hourly readings of this week here, so there is no forecast. ${reset}`,
    };
  }
  if (hour < 24) {
    return {
      tone: "",
      text: "It is <em>too early in the week</em> to judge",
      more: `${first} used so far. A forecast needs readings at least a day apart. ${reset}`,
    };
  }
  return {
    tone: "",
    text: "There are <em>too few readings</em> to judge",
    more: `${first} used so far. Readings began on ${when(Date.parse(week.firstReadingAt))}; a forecast needs a day of them. ${reset}`,
  };
}

function sayings(
  now: NonNullable<ReturnType<typeof weeklyNow<WeekView>>>,
  tz: string,
  today: string,
  behind: boolean,
  idle: StatusLimits["idle"],
): Say[] {
  const { used, readAt, stands, resetsAt, week } = now;
  const when = (ms: number): string => esc(whenText(new Date(ms).toISOString(), tz, today));
  const percent = percentText(used);
  const first = percent.replace("u", "U");
  const reset = `The week resets on ${when(resetsAt)}.`;
  const opens = `It opens again at the reset on ${when(resetsAt)}.`;
  // the states in their order, each until its end; one whose end has passed when it would begin is left out
  const follow = (...steps: [Words, number][]): Say[] => {
    const states: Say[] = [];
    let after: number | null = null;
    const old: Words = {
      tone: "",
      text: "The last reading is <em>too old to judge</em>",
      more: `It is from ${when(readAt)}: ${percent} used then. ${reset}`,
    };
    for (const [words, until] of [...steps, [old, resetsAt] as const]) {
      const before = Math.min(until, resetsAt);
      if (after !== null && before <= after) continue;
      states.push({ ...words, after, before });
      after = before;
    }
    states.push({
      after: resetsAt,
      before: null,
      tone: "",
      text: "The week has reset <em>since the last reading</em>",
      more: `The reset was on ${when(resetsAt)}. The next reading starts a new forecast.`,
    });
    return states;
  };
  const stale = forecastEnd(stands);
  if (used >= 100) {
    return follow([{ tone: "hot", text: "The weekly limit is <em>used up</em>", more: opens }, stale]);
  }
  const forecast = weekForecast(now);
  const hour = week === null ? null : weekLastHour(week, stands);
  if (week === null || forecast === null || hour === null) {
    return follow([noForecast(week, used, hour, when, reset, behind ? when(readAt) : null), stale]);
  }
  // the pace is the one of the hour the figure stands to: a while later the share of the week is said as of then
  const gone = Math.min(100, Math.round((hour / 168) * 100));
  const fresh = stands + FRESH_FOR;
  const [lead, news] = forecastWords(forecast, tz, today);
  const leads =
    forecast.verdict === "lasts"
      ? `At this pace you ${aboutEnd(forecast.end, used)} by ${when(resetsAt)}.`
      : forecast.verdict === "close"
        ? `At this pace it is about used up when the week resets on ${when(resetsAt)}.`
        : `At this pace it is used up before the week resets on ${when(resetsAt)}.`;
  const quiet = idle === undefined || stands === readAt ? null : when(Date.parse(idle.since));
  const facts =
    quiet === null
      ? [
          `${first} used, ${gone}% of the week gone.`,
          `At the last reading ${percent} was used and ${gone}% of the week was gone.`,
        ]
      : [
          `${first} used, nothing since ${quiet} as far as this Mac knows. ${gone}% of the week is gone.`,
          `When the logs were last read, on ${when(stands)}, ${percent} was used, nothing since ${quiet}, and ${gone}% of the week was gone.`,
        ];
  const verdict = (fact = ""): Words => ({
    tone: forecast.verdict === "short" ? "hot" : forecast.verdict === "lasts" ? "fine" : "",
    text: `${lead} <em>${esc(news)}</em>`,
    more: `${fact} ${leads}${givenBack(week)}`,
  });
  return follow(
    [verdict(facts[0]), Math.min(fresh, forecast.until)],
    [verdict(facts[1]), forecast.until],
    // the time the pace led to has come and no reading with it: what is known, and no guess
    [
      {
        tone: "",
        text: `<em>${first}</em> was used at the last reading`,
        more: `It is from ${when(readAt)}, and no newer one has come. ${reset}`,
      },
      stale,
    ],
  );
}

/** The sentence in all its states, the one that holds at `at` on show. */
export function sentence(
  limits: StatusLimits | undefined,
  weeks: readonly WeekView[] | undefined,
  tz: string,
  at: number,
): string {
  const now = weeklyNow(limits, weeks, tz);
  if (now === null) {
    return `<div class="verdict"><h2>There is <em>no weekly reading</em> yet</h2><p class="sub">The forecast starts with the first one.</p></div>`;
  }
  // a reading taken after the failure began (the status line's, a typed one) is not behind it
  const since = Date.parse(limits?.problem?.since ?? "");
  return sayings(now, tz, localDay(new Date(at).toISOString(), tz), now.readAt <= since, limits?.idle)
    .map(
      (s) =>
        `<div class="verdict${s.tone === "" ? "" : ` ${s.tone}`}"${between(s.after, s.before, at)}><h2>${s.text}</h2><p class="sub">${s.more}</p></div>`,
    )
    .join("\n");
}
