import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { bundleSource } from "../../src/sinks/dashboard/bundle.js";
import { chartTipTop, interact, spanText } from "../../src/sinks/dashboard/web/interact.js";
import { NO_VIEWS, type PageViews } from "../../src/sinks/dashboard/web/views.js";

// A hand-made document with only the calls `interact` makes: no DOM library is installed (zero dependencies), and the
// tests here care about what the script does when a panel is absent, not about layout.
class El {
  attrs = new Map<string, string>();
  hidden = false;
  disabled = false;
  checked = true;
  textContent = "";
  style: Record<string, string> = {};
  classes = new Set<string>();
  classList = {
    add: (c: string) => this.classes.add(c),
    remove: (c: string) => this.classes.delete(c),
    toggle: (c: string, on?: boolean) => {
      const want = on ?? !this.classes.has(c);
      if (want) this.classes.add(c);
      else this.classes.delete(c);
      return want;
    },
    contains: (c: string) => this.classes.has(c),
  };
  constructor(attrs: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
  closest() {
    return null;
  }
  querySelector() {
    return null;
  }
  querySelectorAll(): El[] {
    return [];
  }
  focus() {}
  getBoundingClientRect() {
    return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }
}

function fakeDocument(lists: Record<string, El[]>, hash: string) {
  const listeners: string[] = [];
  const main = new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" });
  const body = new El();
  const view = {
    location: { hash, pathname: "/", search: "" },
    history: { replaceState() {}, pushState() {} },
    get localStorage(): never {
      throw new Error("storage denied");
    },
    scrollX: 0,
    scrollY: 0,
    addEventListener: (type: string) => listeners.push(`window:${type}`),
  };
  const doc = {
    documentElement: new El(),
    body,
    activeElement: null,
    defaultView: view,
    querySelector: (selector: string) => (selector === "main" ? main : (lists[selector]?.[0] ?? null)),
    querySelectorAll: (selector: string) => lists[selector] ?? [],
    getElementById: () => null,
    addEventListener: (type: string) => listeners.push(`doc:${type}`),
  };
  return { doc: doc as unknown as Document, listeners, main, body };
}

test("interact on a page with no menu, tables, tooltips or panels throws nothing", () => {
  const { doc } = fakeDocument({}, "");
  assert.doesNotThrow(() => interact(doc));
});

test("a second interact call binds nothing and returns a handle that refreshes", () => {
  const { doc, listeners } = fakeDocument({}, "");
  interact(doc);
  const bound = listeners.length;
  assert.ok(bound > 0);
  const again = interact(doc);
  assert.equal(listeners.length, bound);
  assert.doesNotThrow(() => again.refresh());
});

test("a hash asking for a metric the chart does not offer falls back to cost", () => {
  const cost = new El({ "data-set-metric": "cost" });
  const requests = new El({ "data-set-metric": "requests" });
  const { doc } = fakeDocument(
    {
      ".chart[data-metric]": [new El({ "data-metric": "cost", "data-range": "30" })],
      "[data-set-metric]": [cost, requests],
    },
    "#y=prompts",
  );
  interact(doc);
  assert.equal(cost.getAttribute("aria-pressed"), "true");
  assert.equal(requests.getAttribute("aria-pressed"), "false");
});

test("a day in the address shows the details and the table of that day only", () => {
  const today = new El({ "data-view": "2026-10-09", "data-title": "today" });
  const other = new El({ "data-view": "2026-10-08", "data-title": "Thu 8 Oct" });
  const week = new El({ "data-view": "week", "data-title": "last 7 days, today included" });
  const table = new El({ "data-view": "2026-10-08", "data-tab": "projects", "data-rows": "0" });
  const weekTable = new El({ "data-view": "week", "data-tab": "projects", "data-rows": "0" });
  const heading = new El();
  const { doc } = fakeDocument(
    {
      ".det[data-view]": [week, other, today],
      ".tbl[data-view]": [weekTable, table],
      '[data-title-of="view"]': [heading],
    },
    "#day=2026-10-08",
  );
  interact(doc);
  assert.deepEqual([week.hidden, other.hidden, today.hidden], [true, false, true]);
  assert.deepEqual([weekTable.hidden, table.hidden], [true, false]);
  assert.equal(heading.textContent, "Thu 8 Oct");
});

function storedDocument(
  initial: { main: El; lists: Record<string, El[]> },
  extra: { hash?: string; stored?: [string, string][] } = {},
) {
  const current = { main: initial.main, lists: initial.lists };
  const store = new Map([["meter-dashboard-columns", '["input"]'], ...(extra.stored ?? [])]);
  let added = 0;
  const handlers = new Map<string, (event: unknown) => void>();
  const writes: string[] = [];
  const view = {
    location: { hash: extra.hash ?? "", pathname: "/", search: "" },
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => writes.push(url),
      pushState: (_s: unknown, _t: string, url: string) => writes.push(url),
    },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    scrollX: 0,
    scrollY: 0,
    addEventListener: () => {
      added++;
    },
  };
  const doc = {
    documentElement: new El(),
    body: new El(),
    activeElement: null,
    defaultView: view,
    querySelector: (s: string) => (s === "main" ? current.main : (current.lists[s]?.[0] ?? null)),
    querySelectorAll: (s: string) => current.lists[s] ?? [],
    getElementById: () => null,
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      added++;
      handlers.set(type, handler);
    },
  };
  return { doc: doc as unknown as Document, current, listeners: () => added, handlers, writes, store };
}

