import assert from "node:assert/strict";
import { test } from "node:test";
import { hiddenPanels, setPanelHidden } from "../../src/sinks/dashboard/web/prefs.js";

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

const throwing = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
};

test("a panel stored as off is hidden, a panel with no entry is not", () => {
  const storage = fakeStorage({ "meter.panel.chart": "off", "meter.panel.hosts": "on" });
  assert.deepEqual([...hiddenPanels(storage, ["chart", "hosts", "tables"])], ["chart"]);
});

test("setPanelHidden writes off, and removes the key when shown again", () => {
  const storage = fakeStorage();
  setPanelHidden(storage, "chart", true);
  assert.equal(storage.data.get("meter.panel.chart"), "off");
  setPanelHidden(storage, "chart", false);
  assert.equal(storage.data.has("meter.panel.chart"), false);
});

test("a storage whose every method throws gives an empty set and no throw", () => {
  assert.equal(hiddenPanels(throwing, ["chart", "hosts"]).size, 0);
  assert.doesNotThrow(() => setPanelHidden(throwing, "chart", true));
  assert.doesNotThrow(() => setPanelHidden(throwing, "chart", false));
});

test("a null storage (no localStorage at all) gives an empty set", () => {
  assert.equal(hiddenPanels(null, ["chart"]).size, 0);
  assert.doesNotThrow(() => setPanelHidden(null, "chart", true));
});
