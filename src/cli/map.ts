import { homedir } from "node:os";
import { type Config, ConfigError, configPathOf, sameBoardId } from "../config/index.js";
import { applyFile, defaultConfig, isTargetName, mapTargets } from "../config/schema.js";
import { changeConfigFile } from "../config/write.js";
import { readKey, storeKeyCommand } from "../secrets/index.js";
import { createClient, SinkRefusal } from "../sinks/corlecti-map/client.js";
import { runMapInit } from "../sinks/corlecti-map/init.js";
import type { Command } from "./index.js";
import { withInstanceLock } from "./projects.js";
import { fail, type SinkDeps } from "./publish.js";

/** `--write` can land while the hourly sync holds the lock (about 35 s): wait up to a minute, as `meter config set` does. */
const LOCK_WAIT_MS = 60_000;

/**
 * How many Map targets the key rule counts for a run of `map init`: a target the config does not hold yet as a Map
 * target is one more, so `CORLECTI_MAP_KEY` cannot be the key of two; a `file` target holds no key and is not counted.
 */
export function initTargetCount(config: Pick<Config, "targets">, target: string | null): number {
  const maps = mapTargets(config);
  const configured = target === null || maps.some((t) => t.name === target);
  return maps.length + (configured ? 0 : 1);
}

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Where `--write` puts the board id in a config file: a holder that exists, or the change that makes one. */
type BoardPlace = { holder: { [key: string]: unknown } } | { append: unknown[] } | { create: true };

/**
 * The place of the run's target in the parsed config file, or the refusal: a list without `default` for a run with no
 * `--target`, and a new named target when `publish` is the object form. Reads only: `--write` checks it before anything is
 * made, and writes into it after.
 */
function boardPlace(file: { [key: string]: unknown }, target: string | null): BoardPlace {
  const name = target ?? "default";
  const publish = file.publish;
  if (Array.isArray(publish)) {
    const element = publish.find((item) => isObject(item) && item.name === name);
    if (isObject(element)) return { holder: element };
    if (target === null) {
      throw new ConfigError(
        "--write: publish in config.json is a list without a target default; name the target with --target",
      );
    }
    return { append: publish };
  }
  if (publish === undefined) return { create: true };
  if (isObject(publish) && name === "default") return { holder: publish };
  throw new ConfigError(
    `--write: config.json holds one target (the object form of publish), so ${name} is not added: publish becomes a list by hand (https://github.com/OlehKarmazyn/corlecti-meter/blob/main/docs/public-board.md, step 4); the line above is its element`,
  );
}

/** The refusal when the target already names a board other than `boardId`; true when it names this one. */
function namesBoard(place: BoardPlace, name: string, boardId: string): boolean {
  const current = "holder" in place ? place.holder.boardId : undefined;
  if (typeof current !== "string" || current === "") return false;
  if (sameBoardId(current, boardId)) return true;
  throw new ConfigError(
    `--write: the target ${name} already names the board ${current}; it is not moved: edit config.json to change it`,
  );
}

/**
 * Before `map init --write` makes or adopts anything: the refusals of the config's shape, and the board the target already
 * names (null when it names none). Reads the file, writes nothing.
 */
function boardIdBefore(configPath: string, target: string | null): string | null {
  let current: string | null = null;
  changeConfigFile(configPath, (file) => {
    const place = boardPlace(file, target);
    const id = "holder" in place ? place.holder.boardId : undefined;
    current = typeof id === "string" && id !== "" ? id : null;
    return false;
  });
  return current;
}

/**
 * `map init --write`: puts `boardId` into the target the run was for — the object form (made when the file has no
 * `publish`) or its element of the list (appended as the printed line when the list lacks it). A new named target is refused
 * when `publish` is the object form, and a target that names another board is refused (no silent move): both are checked
 * before the board is made too (`boardIdBefore`). Validated by the schema before anything is written. Returns the line to
 * print.
 */
function writeBoardId(
  run: { configPath: string; home: string; target: string | null; boardId: string; line: string },
  dryRun: boolean,
): string {
  const name = run.target ?? "default";
  let said = "";
  const edit = (file: { [key: string]: unknown }): boolean => {
    const place = boardPlace(file, run.target);
    if (namesBoard(place, name, run.boardId)) {
      said = `${name} already names this board in ${run.configPath}`;
      return false;
    }
    if ("holder" in place) place.holder.boardId = run.boardId;
    else if ("append" in place) place.append.push(JSON.parse(run.line));
    else file.publish = name === "default" ? { boardId: run.boardId } : [JSON.parse(run.line)];
    applyFile(
      defaultConfig(run.home, Intl.DateTimeFormat().resolvedOptions().timeZone),
      structuredClone(file),
      run.home,
    );
    said = `${dryRun ? "would write" : "wrote"} boardId to ${run.configPath}`;
    return !dryRun;
  };
  changeConfigFile(run.configPath, edit);
  return said;
}

const KEY_COMMAND_INTRO =
  "then mint a Corlecti Map API key seated on this board only, and store it in the login Keychain (the command asks for the key; paste it):";

/** Why each key of a target's printed line is there: the line is meant to be pasted as it is, for a board that may be public. */
function closedLineNote(target: string): string {
  const keys: [string, string][] = [
    [
      '"projects": []',
      `${target} publishes no project name (everything is folded into other) until you add one: meter projects ${target} add <project...>`,
    ],
    ['"byHour": false', "the days carry no hour-of-day counts, which show when you work"],
    [`"hostLabel": "${target}"`, "every row and the settings say this instead of your computer name"],
    ['"url"', "the server this board was made on"],
  ];
  const width = Math.max(...keys.map(([key]) => key.length));
  return [
    "the line is closed on purpose, so that it is safe to paste for a public board:",
    ...keys.map(([key, why]) => `  ${key.padEnd(width)}  ${why}`),
    'edit the line by hand to loosen any of them (for example "byHour": true, or "hostLabel" set to your computer name); the defaults of the config file itself are unchanged',
    "",
  ].join("\n");
}

