import assert from "node:assert/strict";
import { test } from "node:test";
import { interact } from "../../src/sinks/dashboard/web/interact.js";

// The week chart's view state. The selected week lives in the hash as `wk=<weekEnd>` (in memory with
// `{hash: false}`), the compare choice in localStorage; a row of "Plan limits by week" selects its week. The hand-made
// document of `tests/sinks/interact.test.ts`: only the calls `interact` makes.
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
  closest(_selector: string): unknown {
    return null;
  }
  querySelector() {
    return null;
  }
  focus() {}
  getBoundingClientRect() {
    return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }
}

function weekDocument(
  lists: Record<string, El[]>,
  options: { hash?: string; storage?: "throws" | Map<string, string>; countLocation?: boolean } = {},
) {
  const handlers = new Map<string, (event: unknown) => void>();
  const writes: string[] = [];
  const root = new El();
  const main = new El({ "data-today": "2026-12-09" });
  let locationReads = 0;
  const location = { hash: options.hash ?? "", pathname: "/", search: "" };
  const store = options.storage;
  const view = {
    get location() {
      locationReads++;
      return location;
    },
    history: {
      // like a browser, a new address moves location.hash with it
      replaceState: (_s: unknown, _t: string, url: string) => {
        writes.push(url);
        location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
      },
      pushState: (_s: unknown, _t: string, url: string) => {
        writes.push(url);
        location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
      },
    },
    get localStorage() {
      if (store === undefined || store === "throws") throw new Error("storage denied");
      return {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      };
    },
    scrollX: 0,
    scrollY: 0,
    addEventListener: () => {},
  };
  const doc = {
    documentElement: root,
    body: new El(),
    activeElement: null,
    defaultView: view,
    querySelector: (s: string) => (s === "main" ? main : (lists[s]?.[0] ?? null)),
    querySelectorAll: (s: string) => lists[s] ?? [],
    getElementById: () => null,
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
  };
  return {
    doc: doc as unknown as Document,
    root,
    handlers,
    writes,
    locationReads: () => locationReads,
  };
}

function weekBlocks() {
  const older = new El({ "data-week": "2026-12-02" });
  const newest = new El({ "data-week": "2026-12-09" });
  return { older, newest, lists: { ".week[data-week]": [older, newest] } as Record<string, El[]> };
}

/** A click on `el`, which answers `closest` with itself for the selectors it stands for. */
function clickOn(
  handlers: Map<string, (event: unknown) => void>,
  el: El,
  matches: (selector: string) => boolean,
) {
  el.closest = (selector: string) => (matches(selector) ? el : null);
  handlers.get("click")?.({ target: el, preventDefault() {} });
}

test("week panel: interact: #wk= of a rendered week selects it", () => {
  const { older, newest, lists } = weekBlocks();
  const { doc } = weekDocument(lists, { hash: "#wk=2026-12-02" });
  interact(doc);
  assert.equal(older.hidden, false);
  assert.equal(newest.hidden, true);
});

test("week panel: interact: an unknown #wk= falls back to the newest week", () => {
  const { older, newest, lists } = weekBlocks();
  const { doc } = weekDocument(lists, { hash: "#wk=2026-01-07" });
  interact(doc);
  assert.equal(older.hidden, true);
  assert.equal(newest.hidden, false);
});

test("week panel: interact: the page opens with the running week, not with the one that ends last", () => {
  // the reset moved earlier: the week left behind ends later than the running one
  const { older, newest, lists } = weekBlocks();
  older.setAttribute("data-now", "");
  const { doc, writes, handlers } = weekDocument(lists);
  interact(doc);
  assert.deepEqual([older.hidden, newest.hidden], [false, true]);
  clickOn(handlers, new El({ "data-act": "week-next" }), (s) => s === "button");
  assert.deepEqual([older.hidden, newest.hidden], [true, false]);
  assert.equal(writes.at(-1), "/#wk=2026-12-09");
});

test("week panel: interact: storage that throws leaves compare on previous and throws nothing", () => {
  const box = new El({ "data-week-cmp": "" });
  const { doc, root } = weekDocument({ "input[data-week-cmp]": [box] }, { storage: "throws" });
  assert.doesNotThrow(() => interact(doc));
  assert.equal(root.classes.has("week-cmp-none"), false);
  assert.equal(box.checked, true);
});

