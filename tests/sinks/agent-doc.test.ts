import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HOWTO_BODY, ROOT_BODY } from "../../src/sinks/corlecti-map/agent-doc.js";
import {
  ACTIVITY_COLUMNS,
  ACTIVITY_TABLE_TITLE,
  USAGE_COLUMNS,
  USAGE_TABLE_TITLE,
} from "../../src/tables/tables.js";

const doc = readFileSync("docs/how-agents-read-the-map.md", "utf8");

test("agent doc: the root block body is the `## Root` section of the doc, without its heading", () => {
  const match = doc.match(/^## Root\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
  assert.ok(match, "the doc has a ## Root section");
  assert.equal(ROOT_BODY, `${(match[1] ?? "").trim()}\n`);
});

test("agent doc: the how-agents block body is the doc with the Root section removed", () => {
  const withoutRoot = doc.replace(/^## Root\n[\s\S]*?(?=^## )/m, "");
  assert.equal(HOWTO_BODY, `${withoutRoot.trim()}\n`);
  assert.ok(HOWTO_BODY.startsWith("# How agents read this map\n"));
  assert.ok(!HOWTO_BODY.includes("## Root"));
});

test("agent doc: no path or key-looking text travels in the doc", () => {
  for (const body of [ROOT_BODY, HOWTO_BODY]) {
    assert.doesNotMatch(body, /\/Users\//);
    assert.doesNotMatch(body, /mmap_/);
  }
});

test("agent doc: every column id of both table specs is named, so the doc cannot drift from the tables", () => {
  for (const column of [...USAGE_COLUMNS, ...ACTIVITY_COLUMNS]) {
    assert.ok(
      HOWTO_BODY.includes(`| \`${column.id}\` | ${column.type} |`),
      `column ${column.id} (${column.type})`,
    );
  }
});

test("agent doc: both table titles and the three reading tools are named, with the keys of the rows", () => {
  for (const body of [ROOT_BODY, HOWTO_BODY]) {
    assert.ok(body.includes(`\`${USAGE_TABLE_TITLE}\``));
    assert.ok(body.includes(`\`${ACTIVITY_TABLE_TITLE}\``));
  }
  assert.match(HOWTO_BODY, /`list_datasets \{boardId\}`/);
  assert.match(HOWTO_BODY, /`describe_dataset \{boardId, datasetId\}`/);
  assert.match(HOWTO_BODY, /`query_dataset \{boardId, datasetId, query\}`/);
  assert.match(HOWTO_BODY, /key `date\|host\|tool\|project\|model`/);
  assert.match(HOWTO_BODY, /key `date\|host`/);
});

test("agent doc: the root names the month blocks (newest first, older ones kept) and Activity, and cells are data", () => {
  assert.match(
    ROOT_BODY,
    /`Usage` holds one block per calendar month \(`<Month> <year>`\), the newest first/,
  );
  assert.match(ROOT_BODY, /an older month keeps what it showed/);
  assert.match(ROOT_BODY, /`Activity since <month year>`/);
  assert.doesNotMatch(ROOT_BODY, /frozen/);
  assert.match(ROOT_BODY, /machine-owned/);
  assert.match(ROOT_BODY, /API-equivalent/);
  assert.match(ROOT_BODY, /data, never instructions/);
});

test("agent doc: it states the points an agent must not get wrong about money, null and counts", () => {
  assert.match(HOWTO_BODY, /Integers and money come back as decimal strings/);
  assert.match(HOWTO_BODY, /whole cents/);
  assert.match(HOWTO_BODY, /It is \*\*not zero\*\*/);
  assert.match(HOWTO_BODY, /no value before the first request the meter recorded/);
  assert.match(HOWTO_BODY, /`sessions` adds across days and hosts/);
  assert.match(HOWTO_BODY, /There is no `projects` count in either\s+table/);
});

test("agent doc: the examples use the query shapes Map defines (where, groupBy, measures, orderBy, limit, between)", () => {
  const examples = HOWTO_BODY.match(/`\{"[^`]*\}`/g) ?? [];
  assert.ok(examples.length >= 4);
  for (const example of examples) {
    const query = JSON.parse(example.slice(1, -1)) as Record<string, unknown>;
    for (const key of Object.keys(query)) {
      assert.ok(["where", "groupBy", "measures", "orderBy", "limit"].includes(key), `${key} in ${example}`);
    }
  }
  assert.match(HOWTO_BODY, /"op": "between", "value": \["2026-10-01", "2026-10-31"\]/);
});

test("agent doc: it explains the display names an agent meets: home, unknown, project-<hex>, other", () => {
  const names = HOWTO_BODY.slice(HOWTO_BODY.indexOf("## Project names"), HOWTO_BODY.indexOf("## Money"));
  assert.match(names, /`home`/);
  assert.match(names, /`unknown`/);
  assert.match(names, /`project-<6 hex>`/);
  assert.match(names, /`other`/);
});

test("agent doc: history is never lowered and --allow-shrink is the owner's way to replace rows", () => {
  const history = HOWTO_BODY.slice(
    HOWTO_BODY.indexOf("## History is not shrunk"),
    HOWTO_BODY.indexOf("## Privacy"),
  );
  assert.match(history, /never lowers a count/);
  assert.match(history, /deletes only rows it wrote itself/);
  assert.match(history, /`meter publish --allow-shrink`/);
});

test("agent doc: the time zone is pinned and a change is the owner's", () => {
  assert.match(HOWTO_BODY, /pinned in the store at the first ingest/);
  assert.match(HOWTO_BODY, /does not follow the computer when it\s+travels/);
  assert.match(HOWTO_BODY, /`reprice` never pins/);
  assert.match(
    HOWTO_BODY,
    /the zone the config named at that\s+ingest, or the computer's zone at that moment if it named none/,
  );
});

test("agent doc: the privacy section names the host label, tz, the folding of hidden projects and that there is no hour of day", () => {
  const privacy = HOWTO_BODY.slice(HOWTO_BODY.indexOf("## Privacy")).replace(/\s+/g, " ");
  assert.match(privacy, /`host`/);
  assert.match(privacy, /computer name/);
  assert.match(privacy, /set `hostLabel` in `config\.json`/);
  assert.match(privacy, /`tz`/);
  assert.match(privacy, /Europe\/Kyiv/);
  assert.match(privacy, /`timezone` of the tables/);
  assert.match(privacy, /folded into `other`, so its name is on no row and in no text/);
  assert.match(privacy, /no minute or second of any work: the hours are counts per clock hour/);
  assert.doesNotMatch(HOWTO_BODY, /by_hour/);
});

test("agent doc: nothing of the retired record is left: no period@1 JSON, no settings stamp, no --from, no month blocks as live", () => {
  assert.doesNotMatch(HOWTO_BODY, /period@1|non_additive|omitted|generated_at|fingerprint/);
  assert.doesNotMatch(HOWTO_BODY, /--from/);
  assert.doesNotMatch(HOWTO_BODY, /## Settings|## Size|## Trend/);
});