const rootOf = (doc: Document): El => doc.documentElement as unknown as El;

test("the viewer's columns hold after a re-render", () => {
  const first = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: {},
  });
  const handle = interact(first.doc);
  assert.equal(rootOf(first.doc).classes.has("show-c-input"), true);
  const fresh = new El({ "data-first": "2026-10-08", "data-today": "2026-10-10" });
  first.current.main = fresh;
  handle.refresh();
  assert.equal(rootOf(first.doc).classes.has("show-c-input"), true);
});

test("a second run of the script over the same document adds no listener", () => {
  const { doc, listeners } = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: {},
  });
  const run = (): void => {
    const context: Record<string, unknown> = { URLSearchParams };
    runInNewContext(bundleSource(), context);
    (context.MeterDashboard as { interact(d: Document): unknown }).interact(doc);
  };
  run();
  const after = listeners();
  assert.ok(after > 0);
  run();
  assert.equal(listeners(), after);
});

/** The later views of a page whose projects have these names. */
function projectViews(names: string[]): () => PageViews {
  const projects = new Map(names.map((name, i): [string, () => string] => [String(i), () => `<${name}>`]));
  return () => ({ ...NO_VIEWS, projects, names });
}

test("an open project hides the page's blocks and nothing else hides it", () => {
  const main = new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" });
  const panel = new El({ "data-project": "0", "data-name": "alpha" });
  const lists = { ".project-panel": [panel], '.project-panel[data-project="0"]': [panel] };
  const { doc, handlers } = storedDocument({ main, lists }, { hash: "#project=0" });
  interact(doc, { views: projectViews(["alpha"]) });
  assert.equal(panel.hidden, false);
  assert.equal(main.classes.has("viewing"), true);
  click(handlers, new El({ "data-act": "back" }));
  assert.equal(panel.hidden, true);
  assert.equal(main.classes.has("viewing"), false);
});

function projectLists(names: string[]): Record<string, El[]> {
  const panels = names.map((name, i) => new El({ "data-project": String(i), "data-name": name }));
  const lists: Record<string, El[]> = { ".project-panel": panels };
  panels.forEach((p, i) => {
    lists[`.project-panel[data-project="${i}"]`] = [p];
  });
  return lists;
}

test("after a refetch that reorders the projects the same project stays open, or none when it is gone", () => {
  const first = projectLists(["alpha", "beta"]);
  const { doc, current } = storedDocument(
    { main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }), lists: first },
    { hash: "#project=1" },
  );
  let views = projectViews(["alpha", "beta"]);
  const handle = interact(doc, { views: () => views() });
  assert.equal(first[".project-panel"]?.[1]?.hidden, false); // beta is open
  const swapped = projectLists(["beta", "alpha"]);
  current.lists = swapped;
  views = projectViews(["beta", "alpha"]);
  handle.refresh();
  assert.equal(swapped[".project-panel"]?.[0]?.hidden, false); // still beta
  assert.equal(swapped[".project-panel"]?.[1]?.hidden, true);
  const gone = projectLists(["alpha"]);
  current.lists = gone;
  views = projectViews(["alpha"]);
  handle.refresh();
  assert.equal(gone[".project-panel"]?.[0]?.hidden, true); // beta left the board: the list is shown
});

/** A block that is in the page: a block put after it joins the list. */
function growing(list: El[], attrs: Record<string, string>, made: Record<string, El>): El {
  const el = new El(attrs);
  Object.assign(el, {
    insertAdjacentHTML: (where: string, html: string) => {
      const block = made[html];
      assert.ok(block, `unknown markup ${html}`);
      assert.equal(where, "afterend");
      list.splice(list.indexOf(el) + 1, 0, block);
    },
  });
  list.push(el);
  return el;
}

test("a day's details and table are made when the day is first opened, once, and the page's own are left alone", () => {
  const made = {
    details: new El({ "data-view": "2026-10-08", "data-title": "Thu 8 Oct" }),
    table: new El({ "data-view": "2026-10-08", "data-tab": "projects", "data-rows": "0" }),
  };
  const details: El[] = [];
  const tables: El[] = [];
  const week = growing(details, { "data-view": "week", "data-title": "last 7 days" }, made);
  growing(tables, { "data-view": "week", "data-tab": "projects", "data-rows": "0" }, made);
  const asked: string[] = [];
  const part = (name: string) => () => {
    asked.push(name);
    return name;
  };
  // a click on a bar of the chart, which is a link
  const openDay = (): void => {
    const bar = new El({ "data-day": "2026-10-08" });
    const closest = (selector: string) => (selector === "svg a[data-day]" ? bar : null);
    handlers.get("click")?.({ target: Object.assign(bar, { closest }), preventDefault() {} });
  };
  let read = 0;
  const views = (): PageViews => {
    read++;
    return {
      ...NO_VIEWS,
      details: new Map([["2026-10-08", part("details")]]),
      tables: new Map([["2026-10-08|projects", part("table")]]),
    };
  };
  const { doc, handlers } = storedDocument(
    {
      main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
      lists: { ".det[data-view]": details, ".tbl[data-view]": tables },
    },
    { hash: "#p=week" },
  );
  interact(doc, { views });
  assert.equal(read, 0, "the first screen needs no rows");
  openDay();
  assert.deepEqual(asked, ["details", "table"]);
  assert.deepEqual([week.hidden, made.details.hidden, made.table.hidden], [true, false, false]);
  click(handlers, new El({ "data-act": "period" }));
  openDay();
  assert.deepEqual(asked, ["details", "table"]);
  assert.equal(details.length, 2);
});

