import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { type Env, type Result, run, seedProject, tempEnv } from "./rollup-helpers.js";

const NOW = "2026-10-09T12:00:00Z";

/** One request of a transcript-slug root (its folder gone) that ran in `cwd`: 1 000 000 input tokens of claude-opus-5-5 cost $4.00. */
function seedSlug(env: Env, root: string, cwd: string, tsUtc: string, input: number): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc,
      tool: "claude_code",
      sessionId: `slug-${root}-${tsUtc}`,
      model: "claude-opus-5-5",
      messageId: `msg_${root}_${tsUtc}`,
      requestKey: `req_${root}_${tsUtc}`,
      input,
      output: 0,
      projectRoot: root,
      cwd,
    },
  ]);
  store.close();
}

function projects(env: Env, ...argv: string[]): Promise<Result> {
  return run(["projects", ...argv, "--db", env.db, "--config", env.config], env, NOW);
}

const configText = (env: Env): string => readFileSync(env.config, "utf8");

// --roots (W1, W8)

test("projects-groups: --roots prints the exact row of an absolute root", async () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const result = await projects(env, "--roots");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "root         name   kind  group  cost30  folders",
      "/work/alpha  alpha  path  -      $4.00   alpha",
      "",
    ].join("\n"),
  );
});

test("projects-groups: --roots names a slug root under its group, with its folder as query --by folder names it", async () => {
  const env = tempEnv({ groups: { G: ["/work/s"] } });
  seedSlug(env, "-work-s-gone", "/work/s/gone/src", "2026-10-05T10:00:00.000Z", 250_000);
  seedSlug(env, "-work-s-gone", "/work/s/gone/src", "2026-10-05T11:00:00.000Z", 250_000);
  seedSlug(env, "-work-s-gone", "/work/s/gone/lib", "2026-10-05T12:00:00.000Z", 250_000);
  seedSlug(env, "-work-s-gone", "/work/s/gone/docs", "2026-10-05T13:00:00.000Z", 0);
  seedSlug(env, "-work-s-gone", "/work/s/gone/bin", "2026-10-05T14:00:00.000Z", 0);
  const result = await projects(env, "--roots");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "root          name  kind  group  cost30  folders",
      "-work-s-gone  G     slug  G      $3.00   gone",
      "",
    ].join("\n"),
  );
});

test("projects-groups: --roots shows a worktree's folder as query --by folder does, never the cwd's last segment", async () => {
  const env = tempEnv();
  seedSlug(env, "/x/Map/app-fix", "/x/Map/app-fix/src", "2026-10-05T10:00:00.000Z", 250_000);
  const roots = await projects(env, "--roots");
  assert.equal(roots.code, 0, roots.err);
  assert.equal(
    roots.out,
    [
      "root            name     kind  group  cost30  folders",
      "/x/Map/app-fix  app-fix  path  -      $1.00   app-fix",
      "",
    ].join("\n"),
  );
  const query = await run(
    ["query", "--period", "last30", "--by", "folder", "--db", env.db, "--config", env.config],
    env,
    NOW,
  );
  assert.equal(query.code, 0, query.err);
  assert.match(query.out, /^app-fix +app-fix +\$1\.00 +1$/m);
});

test("projects-groups: --roots ranks folders by requests, ties alphabetical, and shows the top 3", async () => {
  const env = tempEnv();
  seedSlug(env, "/x/Map/app", "/x/Map/app/src", "2026-10-05T10:00:00.000Z", 0);
  seedSlug(env, "/x/Map/app", "/x/Map/app-b/src", "2026-10-05T11:00:00.000Z", 0);
  seedSlug(env, "/x/Map/app", "/x/Map/app-b", "2026-10-05T12:00:00.000Z", 0);
  seedSlug(env, "/x/Map/app", "/x/Map/app-d", "2026-10-05T13:00:00.000Z", 0);
  seedSlug(env, "/x/Map/app", "/x/Map/app-c", "2026-10-05T14:00:00.000Z", 0);
  const result = await projects(env, "--roots");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^\/x\/Map\/app +app +path +- +\$0\.00 +app-b, app, app-c$/m);
});

test("projects-groups: --roots shows n/a for a root whose usage is all unpriced, after the priced ones", async () => {
  const env = tempEnv();
  seedProject(env, "gamma", {
    tsUtc: "2026-10-07T10:00:00.000Z",
    input: 1_000_000,
    model: "claude-unknown-9",
  });
  seedProject(env, "beta", { tsUtc: "2026-10-06T10:00:00.000Z", input: 250_000 });
  const result = await projects(env, "--roots");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "root         name   kind  group  cost30  folders",
      "/work/beta   beta   path  -      $1.00   beta",
      "/work/gamma  gamma  path  -      n/a     gamma",
      "",
    ].join("\n"),
  );
});

