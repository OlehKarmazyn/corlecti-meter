import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Command, main } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";

export const FIXTURES = resolve("tests/fixtures/claude-code");

export interface Result {
  code: number;
  out: string;
  err: string;
}

export interface Env {
  dir: string;
  db: string;
  config: string;
}

/** A temp dir with a config file (zone, host label, extra keys) and a db path inside it. */
export function tempEnv(config: Record<string, unknown> = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-read-cli-"));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ timezone: "UTC", hostLabel: "testhost", ...config }));
  return { dir, db: join(dir, "m.db"), config: file };
}

export async function run(
  argv: string[],
  env: Env,
  now = "2026-10-09T12:00:00Z",
  registry?: Command[],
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
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: now },
    },
    registry,
  );
  return { code, out, err };
}

/** Ingest the synthetic fixtures into the env's db (at the given fake time). */
export async function ingestFixtures(env: Env, now = "2026-10-09T11:00:00Z"): Promise<void> {
  const result = await run(["ingest", "--root", FIXTURES, "--db", env.db, "--config", env.config], env, now);
  if (result.code !== 0) throw new Error(`ingest failed: ${result.err}`);
}

/** Stamp the store with an older price table, one that has another price for a model. */
export function staleStorePrices(env: Env): void {
  const db = new DatabaseSync(env.db);
  db.prepare("UPDATE meta SET value = '1999-01-01' WHERE key = 'pricing_version'").run();
  db.prepare("UPDATE pricing SET output = output + 1 WHERE model = 'claude-sonnet-5-5'").run();
  db.close();
}

/**
 * One request of project `/work/<name>` (so its display name is `name`) at `tsUtc`, priced by the table: 1 000 000 input
 * tokens of claude-opus-5-5 cost $4.00. The store is created and stamped with the embedded price version when it is new.
 */
export function seedProject(
  env: Env,
  name: string,
  options: { tsUtc: string; input: number; model?: string },
): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: options.tsUtc,
      tool: "claude_code",
      sessionId: `seed-${name}-${options.tsUtc}`,
      model: options.model ?? "claude-opus-5-5",
      messageId: `msg_${name}_${options.tsUtc}`,
      requestKey: `req_${name}_${options.tsUtc}`,
      input: options.input,
      output: 0,
      projectRoot: `/work/${name}`,
      cwd: `/work/${name}`,
    },
  ]);
  store.close();
}
