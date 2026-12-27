// The local page while the meter reads new logs behind it. `Open dashboard` opens the page that is ready and marks its `<body>`
// (`page-state.ts`): this says so beside "Updated …" and loads the page again when the new one should be there. A page opened
// from a file can ask nothing (no request, by its CSP), so it goes by the time the last refresh took. The artifact has none of this.

/** A refresh that started longer ago than this was cut off: the page stops waiting for it. */
const REFRESH_GIVE_UP_MS = 180_000;
/** Between two looks when the new page is not there yet, and the shortest first wait. */
const REFRESH_AGAIN_MS = 3_000;
/** The longest first wait: the last reading may have been a slow one (another computer copied, a busy Mac). */
const REFRESH_FIRST_MAX_MS = 30_000;

interface Clock {
  now(): number;
  later(run: () => void, ms: number): void;
  reload(): void;
}

function browserClock(doc: Document): Clock {
  const view = doc.defaultView;
  return {
    now: () => Date.now(),
    later: (run, ms) => {
      view?.setTimeout(run, ms);
    },
    reload: () => view?.location.reload(),
  };
}

/** Milliseconds until the page looks again; null when it has waited long enough. */
export function refreshWait(sinceMs: number, tookMs: number, nowMs: number): number | null {
  const age = nowMs - sinceMs;
  if (!Number.isFinite(age) || age < -60_000 || age >= REFRESH_GIVE_UP_MS) return null;
  // a little after the expected end: one load is calmer than two
  return Math.max(REFRESH_AGAIN_MS, Math.min(tookMs * 1.15 + 1_000, REFRESH_FIRST_MAX_MS) - age);
}

function sayRefresh(doc: Document, words: string, busy: boolean): void {
  const line = doc.querySelector("[data-refresh-line]");
  if (line === null) return;
  line.textContent = words;
  line.classList.toggle("busy", busy);
  (line as HTMLElement).hidden = false;
}

export function awaitRefresh(doc: Document, clock: Clock = browserClock(doc)): void {
  const waiting = doc.querySelector("[data-first-page]") !== null;
  const failed = waiting
    ? "The page could not be made. In Terminal, meter dashboard says why."
    : "New logs could not be read; these are the earlier figures";
  if (doc.body.hasAttribute("data-refresh-failed")) {
    sayRefresh(doc, failed, false);
    return;
  }
  const since = doc.body.getAttribute("data-refresh");
  if (since === null) return;
  const wait = refreshWait(
    Date.parse(since),
    Number(doc.body.getAttribute("data-refresh-ms")) || 0,
    clock.now(),
  );
  if (wait === null) {
    sayRefresh(doc, failed, false);
    return;
  }
  sayRefresh(doc, waiting ? "Reading your logs…" : "Reading new logs…", true);
  clock.later(() => clock.reload(), wait);
}
