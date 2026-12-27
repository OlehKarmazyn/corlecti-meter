// The viewer's panel choice: one `localStorage` key per panel, `meter.panel.<id>` = `"off"` while the panel is hidden.
// Pure over a `Storage`-like object; a storage that throws (a sandbox) or is absent means "all visible", never an error.

export interface PrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY = "meter.panel.";

/** The ids among `ids` stored as hidden. */
export function hiddenPanels(storage: PrefStorage | null, ids: readonly string[]): Set<string> {
  const hidden = new Set<string>();
  if (storage === null) return hidden;
  try {
    for (const id of ids) if (storage.getItem(`${KEY}${id}`) === "off") hidden.add(id);
  } catch {
    return new Set();
  }
  return hidden;
}

export function setPanelHidden(storage: PrefStorage | null, id: string, hidden: boolean): void {
  if (storage === null) return;
  try {
    if (hidden) storage.setItem(`${KEY}${id}`, "off");
    else storage.removeItem(`${KEY}${id}`);
  } catch {
    /* the page works without it */
  }
}