function dayLists(): Record<string, El[]> {
  return {
    ".det[data-view]": [
      new El({ "data-view": "week", "data-title": "last 7 days, today included" }),
      new El({ "data-view": "2026-10-08", "data-title": "Thu 8 Oct" }),
      new El({ "data-view": "2026-10-09", "data-title": "today" }),
    ],
  };
}

/** A click on a button: `closest("button")` answers with itself. */
function click(handlers: Map<string, (event: unknown) => void>, button: El): void {
  (button as unknown as { closest: (s: string) => unknown }).closest = (s) =>
    s === "button" ? button : null;
  handlers.get("click")?.({ target: button, preventDefault() {} });
}

test("with the hash on, the view reads and writes location.hash", () => {
  const { doc, handlers, writes } = storedDocument(
    { main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }), lists: dayLists() },
    { hash: "" },
  );
  interact(doc);
  click(handlers, new El({ "data-act": "prev" }));
  assert.equal(writes.length, 1);
  assert.match(writes[0] ?? "", /#day=2026-10-08$/);
});

test("with hash: false the view stays in memory: the hash is neither read nor written", () => {
  const lists = { ...dayLists(), ...projectLists(["alpha"]) };
  const { doc, handlers, writes, listeners } = storedDocument(
    { main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }), lists },
    { hash: "#project=0&day=2026-10-08" },
  );
  const handle = interact(doc, { hash: false });
  assert.equal(lists[".project-panel"]?.[0]?.hidden, true); // the hash asked for it, and was ignored
  assert.equal(lists[".det[data-view]"]?.[1]?.hidden, true);
  click(handlers, new El({ "data-act": "prev" }));
  assert.equal(writes.length, 0);
  assert.equal(lists[".det[data-view]"]?.[1]?.hidden, false); // the click still changed the view
  handle.refresh();
  assert.equal(lists[".det[data-view]"]?.[1]?.hidden, false); // and a refresh keeps it
  assert.ok(listeners() > 0);
});

/** The five cards and their details, as the page writes them. */
function cardLists() {
  const card = (id: string, key: string, range: string, since: string): El =>
    new El({
      "data-set-win": id,
      "data-key": key,
      "data-range": range,
      "data-since": since,
      "data-name": id,
    });
  const cards = {
    today: card("today", "2026-10-09", "30", "2026-10-09"),
    week: card("week", "week", "30", "2026-10-03"),
    last90: card("last90", "last90", "90", "2026-07-12"),
  };
  const view = (key: string): El => new El({ "data-view": key, "data-title": key });
  const details = {
    week: view("week"),
    last90: view("last90"),
    yesterday: view("2026-10-08"),
    today: view("2026-10-09"),
  };
  const back = new El({ "data-act": "period" });
  const lists: Record<string, El[]> = {
    "[data-set-win]": Object.values(cards),
    ".det[data-view]": Object.values(details),
    '[data-act="period"]': [back],
  };
  return { cards, details, back, lists };
}

const shown = (parts: Record<string, El>): string[] =>
  Object.entries(parts)
    .filter(([, el]) => !el.hidden)
    .map(([name]) => name);

test("the page opens on the week; a card drives the details, and today is the last day's own", () => {
  const { cards, details, back, lists } = cardLists();
  const { doc, handlers, writes } = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists,
  });
  interact(doc);
  assert.deepEqual(shown(details), ["week"]);
  assert.equal(cards.week.getAttribute("aria-pressed"), "true");
  assert.equal(back.hidden, true);
  click(handlers, cards.last90);
  assert.deepEqual(shown(details), ["last90"]);
  assert.match(writes.at(-1) ?? "", /#win=last90$/);
  click(handlers, cards.today);
  assert.deepEqual(shown(details), ["today"]);
});

test("a click on a bar shows its day, and the way back returns to the chosen period", () => {
  const { cards, details, back, lists } = cardLists();
  const { doc, handlers } = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists,
  });
  interact(doc);
  click(handlers, cards.last90);
  const bar = new El({ "data-day": "2026-10-08" });
  (bar as unknown as { closest: (s: string) => unknown }).closest = (s) =>
    s === "svg a[data-day]" ? bar : null;
  let followed = true; // the bar is a link: followed, the browser would jump and write the address itself
  handlers.get("click")?.({
    target: bar,
    preventDefault() {
      followed = false;
    },
  });
  assert.equal(followed, false);
  assert.deepEqual(shown(details), ["yesterday"]);
  assert.equal(cards.last90.getAttribute("aria-pressed"), "false");
  assert.equal(back.hidden, false);
  click(handlers, back);
  assert.deepEqual(shown(details), ["last90"]);
  assert.equal(cards.last90.getAttribute("aria-pressed"), "true");
});

test("an address of the older page with its 7 days opens the week", () => {
  const { details, lists } = cardLists();
  const { doc } = storedDocument(
    { main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }), lists },
    { hash: "#win=last7" },
  );
  interact(doc);
  assert.deepEqual(shown(details), ["week"]);
});

