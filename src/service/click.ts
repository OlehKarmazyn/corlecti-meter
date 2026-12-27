import type { ClickTarget } from "../store/notices.js";

// What a click on a notification may open. A target is checked when it is kept and again when it is opened: the history is a
// file, and what is in it goes to `/usr/bin/open` as arguments, never through a shell.

export const OPEN = "/usr/bin/open";

/** The two addresses a terminal gives of one of its own sessions: iTerm2's and Warp's. */
const TERMINAL_URLS = [/^iterm2:reveal\?sessionid=[\w:-]+$/, /^warp[a-z]*:\/\/session\/[0-9a-fA-F]+$/];

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

/** The target with what may be used of it: a full path as the folder, an address of a terminal. Null without an app's id. */
export function checkedTarget({ bundleId, folder, url }: ClickTarget): ClickTarget | null {
  if (!BUNDLE_ID.test(bundleId)) return null;
  return {
    bundleId,
    ...(folder?.startsWith("/") === true ? { folder } : {}),
    ...(url !== undefined && TERMINAL_URLS.some((form) => form.test(url)) ? { url } : {}),
  };
}

/** The arguments of `open` for a checked target: the terminal's address, else the folder in the app, else the app. */
export function openArgs({ bundleId, folder, url }: ClickTarget): string[] {
  if (url !== undefined) return [url];
  return folder === undefined ? ["-b", bundleId] : ["-b", bundleId, folder];
}
