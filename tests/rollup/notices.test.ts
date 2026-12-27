import assert from "node:assert/strict";
import { test } from "node:test";
import { dueBack, dueNotices, type NoticeInput, waitNotice } from "../../src/rollup/notices.js";
import type { Wait } from "../../src/rollup/waiting.js";

// Which notices are due before a plan limit runs out. Tuesday 1 Dec 2026, 12:00 UTC; the 5-hour window resets at 13:10, the
// week on Friday at 21:00.

const NOW = "2026-12-01T12:00:00.000Z";
const BOTH = { fiveHour: true, week: true, speed: false, speedPoints: 15 };
const lasts = () => false;
const mayNotLast = () => true;

const fiveHour = (usedPct: number, more = {}) => ({
  usedPct,
  readAt: "2026-12-01T11:58:00.000Z",
  resetsAt: "2026-12-01T13:10:00.000Z",
  grants: [],
  ...more,
});
const week = (usedPct: number, more = {}) => ({
  usedPct,
  readAt: "2026-12-01T11:58:00.000Z",
  resetsAt: "2026-12-04T21:00:00.000Z",
  grants: [],
  ...more,
});
const due = (more: Partial<NoticeInput>) =>
  dueNotices({
    now: NOW,
    timezone: "UTC",
    wants: BOTH,
    fiveHour: null,
    week: null,
    weekMayNotLast: lasts,
    said: [],
    ...more,
  });
const titles = (more: Partial<NoticeInput>) => due(more).notices.map((notice) => notice.title);

test("5-hour: due from 80%, with the reset and how long until then", () => {
  assert.deepEqual(due({ fiveHour: fiveHour(82) }).notices, [
    { title: "5-hour limit: 82% used", body: "It resets at 13:10, in 1 h 10 min." },
  ]);
  assert.deepEqual(titles({ fiveHour: fiveHour(80) }), ["5-hour limit: 80% used"]);
  assert.deepEqual(titles({ fiveHour: fiveHour(79.9) }), []);
});

test("5-hour: the time left reads in minutes, in whole hours, and never as nothing", () => {
  const body = (resetsAt: string) => due({ fiveHour: fiveHour(82, { resetsAt }) }).notices[0]?.body;
  assert.equal(body("2026-12-01T12:40:00.000Z"), "It resets at 12:40, in 40 min.");
  assert.equal(body("2026-12-01T14:00:00.000Z"), "It resets at 14:00, in 2 h.");
  assert.equal(body("2026-12-01T12:00:10.000Z"), "It resets at 12:00, in 1 min.");
});

test("weekly forecast: due from 75% when the page says that the week may not last, with no day and no hour", () => {
  assert.deepEqual(due({ week: week(78), weekMayNotLast: mayNotLast }).notices, [
    {
      title: "The weekly limit may not last",
      body: "78% used. At this pace it is used up before the reset, Fri 21:00.",
    },
  ]);
  assert.deepEqual(titles({ week: week(75), weekMayNotLast: mayNotLast }), ["The weekly limit may not last"]);
  assert.deepEqual(titles({ week: week(74.9), weekMayNotLast: mayNotLast }), []);
  assert.deepEqual(titles({ week: week(78), weekMayNotLast: lasts }), []);
});

test("weekly level: due from 90%, with no forecast", () => {
  assert.deepEqual(due({ week: week(91) }).notices, [
    { title: "Weekly limit: 91% used", body: "It resets Fri 21:00." },
  ]);
  assert.deepEqual(titles({ week: week(90) }), ["Weekly limit: 90% used"]);
  assert.deepEqual(titles({ week: week(89.9) }), []);
});

test("weekly level and forecast due at once: the level alone, and the forecast is not said later either", () => {
  const first = due({ week: week(91), weekMayNotLast: mayNotLast });
  assert.deepEqual(
    first.notices.map((notice) => notice.title),
    ["Weekly limit: 91% used"],
  );
  assert.deepEqual(titles({ week: week(91), weekMayNotLast: mayNotLast, said: first.said }), []);
});

test("a forecast that was said does not hold back the level", () => {
  const { said } = due({ week: week(78), weekMayNotLast: mayNotLast });
  assert.deepEqual(titles({ week: week(90), said }), ["Weekly limit: 90% used"]);
});

test("both limits at once are two notices", () => {
  assert.deepEqual(titles({ fiveHour: fiveHour(82), week: week(91) }), [
    "5-hour limit: 82% used",
    "Weekly limit: 91% used",
  ]);
});