test("the arrow keys step a day when no control has the focus", () => {
  const { details, lists } = cardLists();
  const { doc, handlers } = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists,
  });
  interact(doc);
  handlers.get("keydown")?.({ key: "ArrowLeft", target: new El(), preventDefault() {} });
  assert.deepEqual(shown(details), ["yesterday"]);
  handlers.get("keydown")?.({ key: "ArrowRight", target: new El(), preventDefault() {} });
  assert.deepEqual(shown(details), ["today"]);
});

/** A tick box that answers `matches` for its own attribute, and the change event of a click on it. */
function change(handlers: Map<string, (event: unknown) => void>, box: El, attr: string): void {
  (box as unknown as { matches: (s: string) => boolean }).matches = (s) => s === `input[${attr}]`;
  handlers.get("change")?.({ target: box });
}

test("the figures of the tooltip are all on, and an untick is kept for the next visit", () => {
  const ids = ["prompts", "requests", "sessions", "input", "output", "cache-read", "cache-write"];
  const boxes = ids.map((id) => new El({ "data-tipcol": id }));
  const lists = { "input[data-tipcol]": boxes };
  const main = new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" });
  const first = storedDocument({ main, lists });
  interact(first.doc);
  assert.ok(boxes.every((b) => b.checked));
  assert.equal([...rootOf(first.doc).classes].filter((c) => c.startsWith("hide-t-")).length, 0);
  const sessions = boxes[2] as El;
  sessions.checked = false;
  change(first.handlers, sessions, "data-tipcol");
  assert.equal(rootOf(first.doc).classes.has("hide-t-sessions"), true);
  const kept = first.store.get("meter-dashboard-chart") ?? "";
  assert.deepEqual(
    JSON.parse(kept),
    ids.filter((id) => id !== "sessions"),
  );
  // the next visit, and a page of an older version that kept its own two figures there
  const second = storedDocument({ main, lists }, { stored: [["meter-dashboard-chart", kept]] });
  interact(second.doc);
  assert.equal(rootOf(second.doc).classes.has("hide-t-sessions"), true);
  assert.equal(rootOf(second.doc).classes.has("hide-t-input"), false);
});

test("the columns of the tables: an off one is shown by its tick, an on one hidden, and both are kept apart", () => {
  const ids = ["share", "prompts", "requests", "input", "output", "cache-read", "cache-write"];
  const boxes = ids.map((id) => new El({ "data-col": id }));
  const lists = { "input[data-col]": boxes };
  const main = new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" });
  const page = storedDocument({ main, lists });
  interact(page.doc);
  // the older page's own key still means "these optional columns are shown"
  assert.deepEqual(
    boxes.map((b) => b.checked),
    [true, true, true, true, false, false, false],
  );
  (boxes[0] as El).checked = false;
  (boxes[5] as El).checked = true;
  change(page.handlers, boxes[5] as El, "data-col");
  const root = rootOf(page.doc);
  assert.equal(root.classes.has("hide-c-share"), true);
  assert.equal(root.classes.has("show-c-cache-read"), true);
  assert.equal(page.store.get("meter-dashboard-columns"), '["input","cache-read"]');
  assert.equal(page.store.get("meter-dashboard-columns-off"), '["share"]');
});

test("the clock writes spans over the instants of the page and moves the sentence on, once a minute", () => {
  const ago = new El({ "data-ago": "2026-10-09T11:56:00.000Z" });
  ago.textContent = "Updated 9 Oct, 11:56 · UTC · testhost";
  const soon = new El({ "data-in": "2026-10-11T18:30:00.000Z" });
  soon.textContent = "Sun 11 Oct, 18:30";
  const verdict = new El({ "data-before": "2026-10-09T12:30:00.000Z" });
  const old = new El({
    "data-after": "2026-10-09T12:30:00.000Z",
    "data-before": "2026-10-11T18:30:00.000Z",
  });
  const lists = {
    "[data-ago]": [ago],
    "[data-in]": [soon],
    "[data-after], [data-before]": [verdict, old],
  };
  const page = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists,
  });
  const timers: [() => void, number][] = [];
  Object.assign(page.doc.defaultView as object, {
    setInterval: (f: () => void, ms: number) => timers.push([f, ms]),
  });
  let now = Date.parse("2026-10-09T12:00:00.000Z");
  interact(page.doc, { now: () => now });
  assert.equal(ago.textContent, "Updated 4 min ago");
  assert.equal(ago.getAttribute("data-tip"), "Updated 9 Oct, 11:56 · UTC · testhost");
  assert.equal(soon.textContent, "in 2 days 6 h");
  assert.deepEqual([verdict.hidden, old.hidden], [false, true]);
  assert.deepEqual(
    timers.map((t) => t[1]),
    [60_000],
  );
  now = Date.parse("2026-10-09T12:30:00.000Z");
  timers[0]?.[0]();
  assert.equal(ago.textContent, "Updated 34 min ago");
  assert.deepEqual([verdict.hidden, old.hidden], [true, false]);
  // a part of a drawing has no `hidden` of its own: the attribute is what the style reads
  assert.deepEqual([verdict.hasAttribute("hidden"), old.hasAttribute("hidden")], [true, false]);
});

