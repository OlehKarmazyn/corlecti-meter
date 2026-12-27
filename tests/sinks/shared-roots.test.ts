import assert from "node:assert/strict";
import { test } from "node:test";
import { FIXTURES, seedProject } from "../cli/rollup-helpers.js";
import { common, runWith } from "./cli-helpers.js";
import { boardText, type Scene, scene, tableRows } from "./targets-helpers.js";

// The allowlist is keyed by display name, so a NEW private root whose directory is
// also named `site` goes onto the public board with the listed `site`, summed with it. It is not changed (they are summed and
// the record says so); it is made LOUD: publish and sync say it on stderr, for the targets that list the name, with the
// name and the number of roots, never a path and never a name the target hides.

/** The public target lists `site`; a second root named `site` (a client's directory) appears after the first publish. */
async function afterNewClone(): Promise<Scene> {
  const s = await scene();
  const first = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(first.code, 0, first.err);
  seedProject(s.env, "clients-acme/site", {
    tsUtc: "2026-10-06T10:00:00.000Z",
    input: 3_000_000,
    model: "claude-acme-ft",
  });
  return s;
}

test("shared roots: publish says on stderr that a listed name covers two roots", async () => {
  const s = await afterNewClone();
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  assert.match(run.err, /^\[public\] warning: display name "site" is shared by 2 roots/m);
  assert.equal(run.err.split("\n").filter((line) => line.includes("shared by")).length, 1);
});

test("shared roots: a target that lists all projects says nothing, its board is the owner's", async () => {
  const s = await afterNewClone();
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.doesNotMatch(run.err, /\[default\] warning: display name/);
});

test("shared roots: the warning carries no path and no name the target hides", async () => {
  const s = await afterNewClone();
  // a hidden project gets a second root too: the public target must not name it
  seedProject(s.env, "clients-acme/secret-alpha", { tsUtc: "2026-10-06T11:00:00.000Z", input: 1_000 });
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.match(run.err, /display name "site" is shared by 2 roots/);
  const everything = `${run.out}\n${run.err}`;
  assert.ok(!everything.includes("/work"), "a path reached the output");
  assert.ok(!everything.includes("clients-acme"), "a directory name reached the output");
  for (const line of everything.split("\n").filter((l) => l.startsWith("[public]"))) {
    assert.ok(!line.includes("secret-alpha"), `a hidden name reached the public lines: ${line}`);
  }
});

test("shared roots: sync says it too", async () => {
  const s = await afterNewClone();
  const run = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  assert.match(run.err, /^\[public\] warning: display name "site" is shared by 2 roots/m);
});

test("shared roots: --json keeps stdout to the JSON objects and the warning goes to stderr", async () => {
  const s = await afterNewClone();
  const run = await runWith(s.registry, ["publish", "--json", ...common(s.env)], s.env);
  for (const line of run.out.split("\n").filter((l) => l !== "")) JSON.parse(line);
  assert.match(run.err, /^\[public\] warning: display name "site" is shared by 2 roots/m);
});

test("shared roots: one root per name is quiet", async () => {
  const s = await scene();
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  assert.doesNotMatch(run.err, /shared by/);
});

test("shared roots: what is published does not change, the two roots are summed under the listed name", async () => {
  const s = await afterNewClone();
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  const rows = tableRows(s.server, s.boardB, "Usage by day").filter(
    (row) => row.project === "site" && String(row.date).startsWith("2026-10"),
  );
  assert.equal(
    rows.reduce((sum, row) => sum + Number(row.input), 0),
    3_500_000,
  );
  assert.ok(rows.some((row) => row.model === "claude-acme-ft"));
  assert.ok(!boardText(s.fake, s.boardB).includes("clients-acme"));
});
