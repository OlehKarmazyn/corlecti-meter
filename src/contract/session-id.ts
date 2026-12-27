/**
 * Whether a session id may stand in a path or in a command to copy: letters, digits, `_` and `-`, and never a `-` first,
 * which a command would read as an option. The ids come from the logs, a second computer's among them.
 */
export function isPlainSessionId(id: string): boolean {
  return /^\w[\w-]*$/.test(id);
}