test("week panel: interact: a stored none hides the compare week, and a tick shows it again and is kept", () => {
  const box = new El({ "data-week-cmp": "" });
  const store = new Map([["meter-dashboard-week-compare", '["none"]']]);
  const { doc, root, handlers } = weekDocument({ "input[data-week-cmp]": [box] }, { storage: store });
  interact(doc);
  assert.equal(root.classes.has("week-cmp-none"), true);
  assert.equal(box.checked, false);
  box.checked = true;
  const ticked = Object.assign(box, { matches: (s: string) => s === "input[data-week-cmp]" });
  handlers.get("change")?.({ target: ticked });
  assert.equal(root.classes.has("week-cmp-none"), false);
  assert.equal(store.get("meter-dashboard-week-compare"), '["previous"]');
});

test("week panel: interact: the pager steps to the older week and writes wk= to the hash", () => {
  const { older, newest, lists } = weekBlocks();
  const { doc, handlers, writes } = weekDocument(lists, { storage: new Map() });
  interact(doc);
  clickOn(handlers, new El({ "data-act": "week-prev" }), (s) => s === "button");
  assert.equal(older.hidden, false);
  assert.equal(newest.hidden, true);
  assert.match(writes[writes.length - 1] ?? "", /#wk=2026-12-02$/);
  clickOn(handlers, new El({ "data-act": "week-next" }), (s) => s === "button");
  assert.equal(newest.hidden, false);
  assert.match(writes[writes.length - 1] ?? "", /\/$/);
});

test("week panel: interact: with hash: false the week is chosen in memory and location is never touched", () => {
  const { older, newest, lists } = weekBlocks();
  const { doc, handlers, writes, locationReads } = weekDocument(lists, { hash: "#wk=2026-12-02" });
  interact(doc, { hash: false });
  assert.equal(newest.hidden, false); // the hash asked for the older week, and was not read
  clickOn(handlers, new El({ "data-act": "week-prev" }), (s) => s === "button");
  assert.equal(older.hidden, false);
  assert.equal(writes.length, 0);
  assert.equal(locationReads(), 0);
});

test("week panel: interact: a click anywhere in a row of Plan limits by week selects its week", () => {
  const { older, newest, lists } = weekBlocks();
  const { doc, handlers } = weekDocument(lists, { storage: new Map() });
  interact(doc);
  const row = new El({ "data-week": "2026-12-02" });
  const cell = new El();
  cell.closest = (selector: string) => (selector.includes("tr[data-week]") ? row : null);
  handlers.get("click")?.({ target: cell, preventDefault() {} });
  assert.equal(older.hidden, false);
  assert.equal(newest.hidden, true);
});

test("week panel: interact: the date button of a row selects its week", () => {
  const { older, newest, lists } = weekBlocks();
  const { doc, handlers } = weekDocument(lists, { storage: new Map() });
  interact(doc);
  clickOn(
    handlers,
    new El({ "data-set-week": "2026-12-02" }),
    (s) => s.includes("[data-set-week]") || s === "button",
  );
  assert.equal(older.hidden, false);
  assert.equal(newest.hidden, true);
});

test("week panel: interact: the pager finds the shown block without a selector built from its week_end", () => {
  const prev = new El({ "data-act": "week-prev" });
  const next = new El({ "data-act": "week-next" });
  let focused: El | null = null;
  prev.focus = () => {
    focused = prev;
  };
  const older = new El({ "data-week": '2026-12-02"x' });
  older.querySelector = ((s: string) =>
    s === '[data-act="week-prev"]' ? prev : s === '[data-act="week-next"]' ? next : null) as never;
  prev.disabled = true;
  next.focus = () => {
    focused = next;
  };
  const newest = new El({ "data-week": "2026-12-09" });
  const { doc, handlers } = weekDocument({ ".week[data-week]": [older, newest] }, { storage: new Map() });
  // a browser throws on a selector holding the cell's quote; this fake throws on any selector naming a week
  const plain = doc.querySelector.bind(doc);
  (doc as unknown as { querySelector: (s: string) => unknown }).querySelector = (s: string) => {
    if (s.includes("data-week=")) throw new SyntaxError(`not a valid selector: ${s}`);
    return plain(s);
  };
  interact(doc);
  assert.doesNotThrow(() => clickOn(handlers, new El({ "data-act": "week-prev" }), (s) => s === "button"));
  assert.equal(older.hidden, false);
  assert.equal(focused, next); // the older week's ‹ is disabled: the focus goes to its ›
});