test("the day of a reading is said as today while it is that day in the page's zone, and by its date after", () => {
  const day = new El({ "data-on": "2026-10-09" });
  day.textContent = "9 Oct,";
  const main = new El({ "data-first": "2026-10-08", "data-today": "2026-10-09", "data-tz": "Europe/Warsaw" });
  const page = storedDocument({ main, lists: { "[data-on]": [day] } });
  let now = Date.parse("2026-10-09T21:59:00.000Z");
  const handle = interact(page.doc, { now: () => now });
  assert.equal(day.textContent, "today");
  now = Date.parse("2026-10-09T22:00:00.000Z");
  handle.refresh();
  assert.equal(day.textContent, "9 Oct,");
});

test("the chart's tooltip ends with the chart, and goes under the buttons when the window has no room above", () => {
  // the bar at 400, the chart to 680, its buttons to 740
  assert.equal(chartTipTop(400, 200, 680, 740), 408);
  assert.equal(chartTipTop(400, 310, 680, 740), 370);
  // scrolled so that only the chart's lower part is in the window
  assert.equal(chartTipTop(-80, 310, 200, 260), 268);
});

test("a span is never rounded up", () => {
  assert.equal(spanText(59_999), "0 min");
  assert.equal(spanText(3_600_000), "1 h");
  assert.equal(spanText(3_600_000 + 12 * 60_000 + 59_000), "1 h 12 min");
  assert.equal(spanText(24 * 3_600_000), "1 day");
  assert.equal(spanText(54 * 3_600_000 + 59 * 60_000), "2 days 6 h");
});

/** A table of named rows with the row below it. */
function tableDocument(names: string[], today: string[] = []) {
  const rows = names.map((name) => {
    const row = new El();
    const cell = new El();
    cell.textContent = name;
    row.querySelector = (() => cell) as never;
    return row;
  });
  const block = new El({ "data-view": "week", "data-tab": "projects", "data-rows": String(names.length) });
  block.querySelectorAll = () => rows;
  // the table of today: "data-key" of its card is the day
  const todayRows = today.map((name) => {
    const row = new El();
    const cell = new El();
    cell.textContent = name;
    row.querySelector = (() => cell) as never;
    return row;
  });
  const todayBlock = new El({
    "data-view": "2026-10-09",
    "data-tab": "projects",
    "data-rows": String(today.length),
  });
  todayBlock.querySelectorAll = () => todayRows;
  const { cards } = cardLists();
  const more = new El();
  const button = new El();
  button.classes.add("more");
  more.querySelector = (() => button) as never;
  const table = new El();
  const none = new El();
  const byId: Record<string, El> = { tables: table, "more-row": more, "find-none": none };
  const page = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: { ".tbl[data-view]": [block, todayBlock], "[data-set-win]": [cards.week, cards.today] },
  });
  (page.doc as unknown as { getElementById: (id: string) => El | null }).getElementById = (id) =>
    byId[id] ?? null;
  const type = (value: string): void =>
    page.handlers.get("input")?.({ target: Object.assign(new El(), { id: "find", value }) });
  return { ...page, rows, todayRows, cards, table, more, button, none, type };
}

test("a table of a thousand projects shows eight rows, then all, and a search finds any of them", () => {
  const page = tableDocument(Array.from({ length: 1000 }, (_, i) => `project-${i}`));
  interact(page.doc);
  assert.equal(page.table.classes.has("all"), false); // the style keeps the rows past the eighth out of sight
  assert.equal(page.more.hidden, false);
  assert.equal(page.button.textContent, "Show all 1000");
  click(page.handlers, page.button);
  assert.equal(page.table.classes.has("all"), true);
  assert.equal(page.button.textContent, "Show the top 8");
  click(page.handlers, page.button);
  page.type("  Project-99");
  assert.equal(page.table.classes.has("all"), true); // a match past the eighth row is shown too
  assert.equal(page.rows.filter((r) => !r.hidden).length, 11);
  assert.equal(page.button.hidden, true);
  page.type("nothing like it");
  assert.equal(page.none.hidden, false);
  page.type("");
  assert.equal(page.none.hidden, true);
  assert.equal(page.table.classes.has("all"), false);
  assert.ok(page.rows.every((r) => !r.hidden));
});

test("a search does not filter a period whose table is too short to have the field, and holds again where it has it", () => {
  const page = tableDocument(
    Array.from({ length: 12 }, (_, i) => `project-${i}`),
    ["alpha", "beta", "gamma", "delta", "epsilon"],
  );
  interact(page.doc);
  page.type("project-3");
  assert.equal(page.rows.filter((r) => !r.hidden).length, 1);
  click(page.handlers, page.cards.today);
  assert.equal(page.more.hidden, true); // the field is out of sight
  assert.equal(page.todayRows.filter((r) => !r.hidden).length, 5);
  assert.equal(page.none.hidden, true);
  assert.equal(page.table.classes.has("all"), false);
  click(page.handlers, page.cards.week);
  assert.equal(page.more.hidden, false);
  assert.equal(page.rows.filter((r) => !r.hidden).length, 1);
});