test("once per window: a higher reading of the same window says nothing", () => {
  const { said } = due({ fiveHour: fiveHour(82) });
  assert.deepEqual(titles({ fiveHour: fiveHour(97, { readAt: "2026-12-01T11:59:00.000Z" }), said }), []);
});

test("a reset that moves by seconds is the same window, also across the half minute", () => {
  const { said } = due({ fiveHour: fiveHour(82, { resetsAt: "2026-12-01T13:10:29.900Z" }) });
  assert.deepEqual(titles({ fiveHour: fiveHour(83, { resetsAt: "2026-12-01T13:10:30.200Z" }), said }), []);
  assert.deepEqual(titles({ fiveHour: fiveHour(83, { resetsAt: "2026-12-01T13:09:31.000Z" }), said }), []);
});

test("a new 5-hour window is told about again", () => {
  const { said } = due({ fiveHour: fiveHour(82) });
  const next = fiveHour(85, { readAt: "2026-12-01T16:00:00.000Z", resetsAt: "2026-12-01T18:10:00.000Z" });
  assert.deepEqual(titles({ now: "2026-12-01T16:01:00.000Z", fiveHour: next, said }), [
    "5-hour limit: 85% used",
  ]);
});

test("two resets that take turns are told about once each, not at every turn", () => {
  const a = fiveHour(82);
  const b = fiveHour(84, { resetsAt: "2026-12-01T14:30:00.000Z" });
  const first = due({ fiveHour: a });
  const second = due({ fiveHour: b, said: first.said });
  assert.equal(second.notices.length, 1);
  assert.deepEqual(titles({ fiveHour: a, said: second.said }), []);
  assert.deepEqual(titles({ fiveHour: b, said: second.said }), []);
});

test("the week's reset moved inside its day is the same week, moved to another day a new one", () => {
  const { said } = due({ week: week(91) });
  assert.deepEqual(titles({ week: week(92, { resetsAt: "2026-12-04T18:00:00.000Z" }), said }), []);
  assert.deepEqual(titles({ week: week(92, { resetsAt: "2026-12-06T18:00:00.000Z" }), said }), [
    "Weekly limit: 92% used",
  ]);
});

test("many points given back after the reading of a notice arm the week again, not the 5 hours", () => {
  const { said } = due({ fiveHour: fiveHour(82), week: week(91) });
  const later = "2026-12-01T12:30:00.000Z";
  const readAt = "2026-12-01T12:29:00.000Z";
  // the reading that showed the drop came in before the notice went out, and was confirmed after it
  const grants = [{ at: "2026-12-01T11:59:00.000Z", points: 30 }];
  assert.deepEqual(titles({ now: later, week: week(61, { readAt, grants }), said }), []);
  assert.deepEqual(
    titles({
      now: later,
      fiveHour: fiveHour(81, { readAt, grants }),
      week: week(93, { readAt, grants }),
      said,
    }),
    ["Weekly limit: 93% used"],
  );
});

test("two sources that disagree by a few points do not repeat the week's notice", () => {
  const { said } = due({ week: week(91) });
  const grants = [{ at: "2026-12-01T12:10:00.000Z", points: 6 }];
  const readAt = "2026-12-01T12:29:00.000Z";
  assert.deepEqual(titles({ now: "2026-12-01T12:30:00.000Z", week: week(91, { readAt, grants }), said }), []);
});

test("points given back before the notice do not repeat it", () => {
  const grants = [{ at: "2026-12-01T10:00:00.000Z", points: 30 }];
  const { said } = due({ week: week(91, { grants }) });
  assert.deepEqual(titles({ week: week(92, { grants }), said }), []);
});

test("a reset that moves later in its day, seen after the old one has passed, repeats nothing", () => {
  const { said } = due({ week: week(92, { resetsAt: "2026-12-01T13:00:00.000Z" }) });
  assert.deepEqual(
    titles({
      now: "2026-12-01T13:05:00.000Z",
      week: week(93, { readAt: "2026-12-01T13:04:00.000Z", resetsAt: "2026-12-01T17:00:00.000Z" }),
      said,
    }),
    [],
  );
});

test("only a reading of the last 15 minutes speaks, and none from the future", () => {
  assert.deepEqual(titles({ fiveHour: fiveHour(82, { readAt: "2026-12-01T11:45:00.000Z" }) }), [
    "5-hour limit: 82% used",
  ]);
  assert.deepEqual(titles({ fiveHour: fiveHour(82, { readAt: "2026-12-01T11:44:59.000Z" }) }), []);
  assert.deepEqual(titles({ week: week(95, { readAt: "2026-12-01T11:44:59.000Z" }) }), []);
  assert.deepEqual(titles({ week: week(95, { readAt: "2026-12-01T12:00:01.000Z" }) }), []);
});