test("projects-groups: --roots with no store prints the header only", async () => {
  const env = tempEnv();
  const result = await projects(env, "--roots");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "root  name  kind  group  cost30  folders\n");
});

test("projects-groups: --roots --json is refused with exit 2", async () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const result = await projects(env, "--roots", "--json");
  assert.equal(result.code, 2);
  assert.match(result.err, /--roots/);
  assert.equal(result.out, "");
});

test("projects-groups: --roots with a positional is refused with exit 2", async () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const result = await projects(env, "--roots", "x");
  assert.equal(result.code, 2);
  assert.match(result.err, /"x"/);
  assert.equal(result.out, "");
});

test("projects-groups: a --roots run changes neither status --dry-run, projects --json nor the config", async () => {
  const env = tempEnv({
    groups: { G: ["/work/s"] },
    publish: [{ name: "pub", kind: "file", dir: "~/out", projects: ["alpha"] }],
  });
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedSlug(env, "-work-s-gone", "/work/s/gone/src", "2026-10-05T10:00:00.000Z", 250_000);
  const status = (): Promise<Result> =>
    run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, NOW);
  const configBefore = configText(env);
  const statusBefore = await status();
  const jsonBefore = await projects(env, "--json");
  const roots = await projects(env, "--roots");
  assert.equal(roots.code, 0, roots.err);
  const statusAfter = await status();
  const jsonAfter = await projects(env, "--json");
  assert.equal(statusAfter.out, statusBefore.out);
  assert.equal(jsonAfter.out, jsonBefore.out);
  assert.equal(configText(env), configBefore);
  assert.equal(existsSync(`${env.config}.bak`), false);
});

// --group (W2-W4, W6, W7)

/** Roots /work/a/app (app), /work/a/app-fix (app-fix) and /work/beta (beta), and three file targets: a list, all, none. */
function grouping(lists: unknown[] = [["beta", "app", "app-fix"], "all", []]): Env {
  const env = tempEnv({
    publish: lists.map((projects, i) => ({ name: `t${i + 1}`, kind: "file", dir: `~/o${i + 1}`, projects })),
  });
  seedProject(env, "a/app", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "a/app-fix", { tsUtc: "2026-10-05T11:00:00.000Z", input: 1_000_000 });
  seedProject(env, "beta", { tsUtc: "2026-10-06T10:00:00.000Z", input: 250_000 });
  return env;
}

test("projects-groups: --group --dry-run leaves the file byte-identical and echoes the prefix as stored", async () => {
  const env = grouping();
  const before = configText(env);
  const result = await projects(env, "--group", "G", "~/x*", "--dry-run");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, `groups.G = ["${env.dir}/x*"] (dry run, config not written)\n`);
  assert.equal(configText(env), before);
  assert.equal(existsSync(`${env.config}.bak`), false);
});

test("projects-groups: --group rewrites a target listing every member to the group name; all and [] stay", async () => {
  const env = grouping();
  const result = await projects(env, "--group", "G", "/work/a/app*");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      'groups.G = ["/work/a/app*"]',
      "  /work/a/app  app -> G",
      "  /work/a/app-fix  app-fix -> G",
      "t1: projects beta, G",
      "",
    ].join("\n"),
  );
  const written = JSON.parse(configText(env)) as { groups: unknown; publish: { projects: unknown }[] };
  assert.deepEqual(written.groups, { G: ["/work/a/app*"] });
  assert.deepEqual(
    written.publish.map((target) => target.projects),
    [["beta", "G"], "all", []],
  );
});

test("projects-groups: --group adds new prefixes after the stored ones and keeps a prefix given twice once", async () => {
  const env = tempEnv({ groups: { G: ["/work/a/app"] } });
  seedProject(env, "a/app", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const result = await projects(env, "--group", "G", "/work/a/app", "~/b");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out.split("\n")[0], `groups.G = ["/work/a/app","${env.dir}/b"]`);
  assert.deepEqual((JSON.parse(configText(env)) as { groups: unknown }).groups, {
    G: ["/work/a/app", `${env.dir}/b`],
  });
});