test("a day in the address with the cards and the chart hidden has a way back beside the table", () => {
  const { details, back, lists } = cardLists();
  const section = (): El => new El();
  const panels = { periods: section(), chart: section(), tables: section(), details: section() };
  const far = { tables: new El({ "data-far": "tables" }), details: new El({ "data-far": "details" }) };
  for (const el of Object.values(far)) el.setAttribute("data-act", "period");
  const page = storedDocument(
    {
      main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
      lists: {
        ...lists,
        '[data-act="period"]': [back, far.tables, far.details],
        "[data-far]": [far.tables, far.details],
        "input[data-panel-toggle]": Object.keys(panels).map((id) => new El({ "data-panel-toggle": id })),
        ...Object.fromEntries(
          Object.entries(panels).map(([id, el]) => [`section[data-panel="${id}"]`, [el]]),
        ),
      },
    },
    {
      hash: "#day=2026-10-08",
      stored: [
        ["meter.panel.periods", "off"],
        ["meter.panel.chart", "off"],
      ],
    },
  );
  const handle = interact(page.doc);
  assert.deepEqual(shown(details), ["yesterday"]);
  assert.deepEqual([panels.periods.hidden, panels.chart.hidden], [true, true]);
  assert.deepEqual([far.tables.hidden, far.details.hidden], [false, true]);
  // with the table hidden as well the details have it; with the chart on show its own button is enough
  page.store.set("meter.panel.tables", "off");
  handle.refresh();
  assert.deepEqual([panels.tables.hidden, far.details.hidden], [true, false]);
  page.store.delete("meter.panel.tables");
  page.store.delete("meter.panel.chart");
  handle.refresh();
  assert.deepEqual([far.tables.hidden, far.details.hidden], [true, true]);
  page.store.set("meter.panel.chart", "off");
  handle.refresh();
  click(page.handlers, far.tables);
  assert.deepEqual(shown(details), ["week"]);
  assert.deepEqual([far.tables.hidden, far.details.hidden], [true, true]);
});

test("after the way back the focus is on a control on show: the card, or with the cards hidden one near the button", () => {
  /** Goes back from a day with the button in the table's header; the name of what has the focus then. */
  const focusAfter = (hidden: ("cards" | "tables")[]): string | undefined => {
    const { cards, lists } = cardLists();
    let focused: string | undefined;
    const section = (name: string, hides: boolean): El => {
      const el = new El({ name });
      el.hidden = hides;
      return el;
    };
    const periods = section("periods", hidden.includes("cards"));
    const tables = section("tables", hidden.includes("tables"));
    const place = (el: El, name: string, home: El | null, folded = false): El =>
      Object.assign(el, {
        home,
        focus: () => {
          focused = name;
        },
        closest: (selector: string) => {
          if (selector === "button") return el;
          if (selector === "section") return home;
          if (selector === "details:not([open])") return folded ? el : null;
          return selector === "[hidden]" && (el.hidden || home?.hidden) ? el : null;
        },
      });
    Object.assign(tables, { contains: (el: El & { home?: El | null }) => el.home === tables });
    for (const [name, el] of Object.entries(cards)) place(el, name, periods);
    const far = place(new El({ "data-act": "period" }), "far", tables);
    const off = place(new El(), "off", tables);
    off.disabled = true;
    const buttons = [
      place(new El(), "menu", null),
      far,
      off,
      place(new El(), "folded", tables, true),
      place(new El(), "tab", tables),
    ];
    const page = storedDocument(
      {
        main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
        lists: { ...lists, '[data-act="period"]': [far], "button, summary": buttons },
      },
      { hash: "#day=2026-10-08" },
    );
    interact(page.doc);
    Object.assign(page.doc, { activeElement: far });
    page.handlers.get("click")?.({ target: far, preventDefault() {} });
    assert.equal(far.hidden, true);
    return focused;
  };
  assert.equal(focusAfter([]), "week");
  assert.equal(focusAfter(["cards"]), "tab");
  assert.equal(focusAfter(["cards", "tables"]), "menu");
});

test("Earlier stops at the first day of the history and Later at the last", () => {
  const { lists } = cardLists();
  const prev = new El({ "data-act": "prev" });
  const next = new El({ "data-act": "next" });
  const page = storedDocument(
    {
      main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
      lists: { ...lists, '[data-act="prev"]': [prev], '[data-act="next"]': [next] },
    },
    { hash: "#day=2026-10-08" },
  );
  interact(page.doc);
  assert.deepEqual([prev.disabled, next.disabled], [true, false]);
  click(page.handlers, next);
  assert.deepEqual([prev.disabled, next.disabled], [false, true]);
});

test("between bars of months there is no step by a day: the buttons are hidden and the arrow keys do nothing", () => {
  const { cards, details, back, lists } = cardLists();
  const year = new El({ "data-set-win": "last12m", "data-key": "last90", "data-range": "12m" });
  const prev = new El({ "data-act": "prev" });
  const next = new El({ "data-act": "next" });
  const page = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: {
      ...lists,
      "[data-set-win]": [...Object.values(cards), year],
      '[data-act="prev"], [data-act="next"]': [prev, next],
    },
  });
  interact(page.doc);
  assert.deepEqual([prev.hidden, next.hidden], [false, false]);
  click(page.handlers, year);
  assert.deepEqual([prev.hidden, next.hidden], [true, true]);
  page.handlers.get("keydown")?.({ key: "ArrowLeft", target: new El(), preventDefault() {} });
  assert.deepEqual(shown(details), ["last90"]);
  click(page.handlers, cards.week);
  assert.deepEqual([prev.hidden, next.hidden], [false, false]);
  assert.equal(back.hidden, true);
});