test("a reset that has passed, or none at all, says nothing", () => {
  assert.deepEqual(titles({ fiveHour: fiveHour(95, { resetsAt: NOW }) }), []);
  assert.deepEqual(titles({ fiveHour: fiveHour(95, { resetsAt: null }) }), []);
});

test("a switch that is off keeps its limit quiet and asks for no forecast", () => {
  const never = () => {
    throw new Error("the forecast must not be asked for");
  };
  const both = { fiveHour: fiveHour(95), week: week(78), weekMayNotLast: never };
  assert.deepEqual(titles({ ...both, wants: { ...BOTH, week: false } }), ["5-hour limit: 95% used"]);
  assert.deepEqual(titles({ ...both, wants: { ...BOTH, fiveHour: false, week: false } }), []);
  assert.deepEqual(titles({ week: week(91), weekMayNotLast: never }), ["Weekly limit: 91% used"]);
});

test("the memory drops a window a day after its reset", () => {
  const { said } = due({ fiveHour: fiveHour(82) });
  assert.equal(said.length, 1);
  assert.deepEqual(due({ now: "2026-12-02T13:10:00.000Z", said }).said, []);
});

test("times are of the given zone, and a reset a second short of the hour is that hour", () => {
  const input = { week: week(91, { resetsAt: "2026-12-04T20:59:59.700Z" }), timezone: "Asia/Tokyo" };
  assert.equal(due(input).notices[0]?.body, "It resets Sat 06:00.");
});

// The 5-hour limit that burns fast. The made-up window most tests use resets at 13:00: 0% at 08:00, 9% at 08:12:20, 33% at
// 08:24:20.

const FAST = { fiveHour: true, week: true, speed: true, speedPoints: 15 };
const at = (time: string) => `2026-11-12T${time}.000Z`;

type Source = "statusline" | "oauth" | "manual";

/** A 5-hour window with these readings, oldest first; from the status line unless a source is named. */
const burn = (readings: [string, number, Source?][], more = {}) => {
  const list = readings.map(([time, pct, source = "statusline" as const]) => ({ at: at(time), pct, source }));
  return {
    usedPct: list.at(-1)?.pct ?? 0,
    readAt: list.at(-1)?.at ?? "",
    resetsAt: "2026-11-12T13:00:00.000Z",
    grants: [],
    readings: list,
    ...more,
  };
};
const fast = (now: string, window: NoticeInput["fiveHour"], more: Partial<NoticeInput> = {}) =>
  due({ now: at(now), wants: FAST, fiveHour: window, ...more });
const said = (now: string, window: NoticeInput["fiveHour"], more: Partial<NoticeInput> = {}) =>
  fast(now, window, more).notices.map((notice) => notice.title);
const DAY: [string, number][] = [
  ["08:00:00", 0],
  ["08:12:20", 9],
  ["08:24:20", 33],
];

test("speed: silent at 08:12, due at 08:24 with the speed, the end at this pace and the time left to the reset", () => {
  assert.deepEqual(said("08:12:40", burn(DAY.slice(0, 2))), []);
  assert.deepEqual(fast("08:24:40", burn(DAY)).notices, [
    {
      title: "5-hour limit: +24% in 12 min",
      body: "33% used. At this pace it ends at 08:58, 4 h 2 min before the reset.",
    },
  ]);
});

test("speed: due from the set points of 10 minutes on", () => {
  const points = (speedPoints: number) => said("08:24:40", burn(DAY), { wants: { ...FAST, speedPoints } });
  assert.deepEqual(points(20), ["5-hour limit: +24% in 12 min"]);
  assert.deepEqual(points(21), []);
  const tenMinutes = (from: number) =>
    said(
      "10:10:00",
      burn([
        ["10:00:00", from],
        ["10:10:00", 25],
      ]),
    );
  assert.deepEqual(tenMinutes(10), ["5-hour limit: +15% in 10 min"]);
  assert.deepEqual(tenMinutes(11), []);
});