test("projects-groups: --group refuses a name a root outside the group already carries", async () => {
  const env = grouping();
  seedProject(env, "G", { tsUtc: "2026-10-06T11:00:00.000Z", input: 1_000 });
  const before = configText(env);
  const result = await projects(env, "--group", "G", "/work/a/app*");
  assert.equal(result.code, 2);
  assert.match(result.err, /\/work\/G/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --group refuses a member name a root outside the group also carries", async () => {
  const env = grouping();
  seedProject(env, "b/app", { tsUtc: "2026-10-06T11:00:00.000Z", input: 1_000 });
  const before = configText(env);
  const result = await projects(env, "--group", "G", "/work/a/app");
  assert.equal(result.code, 2);
  assert.match(result.err, /\/work\/a\/app\b/);
  assert.match(result.err, /\/work\/b\/app\b/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --group refuses a target that lists some members, naming the ones it lacks", async () => {
  const env = grouping([["beta", "app"], "all", []]);
  const before = configText(env);
  const result = await projects(env, "--group", "G", "/work/a/app*");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t1"/);
  assert.match(result.err, /"app-fix"/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --group refuses a target that already lists the group name", async () => {
  const env = grouping([["G", "app", "app-fix"], "all", []]);
  const before = configText(env);
  const result = await projects(env, "--group", "G", "/work/a/app*");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t1"/);
  assert.match(result.err, /"G"/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --group --dry-run refuses as the real run does", async () => {
  const env = grouping([["beta", "app"], "all", []]);
  const before = configText(env);
  const result = await projects(env, "--group", "G", "/work/a/app*", "--dry-run");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t1"/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --group other is refused by the config's own check, naming groups.other", async () => {
  const env = grouping();
  const before = configText(env);
  const result = await projects(env, "--group", "other", "/x");
  assert.equal(result.code, 2);
  assert.match(result.err, /groups\.other/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --group with no prefix is refused with exit 2", async () => {
  const env = grouping();
  const before = configText(env);
  const result = await projects(env, "--group", "G");
  assert.equal(result.code, 2);
  assert.match(result.err, /prefix/);
  assert.equal(configText(env), before);
});

test("projects-groups: --group and --ungroup together are refused with exit 2", async () => {
  const env = grouping();
  const before = configText(env);
  const result = await projects(env, "--group", "G", "/x", "--ungroup", "G");
  assert.equal(result.code, 2);
  assert.match(result.err, /one at a time/);
  assert.equal(configText(env), before);
});

test("projects-groups: --group with a held instance lock exits 1 and writes nothing", async () => {
  const env = grouping();
  const before = configText(env);
  const result = await withLock(INSTANCE_LOCK, () => projects(env, "--group", "G", "/work/a/app*"), {
    dir: env.dir,
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /another meter run is in progress/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: config set groups is refused with the command that changes it", async () => {
  const env = grouping();
  const before = configText(env);
  const result = await run(["config", "set", "groups", "x", "--config", env.config], env, NOW);
  assert.equal(result.code, 2);
  assert.match(
    result.err,
    /groups is changed by: meter projects --group <name> <prefix\.\.\.> \| --ungroup <name>/,
  );
  assert.equal(configText(env), before);
});

test("projects-groups: config set groups.<name> is refused with the command that changes it", async () => {
  const env = grouping();
  const result = await run(["config", "set", "groups.G", "/x", "--config", env.config], env, NOW);
  assert.equal(result.code, 2);
  assert.match(result.err, /groups\.G is changed by: meter projects --group/);
});

// --ungroup (W5-W7)

/** Group G over /work/a/app*, roots app, app-fix, beta, and three file targets: a list, all, none. */
function grouped(lists: unknown[] = [["beta", "G"], "all", []]): Env {
  const env = tempEnv({
    groups: { G: ["/work/a/app*"] },
    publish: lists.map((projects, i) => ({ name: `t${i + 1}`, kind: "file", dir: `~/o${i + 1}`, projects })),
  });
  seedProject(env, "a/app", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "a/app-fix", { tsUtc: "2026-10-05T11:00:00.000Z", input: 1_000_000 });
  seedProject(env, "beta", { tsUtc: "2026-10-06T10:00:00.000Z", input: 250_000 });
  return env;
}

test("projects-groups: --ungroup with the listing target named gives the member names back at the group's place", async () => {
  const env = grouped();
  const result = await projects(env, "--ungroup", "G", "t1");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "groups.G removed",
      "  /work/a/app  G -> app",
      "  /work/a/app-fix  G -> app-fix",
      "t1: projects beta, app, app-fix",
      "",
    ].join("\n"),
  );
  const written = JSON.parse(configText(env)) as { groups?: unknown; publish: { projects: unknown }[] };
  assert.equal("groups" in written, false);
  assert.deepEqual(
    written.publish.map((target) => target.projects),
    [["beta", "app", "app-fix"], "all", []],
  );
});

test("projects-groups: --ungroup of a group the config does not have is refused", async () => {
  const env = grouped();
  const before = configText(env);
  const result = await projects(env, "--ungroup", "H");
  assert.equal(result.code, 2);
  assert.match(result.err, /no group "H"/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --ungroup refuses a target that lists the group but is not named, and says how to name it", async () => {
  const env = grouped();
  const before = configText(env);
  const result = await projects(env, "--ungroup", "G");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t1"/);
  assert.match(result.err, /beta, app, app-fix/);
  assert.match(result.err, /meter projects --ungroup G t1/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --ungroup --dry-run with the listing target not named shows its future list and writes nothing", async () => {
  const env = grouped();
  const before = configText(env);
  const result = await projects(env, "--ungroup", "G", "--dry-run");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "groups.G removed (dry run, config not written)",
      "  /work/a/app  G -> app",
      "  /work/a/app-fix  G -> app-fix",
      "t1: projects beta, app, app-fix",
      "",
    ].join("\n"),
  );
  assert.equal(configText(env), before);
  assert.equal(existsSync(`${env.config}.bak`), false);
});

test("projects-groups: --ungroup refuses to give a target a name a root outside the group carries too", async () => {
  const env = tempEnv({
    groups: { G: ["/work/a/app"] },
    publish: [{ name: "t1", kind: "file", dir: "~/o1", projects: ["G"] }],
  });
  seedProject(env, "a/app", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "b/app", { tsUtc: "2026-10-05T11:00:00.000Z", input: 1_000 });
  const before = configText(env);
  const result = await projects(env, "--ungroup", "G", "t1");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t1"/);
  assert.match(result.err, /"app"/);
  assert.match(result.err, /\/work\/b\/app/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --ungroup refuses a named target that does not list the group", async () => {
  const env = grouped();
  const before = configText(env);
  const result = await projects(env, "--ungroup", "G", "t1", "t3");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t3" does not list "G"/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --ungroup refuses a named target the config does not have", async () => {
  const env = grouped();
  const before = configText(env);
  const result = await projects(env, "--ungroup", "G", "t1", "nope");
  assert.equal(result.code, 2);
  assert.match(result.err, /no target "nope"/);
  assert.equal(configText(env), before);
});

test("projects-groups: --ungroup refuses a target that lists a member's name but not the group", async () => {
  const env = grouped([["beta", "G"], ["app"], []]);
  const before = configText(env);
  const result = await projects(env, "--ungroup", "G", "t1");
  assert.equal(result.code, 2);
  assert.match(result.err, /target "t2"/);
  assert.match(result.err, /"app"/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects-groups: --ungroup keeps the group name in a list when a member's own folder is named so", async () => {
  const env = tempEnv({
    groups: { Meter: ["/work/Meter*"] },
    publish: [{ name: "t", kind: "file", dir: "~/o1", projects: ["Meter"] }],
  });
  seedProject(env, "Meter", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "Meter-fix", { tsUtc: "2026-10-05T11:00:00.000Z", input: 1_000_000 });
  const result = await projects(env, "--ungroup", "Meter", "t");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "groups.Meter removed",
      "  /work/Meter  Meter -> Meter",
      "  /work/Meter-fix  Meter -> Meter-fix",
      "t: projects Meter, Meter-fix",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    (JSON.parse(configText(env)) as { publish: { projects: unknown }[] }).publish[0]?.projects,
    ["Meter", "Meter-fix"],
  );
});

test("projects-groups: --ungroup keeps the group name in a list when a root outside the group carries it", async () => {
  const env = tempEnv({
    groups: { G: ["/work"] },
    publish: [{ name: "t", kind: "file", dir: "~/o1", projects: ["G"] }],
  });
  seedProject(env, "app", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedSlug(env, "/else/G", "/else/G", "2026-10-05T11:00:00.000Z", 1_000);
  const result = await projects(env, "--ungroup", "G", "t");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out.split("\n").at(-2), "t: projects G, app");
  assert.deepEqual(
    (JSON.parse(configText(env)) as { publish: { projects: unknown }[] }).publish[0]?.projects,
    ["G", "app"],
  );
});