test("a day in the address of the 12 months keeps its way back", () => {
  const { cards, details, back, lists } = cardLists();
  const year = new El({ "data-set-win": "last12m", "data-key": "last90", "data-range": "12m" });
  const page = storedDocument(
    {
      main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
      lists: { ...lists, "[data-set-win]": [...Object.values(cards), year] },
    },
    { hash: "#day=2026-10-08&win=last12m" },
  );
  interact(page.doc);
  assert.deepEqual(shown(details), ["yesterday"]);
  assert.equal(back.hidden, false);
  click(page.handlers, back);
  assert.deepEqual(shown(details), ["last90"]);
});

test("the line of the picked day leads to the table, to the details without it, and moves nothing by itself", () => {
  const { lists } = cardLists();
  const tables = new El();
  const inside = new El();
  const line = new El();
  const place = new El();
  const name = new El();
  tables.getBoundingClientRect = () => ({ left: 0, right: 0, top: -500, bottom: 0, width: 0, height: 0 });
  inside.getBoundingClientRect = () => ({ left: 0, right: 0, top: -300, bottom: 0, width: 0, height: 0 });
  const page = storedDocument(
    {
      main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
      lists: {
        ...lists,
        "#day-picked": [line],
        "[data-picked-in]": [place],
        '[data-title-of="picked"]': [name],
        'section[data-panel="tables"]': [tables],
        'section[data-panel="details"]': [inside],
        "input[data-panel-toggle]": [
          new El({ "data-panel-toggle": "tables" }),
          new El({ "data-panel-toggle": "details" }),
        ],
      },
    },
    { hash: "#day=2026-10-09" },
  );
  const view = page.doc.defaultView as unknown as { scrollY: number; scrollTo(to: { top: number }): void };
  view.scrollY = 1000;
  const scrolled: number[] = [];
  view.scrollTo = (to) => scrolled.push(to.top);
  let focused = "";
  tables.focus = () => {
    focused = "tables";
  };
  inside.focus = () => {
    focused = "details";
  };
  const handle = interact(page.doc);
  assert.deepEqual([line.hidden, place.textContent], [false, "table"]);
  assert.equal(name.textContent, "2026-10-09");
  assert.deepEqual([scrolled, focused], [[], ""]);
  let followed = true;
  const press = (): void => {
    const link = new El();
    (link as unknown as { closest: (s: string) => unknown }).closest = (s) =>
      s === 'a[data-act="to-view"]' ? link : null;
    page.handlers.get("click")?.({
      target: link,
      preventDefault() {
        followed = false;
      },
    });
  };
  press();
  assert.equal(followed, false); // the browser's own jump would write #tables over the day in the address
  assert.deepEqual([scrolled, focused], [[484], "tables"]);
  page.store.set("meter.panel.tables", "off");
  handle.refresh();
  assert.equal(place.textContent, "details");
  press();
  assert.deepEqual([scrolled, focused], [[484, 684], "details"]);
  page.store.set("meter.panel.details", "off");
  handle.refresh();
  assert.equal(line.hidden, true);
});

test("the marked bars start on the first day of the period, that day included", () => {
  const { cards } = cardLists(); // the week began on 3 October
  const bar = (day: string): El => new El({ "data-tipday": day, "data-date": day });
  const bars = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-09"].map(bar);
  const page = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: {
      "[data-set-win]": Object.values(cards),
      ".chart[data-metric]:not([hidden]) svg [data-tipday]": bars,
      ".chart[data-metric]:not([hidden]) svg [data-date]": bars,
    },
  });
  interact(page.doc);
  const marked = (): string[] =>
    bars.filter((b) => b.classes.has("on")).map((b) => b.getAttribute("data-tipday") ?? "");
  assert.deepEqual(marked(), ["2026-10-03", "2026-10-04", "2026-10-09"]);
  click(page.handlers, cards.today);
  assert.deepEqual(marked(), ["2026-10-09"]);
});

test("a table of eight rows or fewer has no row below it", () => {
  const page = tableDocument(["a", "b", "c", "d", "e", "f", "g", "h"]);
  interact(page.doc);
  assert.equal(page.more.hidden, true);
});

test("Settings is a view behind its button: the page steps aside, the address keeps it, Escape leaves it", () => {
  const main = new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" });
  const button = new El({ "data-act": "settings" });
  const page = storedDocument({ main, lists: { '[data-act="settings"]': [button] } });
  (page.doc as unknown as { getElementById: (id: string) => El | null }).getElementById = (id) =>
    id === "settings" ? new El() : null;
  interact(page.doc);
  assert.equal(main.classes.has("viewing-settings"), false);
  click(page.handlers, button);
  assert.equal(main.classes.has("viewing"), true);
  assert.equal(main.classes.has("viewing-settings"), true);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(button.textContent, "Back");
  assert.match(page.writes.at(-1) ?? "", /#settings=1$/);
  page.handlers.get("keydown")?.({ key: "Escape", target: new El() });
  assert.equal(main.classes.has("viewing"), false);
  assert.equal(button.textContent, "Settings");
});

test("the hint under the chart follows its bars: days can be selected, months only pointed at", () => {
  const { lists } = cardLists();
  const year = new El({ "data-set-win": "last12m", "data-key": "last12m", "data-range": "12m" });
  const day = new El();
  const month = new El();
  const page = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: {
      ...lists,
      "[data-set-win]": [...(lists["[data-set-win]"] ?? []), year],
      "#day-none": [day],
      "#month-none": [month],
    },
  });
  interact(page.doc);
  assert.deepEqual([day.hidden, month.hidden], [false, true]);
  click(page.handlers, year);
  assert.deepEqual([day.hidden, month.hidden], [true, false]);
});

