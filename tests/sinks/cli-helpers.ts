import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Command, commands, main } from "../../src/cli/index.js";
import { mapInitCommand } from "../../src/cli/map.js";
import { publishCommand, type SinkDeps } from "../../src/cli/publish.js";
import { repriceCommand } from "../../src/cli/reprice.js";
import { syncCommand } from "../../src/cli/sync.js";
import { PRICING_TABLE } from "../../src/pricing/table.js";
import { type Env, type Result, tempEnv } from "../cli/rollup-helpers.js";
import type { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";

export const MAP_URL = "https://map.example.test/api/mcp";

/** The default commands with the four sink commands replaced by ones that talk to `fake` (no network, no Keychain). */
export function registryFor(fake: FakeMap, readKey: SinkDeps["readKey"] = async () => fake.key): Command[] {
  // the table path always runs after a verified board: the fake answers the dataset tools unless a test installed its own
  fake.datasetHandler ??= new TableServer().handler;
  const deps: SinkDeps = { fetch: fake.fetch, readKey };
  const sink = new Set(["publish", "sync", "map init", "reprice"]);
  return [
    ...commands.filter((c) => !sink.has(c.name.join(" "))),
    publishCommand(deps),
    // long after boot, whatever machine runs the test: just after boot the job starts no full sync
    syncCommand({ ...deps, uptimeSeconds: () => 86400 }),
    mapInitCommand(deps),
    repriceCommand(deps),
  ];
}

export async function runWith(
  registry: Command[],
  argv: string[],
  env: Env,
  options: { now?: string; extraEnv?: Record<string, string> } = {},
): Promise<Result> {
  let out = "";
  let err = "";
  const code = await main(
    argv,
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: {
        HOME: env.dir,
        METER_LOCK_DIR: env.dir,
        METER_NOW: options.now ?? "2026-10-09T12:00:00Z",
        ...options.extraEnv,
      },
    },
    registry,
  );
  return { code, out, err };
}

/** A temp env whose config points at `boardId` on the fake server and keeps status.json inside the temp dir. */
export function mapEnv(boardId: string | null, extra: Record<string, unknown> = {}): Env {
  const env = tempEnv({ publish: { boardId, url: MAP_URL }, statusPath: "~/status.json", ...extra });
  mkdirSync(join(env.dir, "x"), { recursive: true });
  return env;
}

export const common = (env: Env): string[] => ["--db", env.db, "--config", env.config];

/**
 * A price table so long that the `Pricing & basis` block is over the 64 KB block body: a scripted oversized block (the guard
 * stays, Fail-Closed). Returns the function that puts the embedded table back.
 */
function oversizePriceTable(): () => void {
  const models = PRICING_TABLE.models as Record<string, (typeof PRICING_TABLE.models)[string]>;
  const added = Array.from({ length: 400 }, (_, i) => `scripted-model-${"x".repeat(60)}-${i}`);
  for (const name of added) models[name] = Object.values(PRICING_TABLE.models)[0] as never;
  return () => {
    for (const name of added) delete models[name];
  };
}

/** Runs `body` with the price table oversized and puts it back, whatever happens. */
export async function withOversizedPriceTable(body: () => Promise<void>): Promise<void> {
  const restore = oversizePriceTable();
  try {
    await body();
  } finally {
    restore();
  }
}
