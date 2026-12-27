import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ARTIFACT_CAPABILITIES } from "../../src/sinks/dashboard/artifact.js";

// The artifact kit: `docs/artifact/README.md` and `PROMPT.md` may name only the tools of the capability manifest, the
// column ids of `tables.schema.json` and the literal words below. A tool, a code or a column the code does not have fails here.

const README = readFileSync("docs/artifact/README.md", "utf8");
const PROMPT = readFileSync("docs/artifact/PROMPT.md", "utf8");
const SCHEMA = JSON.parse(readFileSync("docs/artifact/tables.schema.json", "utf8")) as {
  tables: { source: string; columns: { id: string }[] }[];
};
const TOOLS: string[] = JSON.parse(ARTIFACT_CAPABILITIES).mcp.servers[0].tools;
const COLUMNS = SCHEMA.tables.flatMap((t) => t.columns.map((c) => c.id));

/** The codes of `src/sinks/dashboard/web/live.ts` and the cell values the agent doc names. */
const LITERALS = [
  "needs_reauth",
  "server_not_connected",
  "selection_required",
  "server_not_found",
  "not_in_manifest",
  "blocked_by_policy",
  "not_granted",
  "capability_disabled",
  "capability_removed",
  "approval_required",
  "server_unavailable",
  "tool_error",
  "upstream_error",
  "unexpected_shape",
  "no_usage",
  "list_boards",
  "five_hour",
  "seven_day",
  "claude_code",
];

function unknownTokens(text: string): string[] {
  const allowed = new Set([...TOOLS, ...COLUMNS, ...LITERALS]);
  const found = text.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [];
  return [...new Set(found.filter((token) => !allowed.has(token)))];
}

test("artifact kit: README.md names only tools, columns and codes the code has", () => {
  assert.deepEqual(unknownTokens(README), []);
});

test("artifact kit: PROMPT.md names only tools, columns and codes the code has", () => {
  assert.deepEqual(unknownTokens(PROMPT), []);
});

test("artifact kit: a planted tool the manifest lacks is found (negative control)", () => {
  assert.deepEqual(unknownTokens("read it with describe_dataset and `query_dataset`"), ["describe_dataset"]);
  assert.deepEqual(unknownTokens("the code unknown_code is shown"), ["unknown_code"]);
});

test("artifact kit: README.md and PROMPT.md each name both tools of the manifest", () => {
  assert.deepEqual(TOOLS, ["list_datasets", "query_dataset"]);
  for (const tool of TOOLS) {
    assert.ok(README.includes(tool), `README.md lacks ${tool}`);
    assert.ok(PROMPT.includes(tool), `PROMPT.md lacks ${tool}`);
  }
});

test("artifact kit: PROMPT.md asks for a fallback line in every section", () => {
  assert.ok(
    PROMPT.includes(
      "Every section has a fallback line for a view with no connector, a signed-out viewer, a missing table and a failed read.",
    ),
  );
});

test("artifact kit: PROMPT.md forbids a figure embedded in the page", () => {
  assert.ok(
    PROMPT.includes(
      "Embed no figure in the page: every number it shows is read from the board while the page runs.",
    ),
  );
});

test("artifact kit: README.md names the connector, every source label and the schema command", () => {
  assert.ok(README.includes("Corlecti Map"));
  for (const table of SCHEMA.tables) assert.ok(README.includes(`\`${table.source}\``), table.source);
  assert.ok(README.includes("meter tables --schema"));
});

test("artifact kit: README.md says the contract is checked on the list reply and a bad page refuses one table", () => {
  assert.ok(
    README.includes("A list_datasets reply is read only when it names the contract `map-datasets@1`"),
  );
  assert.ok(
    README.includes(
      'A query_dataset page of another shape refuses only that table: "a page of the table could not be read".',
    ),
  );
});

test("artifact kit: PROMPT.md accepts integers and money as strings or numbers, and resolves a board name in the chat", () => {
  assert.ok(
    PROMPT.includes("Integers and money arrive as decimal strings or as plain numbers: accept both."),
  );
  assert.ok(
    PROMPT.includes("resolve it to a board id here in the chat with list_boards before you build the page"),
  );
});
