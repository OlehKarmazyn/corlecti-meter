import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// docs/status-file.md promises a program of somebody else which fields of status.json stay. The list here is that promise: a
// name leaves it only with a new `schema`.

const DOC = readFileSync("docs/status-file.md", "utf8");
const SCHEMA = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));

const STABLE = [
  "schema",
  "generatedAt",
  "today",
  "last7",
  "last30",
  "today.cost_usd",
  "today.requests",
  "today.prompts",
  "today.sessions",
  "today.unpriced_tokens",
  "today.tokens.input",
  "today.tokens.output",
  "today.tokens.cache_read",
  "today.tokens.cache_write",
  "lastIngestAt",
  "timezone",
  "rhythm.readLateSeconds",
  "limits",
  "limits.fetchedAt",
  "limits.windows[].window",
  "limits.windows[].utilization",
  "limits.windows[].resetsAt",
  "limits.problem.reason",
  "limits.problem.since",
  "waiting",
  "waiting.afterMinutes",
  "waiting.sessions[].project",
  "waiting.sessions[].kind",
  "waiting.sessions[].inSubAgent",
  "waiting.sessions[].openedAt",
  "waiting.sessions[].since",
  "waiting.sessions[].certainty",
  "waiting.sessions[].until",
  "rateLimit.hits",
  "rateLimit.lastAt",
  "rateLimit.resetsAt",
  "warnings",
];

/** The fields in the first column of the tables under `## What stays`. */
function promised(): string[] {
  const section = DOC.split("\n## What stays\n")[1]?.split("\n## ")[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .flatMap((line) =>
      [...(line.split(" | ")[0] ?? "").matchAll(/`([^`]+)`/g)].map((hit) => hit[1] as string),
    );
}

type Node = { $ref?: string; properties?: Record<string, Node>; items?: Node };

function has(path: string): boolean {
  let node: Node | undefined = SCHEMA;
  for (const step of path.split(".")) {
    node = node?.properties?.[step.replace("[]", "")];
    if (step.endsWith("[]")) node = node?.items;
    if (node?.$ref !== undefined) node = SCHEMA.$defs[node.$ref.replace("#/$defs/", "")];
  }
  return node !== undefined;
}

test("status file: the page promises these fields and no other", () => {
  assert.deepEqual(promised().sort(), [...STABLE].sort());
});

test("status file: every promised field is in the schema of the file", () => {
  assert.deepEqual(
    STABLE.filter((path) => !has(path)),
    [],
  );
  assert.equal(has("limits.guess"), false);
});

test("status file: only the two fields that are always there are said to be, and the schema requires them", () => {
  assert.match(DOC, /Any field but `schema` and `generatedAt` can be absent/);
  assert.ok(SCHEMA.required.includes("schema") && SCHEMA.required.includes("generatedAt"));
});

/** Runs the example of the page over a file. */
function example(status: unknown): string {
  const command = DOC.match(/```sh\n([^`]*node -p[^`]*)```/)?.[1] ?? "";
  const script = command.match(/node -p '([^']+)'/)?.[1];
  assert.ok(script, "the page has the example");
  const file = join(mkdtempSync(join(tmpdir(), "meter-status-file-")), "status.json");
  writeFileSync(file, JSON.stringify(status));
  const { stdout, stderr } = spawnSync(process.execPath, ["-p", script, file], { encoding: "utf8" });
  assert.equal(stderr, "");
  return stdout.trim();
}

test("status file: the example prints the weekly limit, and says when the file, the figure or the window is old", () => {
  const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: ago(5),
    rhythm: { readLateSeconds: 3600 },
    limits: {
      fetchedAt: ago(10),
      windows: [{ window: "seven_day", utilization: 42, resetsAt: ago(-600) }],
      problem: null,
    },
  };
  assert.equal(example(status), "42%");
  assert.equal(example({ ...status, generatedAt: ago(61) }), "old");
  assert.equal(example({ ...status, generatedAt: ago(-11) }), "old");
  assert.equal(example({ ...status, rhythm: undefined, generatedAt: ago(59) }), "42%");
  assert.equal(example({ ...status, rhythm: undefined, generatedAt: ago(61) }), "old");
  assert.equal(example({ ...status, limits: undefined }), "not known");
  const over = { ...status.limits, windows: [{ window: "seven_day", utilization: 42, resetsAt: ago(1) }] };
  assert.equal(example({ ...status, limits: over }), "not known");
  assert.equal(example({ ...status, schema: "corlecti-meter/status@2" }), "not known");
});