test("speed: none from 80% on", () => {
  const to = (from: number, used: number) =>
    said(
      "10:10:00",
      burn([
        ["10:00:00", from],
        ["10:10:00", used],
      ]),
      { wants: { ...FAST, fiveHour: false } },
    );
  assert.deepEqual(to(59, 79), ["5-hour limit: +20% in 10 min"]);
  assert.deepEqual(to(60, 80), []);
});

test("speed: none when the limit would last until its reset", () => {
  // at this pace it ends at 08:57:50
  assert.deepEqual(said("08:24:40", burn(DAY, { resetsAt: at("08:57:00") })), []);
  assert.deepEqual(said("08:24:40", burn(DAY, { resetsAt: at("08:59:00") })), [
    "5-hour limit: +24% in 12 min",
  ]);
});

test("speed: compared only with a reading 5 to 20 minutes older; the start of the window is no reading", () => {
  const pair = (older: string, newest: string, used: number) =>
    said(
      newest,
      burn([
        [older, 10],
        [newest, used],
      ]),
    );
  assert.deepEqual(pair("10:00:00", "10:05:00", 30), ["5-hour limit: +20% in 5 min"]);
  assert.deepEqual(pair("10:00:01", "10:05:00", 30), []);
  assert.deepEqual(pair("10:00:00", "10:20:00", 50), ["5-hour limit: +40% in 20 min"]);
  assert.deepEqual(pair("09:59:59", "10:20:00", 50), []);
  assert.deepEqual(said("10:10:00", burn([["10:10:00", 40]])), []);
});

test("speed: of the older readings the one closest to 10 minutes older counts", () => {
  const window = (middle: number, newest: number) =>
    burn([
      ["10:02:00", 0],
      ["10:11:00", middle],
      ["10:20:00", newest],
    ]);
  // from 10:11 it is 10 points in 9 minutes, from 10:02 it would be 30 in 18
  assert.deepEqual(said("10:20:00", window(20, 30)), []);
  // from 10:11 it is 18 points in 9 minutes, from 10:02 only 20 in 18
  assert.deepEqual(
    said(
      "10:20:00",
      burn([
        ["10:02:00", 20],
        ["10:11:00", 22],
        ["10:20:00", 40],
      ]),
    ),
    ["5-hour limit: +18% in 9 min"],
  );
});

test("speed: two readings around a sleep of the Mac give none", () => {
  assert.deepEqual(
    said(
      "09:30:00",
      burn([
        ["09:00:00", 5],
        ["09:30:00", 75],
      ]),
    ),
    [],
  );
});

test("speed: a newest reading of more than 15 minutes ago gives none", () => {
  assert.deepEqual(said("08:39:20", burn(DAY)), ["5-hour limit: +24% in 12 min"]);
  assert.deepEqual(said("08:39:21", burn(DAY)), []);
});

test("speed: a switch that is off keeps it quiet", () => {
  assert.deepEqual(said("08:24:40", burn(DAY), { wants: { ...FAST, speed: false } }), []);
});

test("speed: once per window, and again in the next one of the same day", () => {
  const first = fast("08:24:40", burn(DAY));
  const faster = burn([
    ["08:24:20", 33],
    ["08:34:20", 70],
  ]);
  assert.deepEqual(said("08:34:40", faster, { said: first.said }), []);
  const given = [{ at: at("08:28:00"), points: 25 }];
  assert.deepEqual(said("08:34:40", { ...faster, grants: given }, { said: first.said }), []);
  const next = burn(
    [
      ["14:00:00", 5],
      ["14:10:00", 30],
    ],
    { resetsAt: at("18:30:00") },
  );
  assert.deepEqual(said("14:10:00", next, { said: first.said }), ["5-hour limit: +25% in 10 min"]);
});

test("speed: its notice does not silence the one at 80%", () => {
  const first = fast("08:24:40", burn(DAY));
  const later = burn([
    ["08:37:10", 71],
    ["08:47:00", 84],
  ]);
  assert.deepEqual(said("08:47:00", later, { said: first.said }), ["5-hour limit: 84% used"]);
});

test("speed: the notice at 80% silences it, also for points given back later in that window", () => {
  const first = fast(
    "10:10:00",
    burn([
      ["10:00:00", 55],
      ["10:10:00", 85],
    ]),
  );
  assert.deepEqual(
    first.notices.map((notice) => notice.title),
    ["5-hour limit: 85% used"],
  );
  const later = burn(
    [
      ["10:30:00", 10],
      ["10:40:00", 40],
    ],
    { grants: [{ at: at("10:30:00"), points: 75 }] },
  );
  assert.deepEqual(said("10:40:00", later, { said: first.said }), []);
});

