import { dayText, localTime, whenText } from "./date-text.js";

// What may be said about the weekly limit, and what its use counts for just now. One rule for the page, the menu bar, `status.json`
// and the notification: a straight line through the use so far is right about the verdict more often than about the time, so the
// time is named late in the week and never by the hour. How often it is right is measured by `scripts/forecast-replay.mjs`
// (docs/forecast.md). Pure: numbers and times in, words out, no clock.

const HOUR_LENGTH = 3_600_000;

/** From this projected use at the reset on, in percent, it is not said that the limit lasts; */
const CLOSE_FROM = 90;
/** and over this one it is said that it may not last. Between the two: it will be close. */
const SHORT_OVER = 110;
/** From this hour of the week on the day is named on which the limit may run out, */
const DAY_FROM = 96;
/** and from this one the part of that day too. */
const PART_FROM = 120;

export interface WeekForecast {
  /** `lasts`: it should last until the reset; `close`: about used up at the reset; `short`: it may run out before */
  verdict: "lasts" | "close" | "short";
  /** the projected use at the reset, percent; over 100 when it does not reach that far */
  end: number;
  /** what may be named of the time it runs out, null with another verdict than `short` */
  named: "nothing" | "day" | "part" | null;
  /** when 100% is reached at this pace, in ms: arithmetic, hours to a day off; never to be shown as a time */
  out: number;
}

/** `end`, `out`: the straight line's use at the reset and its time of 100%; `hour`: the hour of the week it is judged at. */
export function forecastOf(end: number, out: number, hour: number): WeekForecast {
  const verdict = end < CLOSE_FROM ? "lasts" : end <= SHORT_OVER ? "close" : "short";
  const named = hour < DAY_FROM ? "nothing" : hour < PART_FROM ? "day" : "part";
  return { verdict, end, named: verdict === "short" ? named : null, out };
}

/** `on Tue 15 Dec`, `on Tue 15 Dec in the evening`, `in the night to Tue 15 Dec`. */
function onDay(forecast: WeekForecast, tz: string, today: string): string {
  const at = localTime(new Date(forecast.out).toISOString(), tz);
  const day = dayText(at.slice(0, 10), today);
  if (forecast.named !== "part") return `on ${day}`;
  const hour = Number(at.slice(11, 13));
  if (hour < 6) return `in the night to ${day}`;
  return `on ${day} in the ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}`;
}

/** The verdict as a sentence in two parts, the second one the news: `The weekly limit` + `may run out on Tue 15 Dec`. */
export function forecastWords(forecast: WeekForecast, tz: string, today: string): [string, string] {
  if (forecast.verdict === "lasts") return ["The weekly limit", "should last until the reset"];
  if (forecast.verdict === "close") return ["The weekly limit:", "it will be close"];
  return [
    "The weekly limit",
    forecast.named === "nothing" ? "may not last" : `may run out ${onDay(forecast, tz, today)}`,
  ];
}

/** The verdict beside the line of the curve, whose sentence stands above it. */
export const FORECAST_LABEL: Record<WeekForecast["verdict"], string> = {
  lasts: "At the average pace so far: it should last",
  close: "At the average pace so far: it will be close",
  short: "At the average pace so far: it may not last",
};

/** A time in which use counted at another rate toward the limits. */
interface LimitRate {
  from: string;
  until: string;
  /** what holds while it lasts, and after it for the week it ended in; `@` stands for its end */
  during: string;
  after: string;
}

/**
 * Anthropic's offers that change what use counts for, by date. They make the pace of the week a wrong guide to what comes after
 * them, and the figures are not corrected for it: the page says so instead. https://support.claude.com/en/articles/19096155
 */
const LIMIT_RATES: readonly LimitRate[] = [
  {
    from: "2026-12-21T19:00:00.000Z",
    until: "2027-01-04T00:00:00.000Z",
    during:
      "Anthropic's holiday offer: until @ use counts half toward both limits. After that the same work takes twice as much.",
    after:
      "Anthropic's holiday offer ended on @: use counted half until then. The same work now takes twice as much, so the pace so far says too little.",
  },
];

/** The sentences about such an offer with the instants each holds between; `resetsAt`: the end of the running week, when known. */
export function rateNotes(
  resetsAt: number | null,
  tz: string,
  today: string,
): { after: number; before: number; text: string }[] {
  return LIMIT_RATES.flatMap((rate) => {
    const from = Date.parse(rate.from);
    const until = Date.parse(rate.until);
    const say = (text: string): string => text.replace("@", whenText(rate.until, tz, today));
    return [
      { after: from, before: until, text: say(rate.during) },
      // only the week that holds the end has both rates in its pace
      ...(resetsAt !== null && until < resetsAt && until > resetsAt - 168 * HOUR_LENGTH
        ? [{ after: until, before: resetsAt, text: say(rate.after) }]
        : []),
    ];
  });
}
