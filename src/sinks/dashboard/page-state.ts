// What a written page says about itself: a mark on its `<body>`, put there after the render, so the page and its script (whose
// hash is in the page's CSP) stay as they are. `web/refresh.ts` reads the mark in the browser.
//
//   data-refresh-ms       how long making this page took, reading included: the next refresh is expected to take as long
//   data-refresh          a refresh is running since this time: the page says so and loads itself again when it should be done
//   data-refresh-failed   the refresh of this time did not work: the page says that its figures are the earlier ones

const BODY = /\n<body data-meter-page((?: data-[a-z-]+="[^"<>]*")*)>\n/;

export type PageMark =
  | { state: "ready"; tookMs: number }
  | { state: "refreshing"; since: string; tookMs: number }
  | { state: "failed"; at: string; tookMs: number };

/** The mark of a page this build can refresh; null for any other file (an older build's page among them). */
export function markOf(html: string): PageMark | null {
  const found = BODY.exec(html);
  if (found === null) return null;
  const attribute = (name: string): string | null =>
    new RegExp(` ${name}="([^"]*)"`).exec(found[1] ?? "")?.[1] ?? null;
  const ms = Number(attribute("data-refresh-ms"));
  const tookMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const since = attribute("data-refresh");
  if (since !== null) return { state: "refreshing", since, tookMs };
  const at = attribute("data-refresh-failed");
  return at === null ? { state: "ready", tookMs } : { state: "failed", at, tookMs };
}

/** The same page with another mark. A file that has no place for one is a bug of the caller. */
export function withMark(html: string, mark: PageMark): string {
  if (!BODY.test(html)) throw new Error("the page has no place for its mark");
  const state =
    mark.state === "refreshing"
      ? ` data-refresh="${mark.since}"`
      : mark.state === "failed"
        ? ` data-refresh-failed="${mark.at}"`
        : "";
  return html.replace(
    BODY,
    () => `\n<body data-meter-page data-refresh-ms="${Math.round(mark.tookMs)}"${state}>\n`,
  );
}