/** Status-line readings of two sessions, one of them idle: 10, 25, 60, then 10 and 25 again, then the newest. */
const twoSessions = (newest: number) =>
  burn([
    ["10:00:00", 10],
    ["10:05:00", 25],
    ["10:10:00", 60],
    ["10:15:00", 10],
    ["10:20:00", 25],
    ["10:25:00", newest],
  ]);

test("speed: a status line that says less than before is an idle session: it is left out and starts nothing", () => {
  // from the 10% of 10:15 it would be 52 points in 10 minutes, from the 25% of 10:20 37 points in 5
  assert.deepEqual(said("10:25:30", twoSessions(62)), []);
  // judged from the 60% of 10:10: 15 points in 15 minutes
  assert.deepEqual(said("10:25:30", twoSessions(75), { wants: { ...FAST, speedPoints: 10 } }), [
    "5-hour limit: +15% in 15 min",
  ]);
});

test("speed: an idle session's newest figure leaves the reading before it the newest", () => {
  const window = burn([
    ["10:00:00", 10],
    ["10:10:00", 40],
    ["10:14:00", 12],
  ]);
  assert.deepEqual(fast("10:14:30", window).notices, [
    {
      title: "5-hour limit: +30% in 10 min",
      body: "40% used. At this pace it ends at 10:30, 2 h 30 min before the reset.",
    },
  ]);
});

test("speed: an endpoint or typed reading that fell starts anew from there", () => {
  for (const source of ["oauth", "manual"] as const) {
    const window = burn([
      ["10:05:00", 40, source],
      ["10:10:00", 10, source],
      ["10:15:00", 30, source],
    ]);
    assert.deepEqual(said("10:15:30", window), ["5-hour limit: +20% in 5 min"], source);
  }
});

test("speed: a small dip of the endpoint reads as the figure before it", () => {
  const window = burn([
    ["11:00:00", 26, "oauth"],
    ["11:05:00", 22, "oauth"],
    ["11:15:00", 37, "oauth"],
  ]);
  assert.deepEqual(said("11:15:30", window), []);
});

test("speed: an idle session's figure from before points were given back is no jump", () => {
  const readings: [string, number, Source?][] = [
    ["10:00:00", 70, "oauth"],
    ["10:05:00", 20, "oauth"],
    ["10:15:00", 70],
  ];
  assert.deepEqual(said("10:15:30", burn(readings)), []);
  // and it hides no later reading of the status line, which prints the old figure again and again
  const later: [string, number, Source?][] = [
    ["10:12:00", 70],
    ["10:13:00", 70],
    ["10:15:00", 45],
    ["10:16:00", 46],
    ["10:25:00", 66],
    ["10:25:30", 67],
  ];
  assert.deepEqual(said("10:25:30", burn([...readings.slice(0, 2), ...later])), [
    "5-hour limit: +22% in 11 min",
  ]);
});

test("speed: a figure that an idle session prints again is no reading to start from", () => {
  // an hour of use elsewhere: the terminal says 10% again and again, then the first answer says 40%
  const window = burn([
    ["10:00:00", 10],
    ["10:50:00", 10],
    ["11:00:00", 10],
    ["11:00:30", 40],
    ["11:08:00", 41],
  ]);
  assert.deepEqual(said("11:08:30", window), []);
});

test("speed: two sources that disagree are no speed", () => {
  const lateEndpoint: [string, number, Source?][] = [
    ["10:00:00", 45],
    ["10:05:00", 30, "oauth"],
    ["10:06:00", 45],
    ["10:15:00", 46],
  ];
  assert.deepEqual(said("10:15:30", burn(lateEndpoint)), []);
  const staleFirst: [string, number, Source?][] = [
    ["10:00:00", 10],
    ["10:10:00", 40, "oauth"],
  ];
  assert.deepEqual(said("10:10:30", burn(staleFirst)), []);
});

test("speed: an end that is past by now is said as now", () => {
  const window = burn([
    ["10:00:00", 25],
    ["10:10:00", 65],
  ]);
  assert.deepEqual(fast("10:23:00", window).notices, [
    {
      title: "5-hour limit: +40% in 10 min",
      body: "65% used. At this pace it ends at 10:23, 2 h 37 min before the reset.",
    },
  ]);
});

test("speed: its own newest reading has to be recent, whatever the window's is", () => {
  const window = burn(DAY, { readAt: at("11:30:00") });
  assert.deepEqual(said("11:30:30", window), []);
});

