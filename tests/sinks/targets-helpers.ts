import { readFileSync, writeFileSync } from "node:fs";
import type { SinkDeps } from "../../src/cli/publish.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { type Env, ingestFixtures, seedProject, tempEnv } from "../cli/rollup-helpers.js";
import { common, MAP_URL, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";

// Resources for the tests of several targets (two boards, one store). Values a test asserts on are written in the test.

/** One fake key per target; `readKey` of the tests answers by the target's name (the Keychain account). */
export const KEYS = { default: "mmap_test_default", public: "mmap_test_public" } as const;

/** The key a test target's account holds; null for an account without one. */
export function keyFor(account: string): string | null {
  return (KEYS as Record<string, string>)[account] ?? null;
}

export interface PublicOptions {
  projects?: "all" | string[];
  byHour?: boolean;
  hostLabel?: string | null;
}

export interface Scene {
  fake: FakeMap;
  /** the data tables of both boards, as the fake serves them */
  server: TableServer;
  /** the full board of target `default` */
  boardA: string;
  /** the board of target `public` */
  boardB: string;
  env: Env;
  registry: ReturnType<typeof registryFor>;
  /** the Keychain accounts the run asked for, in order */
  asked: string[];
}

/** Target `public` as the landing page wants it unless a test says otherwise. */
export const HIDING: PublicOptions = { projects: ["site"], byHour: false, hostLabel: "neutral" };

/**
 * Two boards (each opened only by its own key) in one fake map, the fixtures ingested into one store (projects `app` and
 * `other`) plus `secret-alpha` ($4.00), `secret-beta` ($1.00) and `site` ($2.00), target `default` ("all", global host
 * label `testhost`) and target `public`, both boards initialised through `map init --target`.
 */
export async function scene(publicOptions: PublicOptions = HIDING): Promise<Scene> {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const boardA = fake.addBoard("AI Usage · full", null, KEYS.default);
  const boardB = fake.addBoard("AI Usage · public", null, KEYS.public);
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: [
      { name: "default", boardId: boardA, url: MAP_URL },
      { name: "public", boardId: boardB, url: MAP_URL, ...publicOptions },
    ],
  });
  await ingestFixtures(env);
  seedProject(env, "secret-alpha", { tsUtc: "2026-10-03T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "secret-beta", { tsUtc: "2026-10-04T10:00:00.000Z", input: 250_000 });
  seedProject(env, "site", { tsUtc: "2026-10-05T10:00:00.000Z", input: 500_000 });
  const asked: string[] = [];
  const readKey: SinkDeps["readKey"] = async (_env, account) => {
    asked.push(account);
    return keyFor(account);
  };
  const registry = registryFor(fake, readKey);
  for (const [target, board] of [
    ["default", boardA],
    ["public", boardB],
  ] as const) {
    const init = await runWith(
      registry,
      ["map", "init", "--target", target, "--board-id", board, ...common(env)],
      env,
    );
    if (init.code !== 0) throw new Error(`map init --target ${target} failed: ${init.err}`);
  }
  asked.length = 0;
  return { fake, server, boardA, boardB, env, registry, asked };
}

/** The rows of the table `title` on one board, as the fake stores them (column id -> cell). */
export function tableRows(server: TableServer, boardId: string, title: string): Record<string, unknown>[] {
  const table = [...server.tables.values()].find((t) => t.boardId === boardId && t.title === title);
  if (table === undefined) throw new Error(`no table "${title}" on ${boardId}`);
  return [...table.rows.values()];
}

/** Change one target of an array `publish` in the env's config file (raw JSON, nothing else touched). */
export function editTarget(
  env: Env,
  name: string,
  change: (target: { [key: string]: unknown }) => void,
): void {
  const config = JSON.parse(readFileSync(env.config, "utf8")) as { publish: { [key: string]: unknown }[] };
  const target = config.publish.find((t) => t.name === name);
  if (target === undefined) throw new Error(`no target ${name} in the test config`);
  change(target);
  writeFileSync(env.config, JSON.stringify(config));
}

/** Everything a board holds as text: titles, captions and bodies of every block. */
export function boardText(fake: FakeMap, boardId: string): string {
  return (fake.boards.get(boardId)?.blocks ?? [])
    .map((b) => `${b.title}\n${b.metaDescription}\n${b.content}`)
    .join("\n----\n");
}

/** Every request body that named the board. */
export function wireText(fake: FakeMap, boardId: string): string {
  return fake.wire
    .filter((call) => call.args.boardId === boardId)
    .map((call) => call.bodyText)
    .join("\n");
}

/** One request of a project on the pulled second computer `workstation` (config `remotes`), as an ingest of its copy stores it. */
export function seedRemote(env: Env, project: string, options: { tsUtc: string; input: number }): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(
    store,
    [
      {
        tsUtc: options.tsUtc,
        tool: "claude_code",
        sessionId: `remote-${project}-${options.tsUtc}`,
        model: "claude-opus-5-5",
        messageId: `msg_remote_${project}_${options.tsUtc}`,
        requestKey: `req_remote_${project}_${options.tsUtc}`,
        input: options.input,
        output: 0,
        projectRoot: `/work/${project}`,
        cwd: `/work/${project}`,
      },
    ],
    "remote:workstation",
  );
  store.close();
}
