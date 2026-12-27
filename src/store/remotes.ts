import { getMeta, type Store } from "./index.js";
import type { Reader } from "./sources.js";

// Remote hosts (config `remotes`): the host id their rows carry, and the record of a pull that failed. SQL stays in src/store/.

const PREFIX = "remote:";
const FAILED_PREFIX = "remote_failed_since:";

/** The `host_id` of the rows pulled from the remote `label`; this computer's rows keep the store's own UUID. */
export function remoteHostId(label: string): string {
  return `${PREFIX}${label}`;
}

/** The remote label of a stored `host_id`; null for this computer's own rows. */
export function remoteLabelOf(hostId: string): string | null {
  return hostId.startsWith(PREFIX) ? hostId.slice(PREFIX.length) : null;
}

/**
 * The outcome of one pull. A failure keeps the time of the FIRST failure since the last success (the menu says "not reached
 * since"); a success clears it.
 */
export function recordRemotePull(store: Store, label: string, ok: boolean, at: string): void {
  const key = `${FAILED_PREFIX}${label}`;
  if (ok) {
    store.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    return;
  }
  if (getMeta(store, key) === null) {
    store.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(key, at);
  }
}

/** The remotes among `labels` whose last pull failed, in the order given, with the time of the first failure. */
export function readRemoteFailures(
  reader: Reader,
  labels: readonly string[],
): { label: string; since: string }[] {
  const statement = reader.db.prepare("SELECT value FROM meta WHERE key = ?");
  return labels.flatMap((label) => {
    const row = statement.get(`${FAILED_PREFIX}${label}`);
    return row === undefined ? [] : [{ label, since: String(row.value) }];
  });
}