/** A session of my-app, silent since 14:05 in Warsaw; now it is 14:50 there. */
const waiting = (over: Partial<Wait> & { project?: string | null }) =>
  waitNotice(
    {
      sessionId: "SECRET-session",
      project: "my-app",
      kind: "command",
      inSubAgent: false,
      openedAt: "2026-12-01T13:00:00.000Z",
      since: "2026-12-01T13:05:40.000Z",
      certainty: "waits",
      until: null,
      keys: ["SECRET-session:toolu_1"],
      personAt: null,
      ...over,
    },
    { now: "2026-12-01T13:50:45.000Z", timezone: "Europe/Warsaw" },
  );

test("a session that waits: its project, for how long, for what and since when", () => {
  assert.deepEqual(waiting({ kind: "command" }), {
    title: "my-app has been waiting for 45 min",
    body: "For a command that has not come back since 14:05.",
  });
  assert.deepEqual(waiting({ kind: "tool" }), {
    title: "my-app has been waiting for 45 min",
    body: "For a tool that has not come back since 14:05.",
  });
  assert.deepEqual(waiting({ kind: "wakeup", until: "2026-12-01T14:20:00.000Z" }), {
    title: "my-app has been waiting for 45 min",
    body: "It goes on by itself at 15:20.",
  });
});

test("of a background command the notice never says that the session is waiting", () => {
  assert.deepEqual(waiting({ kind: "background_command", certainty: "runs" }), {
    title: "my-app: a background command has been running for 51 min",
    body: "Nothing else has happened in the session since 14:05.",
  });
  assert.deepEqual(waiting({ kind: "background_command", certainty: "runs", inSubAgent: true }), {
    title: "my-app: a background command has been running for 51 min",
    body: "In a sub-agent. Nothing else has happened in the session since 14:05.",
  });
});

test("a sub-agent may also be waiting for a permission, and the notice says so", () => {
  assert.equal(
    waiting({ kind: "command", inSubAgent: true }).body,
    "For a command that has not come back, or for your permission, since 14:05.",
  );
  assert.equal(
    waiting({ kind: "tool", inSubAgent: true }).body,
    "For a tool that has not come back, or for your permission, since 14:05.",
  );
});

test("a session the history does not know has no name, and a name stays on one line", () => {
  assert.equal(waiting({ project: null }).title, "A session has been waiting for 45 min");
  assert.equal(waiting({ project: "my\n\tapp\u0000" }).title, "my app has been waiting for 45 min");
  assert.equal(waiting({ project: "\n" }).title, "A session has been waiting for 45 min");
});

// the limit is back

const ENDED = { resetsAt: "2026-12-01T11:50:00.000Z", usedPct: 98, readAt: "2026-12-01T10:00:00.000Z" };
const back = (more: Partial<Parameters<typeof dueBack>[0]>) =>
  dueBack({ now: NOW, fiveHour: null, week: null, said: [], ...more });

test("a used-up limit is back: said within 30 minutes of the reset, with how far it was used", () => {
  assert.deepEqual(back({ fiveHour: ENDED }).notices, [
    { title: "The 5-hour limit is back", body: "It was used up to 98%." },
  ]);
  assert.deepEqual(back({ week: { ...ENDED, usedPct: 95 } }).notices, [
    { title: "The weekly limit is back", body: "It was used up to 95%." },
  ]);
  assert.equal(back({ fiveHour: { ...ENDED, resetsAt: "2026-12-01T11:30:00.000Z" } }).notices.length, 1);
});

test("silent: under 95%, before the reset, or when the Mac slept through more than 30 minutes after it", () => {
  for (const window of [
    { ...ENDED, usedPct: 94.9 },
    { ...ENDED, resetsAt: "2026-12-01T12:01:00.000Z" },
    { ...ENDED, resetsAt: "2026-12-01T11:29:00.000Z" },
  ]) {
    assert.deepEqual(back({ fiveHour: window, week: window }).notices, [], JSON.stringify(window));
  }
});

test("once per window: the memory holds, and another window arms it again", () => {
  const first = back({ fiveHour: ENDED, week: ENDED });
  assert.equal(first.notices.length, 2);
  assert.deepEqual(back({ fiveHour: ENDED, week: ENDED, said: first.said }).notices, []);
  const next = { ...ENDED, resetsAt: "2026-12-01T16:50:00.000Z" };
  assert.equal(back({ now: "2026-12-01T17:00:00.000Z", fiveHour: next, said: first.said }).notices.length, 1);
});
