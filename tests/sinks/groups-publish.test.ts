import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { common, runWith } from "./cli-helpers.js";
import { scene, tableRows } from "./targets-helpers.js";

// One end-to-end path for `groups`: the scene's three seeded roots (/work/secret-alpha, /work/secret-beta, /work/site) go
// under one prefix, and every surface built from the config names the group, never a member.

test("groups: the Usage by day rows and status --dry-run carry the group name and no member name", async () => {
  const s = await scene();
  const config = JSON.parse(readFileSync(s.env.config, "utf8")) as Record<string, unknown>;
  writeFileSync(s.env.config, JSON.stringify({ ...config, groups: { work: ["/work*"] } }));

  const publish = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(publish.code, 0, publish.err);
  const projects = new Set(tableRows(s.server, s.boardA, "Usage by day").map((row) => row.project));
  assert.ok(projects.has("work"));
  for (const member of ["secret-alpha", "secret-beta", "site"]) assert.ok(!projects.has(member), member);

  const status = await runWith(s.registry, ["status", "--dry-run", ...common(s.env)], s.env);
  assert.equal(status.code, 0, status.err);
  assert.match(status.out, /"name": "work"/);
  for (const member of ["secret-alpha", "secret-beta", "site"]) {
    assert.doesNotMatch(status.out, new RegExp(`"name": "${member}"`));
  }
});
