import { homedir } from "node:os";
import { ConfigError } from "../config/index.js";
import { applyFile, defaultConfig, resolvePath } from "../config/schema.js";

// Adds a folder (a publish target of kind `file`) to a parsed config.json, beside whatever it publishes to already.

type Json = { [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Changes `file` in place; false when a target writes to `dir` already. A single target (the object form of `publish`) becomes
 * the first of a list under its own name, `default`, so its board and its key stay. An object that names no board has no place
 * in a list: that one is refused with the line to add by hand.
 */
export function addFolder(file: Json, dir: string, home: string = homedir()): boolean {
  const { publish } = file;
  const targets: unknown[] = Array.isArray(publish) ? publish : publish === undefined ? [] : [publish];
  const writesTo = (target: unknown): string | null =>
    isObject(target) && target.kind === "file" && typeof target.dir === "string"
      ? resolvePath(target.dir, home, "publish.dir")
      : null;
  if (targets.some((target) => writesTo(target) === dir)) return false;
  const names = targets.map((target) => (isObject(target) ? (target.name ?? "default") : null));
  let name = "folder";
  for (let n = 2; names.includes(name); n++) name = `folder-${n}`;
  const element = { name, kind: "file", dir };
  if (Array.isArray(publish)) publish.push(element);
  else if (publish === undefined || (isObject(publish) && Object.keys(publish).length === 0)) {
    file.publish = [element];
  } else if (isObject(publish) && (publish.kind === "file" || typeof publish.boardId === "string")) {
    file.publish = [{ name: "default", ...publish }, element];
  } else {
    throw new ConfigError(
      `publish in config.json names no board, so the folder is not added beside it. By hand, make publish a list with this element: ${JSON.stringify(element)}`,
    );
  }
  applyFile(
    defaultConfig(home, Intl.DateTimeFormat().resolvedOptions().timeZone),
    structuredClone(file),
    home,
  );
  return true;
}