test("the way back names the card in the middle of a sentence: today, this limit week, all history", () => {
  const { lists } = cardLists();
  const all = new El({ "data-set-win": "last12m", "data-key": "last12m", "data-name": "All history" });
  const name = new El();
  const page = storedDocument({
    main: new El({ "data-first": "2026-10-08", "data-today": "2026-10-09" }),
    lists: { ...lists, "[data-set-win]": [...(lists["[data-set-win]"] ?? []), all], ".back-name": [name] },
  });
  interact(page.doc);
  click(page.handlers, all);
  assert.equal(name.textContent, "all history");
});

/** A history of 70 days, 1 August to 9 October, with a card of 30 days and one of 12 months: three pages of the chart. */
function longHistory(hash = "") {
  const cards = [
    new El({ "data-set-win": "week", "data-key": "week", "data-range": "30", "data-name": "This week" }),
    new El({ "data-set-win": "last12m", "data-key": "week", "data-range": "12m" }),
  ];
  const chart = (range: string): El => new El({ "data-metric": "cost", "data-range": range });
  const charts = { newest: chart("30"), back1: chart("30:1"), back2: chart("30:2") };
  const prev = new El({ "data-act": "page-prev" });
  const next = new El({ "data-act": "page-next" });
  const day = new El({ "data-act": "prev" });
  const back = new El({ "data-act": "period" });
  const title = new El();
  const page = storedDocument(
    {
      main: new El({ "data-first": "2026-08-01", "data-today": "2026-10-09" }),
      lists: {
        "[data-set-win]": cards,
        ".chart[data-metric]": Object.values(charts),
        '[data-act="page-prev"]': [prev],
        '[data-act="page-next"]': [next],
        '[data-act="page-prev"], [data-act="page-next"]': [prev, next],
        '[data-act="prev"]': [day],
        '[data-act="period"]': [back],
        '[data-title-of="chart"]': [title],
      },
    },
    { hash },
  );
  interact(page.doc);
  const onShow = (): string[] =>
    Object.values(charts)
      .filter((c) => !c.hidden)
      .map((c) => c.getAttribute("data-range") ?? "");
  return { ...page, cards, prev, next, day, back, title, onShow };
}

test("the chart's pager goes back to the first day of the history and returns", () => {
  const { handlers, writes, prev, next, back, title, onShow } = longHistory();
  assert.deepEqual([onShow(), prev.disabled, next.disabled, back.hidden], [["30"], false, true, true]);
  click(handlers, prev);
  assert.deepEqual([onShow(), title.textContent], [["30:1"], "11 Aug – 9 Sep"]);
  assert.match(writes.at(-1) ?? "", /#pg=1$/);
  click(handlers, prev);
  assert.deepEqual([onShow(), prev.disabled, next.disabled, back.hidden], [["30:2"], true, false, false]);
  click(handlers, back);
  assert.deepEqual([onShow(), title.textContent], [["30"], "last 30 days"]);
});

test("a day older than the newest page brings its own page of the chart", () => {
  const { onShow, title } = longHistory("#day=2026-09-09");
  assert.deepEqual([onShow(), title.textContent], [["30:1"], "11 Aug – 9 Sep"]);
});

test("a step past the oldest bar of a page turns the chart", () => {
  const { handlers, day, onShow } = longHistory("#day=2026-09-10");
  assert.deepEqual(onShow(), ["30"]);
  click(handlers, day);
  assert.deepEqual(onShow(), ["30:1"]);
});

test("on an older page with no day picked, a step picks the last day of that page", () => {
  const { handlers, writes, day } = longHistory("#pg=1");
  click(handlers, day);
  assert.match(writes.at(-1) ?? "", /#day=2026-09-09$/);
});

test("the bars of months have no pager", () => {
  const { handlers, cards, prev, next } = longHistory("#pg=2");
  click(handlers, cards[1] as El);
  assert.deepEqual([prev.hidden, next.hidden], [true, true]);
});

test("a picked day keeps its page when a new day moves the pages of a re-render", () => {
  const charts = [
    new El({ "data-metric": "cost", "data-range": "30" }),
    new El({ "data-metric": "cost", "data-range": "30:1" }),
  ];
  const prev = new El({ "data-act": "prev" });
  const page = storedDocument({
    main: new El({ "data-first": "2026-08-01", "data-today": "2026-10-09" }),
    lists: { ".chart[data-metric]": charts, '[data-act="prev"]': [prev] },
  });
  const handle = interact(page.doc, { hash: false });
  // the oldest day of the newest page: 30 steps back from 9 October
  for (let i = 0; i < 29; i++) click(page.handlers, prev);
  assert.deepEqual(
    charts.map((c) => c.hidden),
    [false, true],
  );
  page.current.main = new El({ "data-first": "2026-08-01", "data-today": "2026-10-10" });
  handle.refresh();
  assert.deepEqual(
    charts.map((c) => c.hidden),
    [true, false],
  );
});
