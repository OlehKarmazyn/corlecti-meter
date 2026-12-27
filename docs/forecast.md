# The forecast of the week

The page says whether the weekly limit lasts until its reset; the menu bar says it when it will be close or may not, and one notification when it may not. This page says how that is judged and how often it is right.

## The rule

Meter takes the average pace since the reset and draws it on as a straight line: 40% used in the first 80 hours of the week leads to 84% at its end. Points that were given back count as used. It needs a day of readings.

| At the reset the pace leads to | It says |
|---|---|
| under 90% | The weekly limit should last until the reset |
| 90 to 110% | The weekly limit: it will be close |
| over 110% | The weekly limit may not last |

When the limit may run out, the time is named only as far as it can be known:

| In the week | It names |
|---|---|
| the first four days | nothing |
| the fifth day | the day: may run out on Tue 15 Dec |
| the last two days | the day and its part: may run out on Tue 15 Dec in the evening |

- **A day without work.** The status line reports only while Claude Code works. When the logs hold no use since the last reading, its figure still stands, and the page says since when nothing was used. Work on claude.ai or on a computer Meter does not read is not seen until the next reading.
- **An old reading.** When there was work after the last reading and the reading is a day old, nothing is said of the week.
- **The notification** comes once a week at most, from 75% used, when the pace leads to over 110%. It names no time: the moment it is first said is the one at which the time is least certain.
- **Holiday offers.** From 21 December 2026 to 3 January 2027, 16:00 Pacific time, Anthropic counts use half toward both limits ([its page](https://support.claude.com/en/articles/19096155)). The card says so until the end of the week the offer ends in. The figures are not corrected for it, so a pace from before the end is too low for the days after it.

One function decides all of this, `forecastOf` in `src/rules/forecast.ts`.

## How often it is right

Measured on 2,400 made-up weeks, asked every hour. In them 40% end before the reset.

| Day of the week | "Should last" is right | "May not last" is right | "Close" is said | Time off by (median) | The named day is right |
|---|---|---|---|---|---|
| 2 | 76% | 59% | 11% | 32 h | – |
| 3 | 78% | 65% | 13% | 24 h | – |
| 4 | 81% | 69% | 13% | 16 h | – |
| 5 | 86% | 72% | 17% | 11 h | 51% |
| 6 | 92% | 71% | 20% | 8 h | 68% |
| 7 | 97% | 70% | 22% | 4 h | 83% |

"May not last" is right when 100% was reached before the reset. The last two columns are about the weeks in which it was. The hour the line leads to is not shown, and the fifth column says why.

| The notice "may not last" | |
|---|---|
| comes in weeks that last (false alarms) | 10% |
| comes in weeks that end early | 79% |
| how long before the end (median) | 23 h |

A notice that also came at 50% used, and at every pace that leads to over 100%, came in 29% of the weeks that last.

- The weeks are made up: working hours, days off and heavy days at random, half of the weeks between about 66% and 122% of the limit. Your weeks may be more even or less.
- To measure again, after a change of the rule: `npm run build && node scripts/forecast-replay.mjs`. It runs the program's own functions; the same seed gives the same figures. Its first lines say how the weeks are made up and how to ask for others.