// `meter map init`: makes the board `--board-name` under `--parent` (a top-level board without it), or adopts a board by
// that name, or the hand-made `--board-id`, and builds its skeleton. It prints the board id, the exact line for
// config.json and the command that seats a key in the Keychain; it writes no config. --dry-run reads the shelf and
// sends no write. `--target <name>` makes the board for that publish target: its key is read from the Keychain
// account of that name, and the printed line is the target's element of the `publish` list. The name need not be in the
// config yet (that is how a new target is made); it then uses the URL of the target `default`.
export function mapInitCommand(deps: SinkDeps = {}): Command {
  return {
    name: ["map", "init"],
    flags: {
      "board-name": "string",
      parent: "string",
      "board-id": "string",
      target: "string",
      write: "boolean",
    },
    zone: false,
    async run({ flags, config, io }) {
      const str = (name: string): string | null =>
        typeof flags[name] === "string" ? (flags[name] as string) : null;
      const boardName = str("board-name");
      const parent = str("parent");
      const boardId = str("board-id");
      const target = str("target");
      const dryRun = flags["dry-run"] === true;
      if (boardId === null && boardName === null) {
        io.err(
          "map init: give --board-id <id>, or --board-name <name> (and --parent <board id> to nest it)\n",
        );
        return 2;
      }
      try {
        if (target !== null && !isTargetName(target)) {
          throw new ConfigError(
            `--target: "${target}" is not a target name (lowercase letters, digits and "-")`,
          );
        }
        const account = target ?? "default";
        const fileTarget = config.targets.find((t) => t.name === account && t.kind === "file");
        if (fileTarget !== undefined) {
          io.err(`${fileTarget.name} is a file target: it writes to ${fileTarget.dir} and has no board\n`);
          return 2;
        }
        // --write: the config's refusals come before the key is read and before anything is made on the Map
        const configPath = configPathOf({ path: flags.config as string | undefined, env: io.env });
        const named = flags.write === true ? boardIdBefore(configPath, target) : null;
        if (named !== null && boardId !== null && !sameBoardId(named, boardId)) {
          namesBoard({ holder: { boardId: named } }, account, boardId);
        }
        const known =
          config.targets.find((t) => t.name === account) ?? config.targets.find((t) => t.name === "default");
        const url = (known ?? (config.targets[0] as (typeof config.targets)[number])).url;
        const targetCount = initTargetCount(config, target);
        const read = deps.readKey ?? ((env, name) => readKey({ env, account: name, targetCount }));
        const key = await read(io.env, account);
        if (key === null) {
          throw new SinkRefusal(
            `no Map key: set CORLECTI_MAP_KEY, or seat it in the Keychain with: ${storeKeyCommand(account)}`,
          );
        }
        const client = createClient({
          url,
          key,
          allowedBoards: [boardId ?? parent].filter((id): id is string => id !== null),
          allowEmptyBoards: true,
          fetch: deps.fetch,
        });
        // the board of any OTHER target (the one this run is for is the `default` without `--target`)
        const takenBy = (id: string): string | null =>
          config.targets.find((t) => t.name !== account && t.boardId !== null && sameBoardId(t.boardId, id))
            ?.name ?? null;
        if (named !== null && boardId === null) {
          // a board by name: the target already names one, so only adopting that same board may go on (a dry run reads it)
          const seen = await runMapInit({
            client,
            boardName,
            parent,
            boardId,
            dryRun: true,
            target,
            url,
            takenBy,
          });
          namesBoard({ holder: { boardId: named } }, account, seen.boardId ?? `a new board ${boardName}`);
        }
        const result = await runMapInit({ client, boardName, parent, boardId, dryRun, target, url, takenBy });
        if (result.boardId === null) {
          io.out(`would create board ${boardName}${parent === null ? "" : ` under ${parent}`}\n`);
        } else if (result.boardCreated) io.out(`${dryRun ? "would create" : "created"} board ${boardName}\n`);
        else if (result.adopted) io.out(`adopted existing board "${boardName}" (${result.boardId})\n`);
        for (const w of result.report.writes) {
          io.out(`${dryRun ? "would create" : "created"} ${w.title}\n`);
        }
        if (result.report.writes.length === 0) io.out("0 writes\n");
        for (const warning of result.report.warnings) io.err(`warning: ${warning}\n`);
        if (result.configLine !== null) {
          const where =
            target === null
              ? "add this to config.json"
              : "add this target to the publish list in config.json";
          io.out(`board id: ${result.boardId}\n${where}:\n${result.configLine}\n`);
          if (target !== null) io.out(closedLineNote(target));
          io.out(`${KEY_COMMAND_INTRO}\n${storeKeyCommand(account)}\n`);
        }
        if (flags.write === true) {
          if (result.configLine === null || result.boardId === null) {
            io.out(`would write boardId to ${configPath}\n`);
          } else {
            const write = {
              configPath,
              home: io.env.HOME || homedir(),
              target,
              boardId: result.boardId,
              line: result.configLine,
            };
            const said = await withInstanceLock(
              config.lockDir,
              () => writeBoardId(write, dryRun),
              LOCK_WAIT_MS,
            );
            io.out(`${said}\n`);
          }
        }
        return 0;
      } catch (error) {
        return fail(io, "map init", error);
      }
    },
  };
}

export const mapInit: Command = mapInitCommand();
